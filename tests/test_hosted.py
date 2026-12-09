import io
import json
import sys
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
import hosted
import server


class HostedService(unittest.TestCase):
    def setUp(self):
        self.origin = 'chrome-extension://' + 'a' * 32
        self.token = 'synthetic-test-token-' + 's' * 50
        self.verify = Mock(return_value='fixture-user')
        self.api = hosted.ManagedAPI([self.origin], self.verify)

    def post(self, path='/pair', *, origin=None, token=None, body=None):
        raw = json.dumps({} if body is None else body).encode('utf-8')
        respond = Mock()
        request = {'HTTP_ORIGIN': origin or self.origin, 'HTTP_AUTHORIZATION': 'Bearer ' + (token if token is not None else self.token),
                   'REQUEST_METHOD': 'POST', 'PATH_INFO': path, 'CONTENT_LENGTH': str(len(raw)), 'wsgi.input': io.BytesIO(raw)}
        payload = json.loads(b''.join(self.api(request, respond)))
        return respond.call_args.args[0], dict(respond.call_args.args[1]), payload

    def test_authorization_precedes_source_fetch_and_provider(self):
        with patch.object(server, 'discover_links') as discover, patch.object(server, 'ai') as provider:
            self.assertEqual(self.post('/discover-links', origin='https://elsewhere.test')[0], '403 Forbidden')
            self.assertEqual(self.post('/chat', token='short')[0], '401 Unauthorized')
            self.verify.return_value = None
            self.assertEqual(self.post('/discover-links')[0], '401 Unauthorized')
            discover.assert_not_called()
            provider.assert_not_called()

    def test_managed_connection_has_no_route_for_user_keys(self):
        status, headers, data = self.post()
        self.assertEqual(status, '200 OK')
        self.assertEqual(headers['Access-Control-Allow-Origin'], self.origin)
        self.assertEqual(headers['Cache-Control'], 'no-store')
        self.assertTrue(data['apiConfigured'])
        self.assertRegex(data['consentId'], r'^[a-f0-9]{32}$')
        self.assertEqual(self.post('/configure-ai')[0], '403 Forbidden')

    def test_consecutive_request_limit(self):
        for _ in range(16):
            self.assertEqual(self.post()[0], '200 OK')
        self.assertEqual(self.post()[0], '429 Too Many Requests')

    def test_provider_limits_report_who_can_resolve_them(self):
        from urllib.error import HTTPError
        cases = [
            ({'code': 'insufficient_quota'}, 'api_quota_exhausted', 'service owner'),
            ({'type': 'rate_limit_error'}, 'api_rate_limited', 'Retry this batch'),
            ({}, 'api_usage_or_rate_limit', 'usage or rate limit'),
        ]
        for details, code, advice in cases:
            with self.subTest(code=code):
                raw = json.dumps({'error': {**details, 'message': 'upstream private detail'}}).encode()
                error = HTTPError('https://api.openai.com/v1/responses', 429, 'fixture', {}, io.BytesIO(raw))
                with patch.object(server, 'KEY', 'test-key'), patch.object(server.OPENAI_HTTP, 'open', side_effect=error):
                    status, _, reply = self.post('/test-ai')
                self.assertEqual((status, reply['code']), ('502 Bad Gateway', code))
                self.assertIn(advice, reply['error'])
                self.assertNotIn('private detail', reply['error'])

    def test_setup_mode_exposes_health_and_blocks_project_requests(self):
        with patch.dict('os.environ', {'CATBRIDGE_SETUP_MODE': '1'}, clear=True), patch.object(
            hosted, 'AccountVerifier',
        ) as verifier, patch.object(server, 'ai') as provider:
            self.api = hosted.create_app()
            respond = Mock()
            health = b''.join(self.api({'REQUEST_METHOD': 'GET', 'PATH_INFO': '/health'}, respond))
            self.assertEqual(json.loads(health), {'ok': True, 'mode': 'setup'})
            self.assertEqual(respond.call_args.args[0], '200 OK')
            for path in ('/pair', '/chat', '/test-ai', '/discover-links'):
                self.assertEqual(self.post(path)[0], '503 Service Unavailable')
            verifier.assert_not_called()
            provider.assert_not_called()

    def test_setup_provider_check_uses_only_synthetic_text(self):
        with patch.dict('os.environ', {'CATBRIDGE_SETUP_MODE': '1', 'CATBRIDGE_SETUP_CHECK_AI': '1'}, clear=True), \
            patch.object(server, 'ai', side_effect=[
                {'reviews':[{'id':'1','decision':'edit'},{'id':'2','decision':'edit'},{'id':'3','decision':'keep'}],
                 'proposals':[{'id':'1','target':'Se størrelsesguiden'},{'id':'2','target':'Gratis retur i 30 dage.'}]},
                {'commentDecision':{'action':'resolve'}}, {'commentDecision':{'action':'ask'}}]) as ai, \
            patch('builtins.print') as log:
            self.api = hosted.create_app()
        request, = ai.call_args_list[0].args
        self.assertEqual(len(ai.call_args_list),3)
        self.assertEqual(request['segments'][0]['source'], 'View the size guide')
        self.assertEqual(request['workflow'], 'Translation')
        self.assertIn('"status": "passed"', log.call_args.args[0])
        self.assertEqual(self.post('/chat')[0], '503 Service Unavailable')


class SignedClaims(unittest.TestCase):
    def test_verifies_signature_and_expected_issuer_audience_and_client(self):
        issuer, audience, client = 'https://identity.example/', 'https://api.example/', 'client-12345'
        private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        verifier = hosted.AccountVerifier(issuer, audience, client)
        now = int(time.time())
        base = {'iss': issuer, 'aud': audience, 'azp': client, 'sub': 'user|111', 'iat': now, 'exp': now + 120}
        key = SimpleNamespace(key=private.public_key(), key_type='RSA', key_id='fixture')
        with patch.object(verifier.keys, 'get_signing_keys', return_value=[key]) as keys:
            def create(**claims):
                return jwt.encode({**base, **claims}, private, algorithm='RS256', headers={'kid': 'fixture'})
            self.assertEqual(verifier(create()), 'user|111')
            for change in ({'iss': 'https://elsewhere.test/'}, {'aud': 'wrong'}, {'azp': 'other-app'}, {'exp': now - 100}):
                self.assertIsNone(verifier(create(**change)))
            invalid = jwt.encode(base, 'not-the-signing-key' * 3, algorithm='HS256', headers={'kid': 'fixture'})
            self.assertIsNone(verifier(invalid))
            for unknown in ('other', 'another'):
                token = jwt.encode(base, private, algorithm='RS256', headers={'kid': unknown})
                self.assertIsNone(verifier(token))
            keys.assert_called_once()


if __name__ == '__main__':
    unittest.main()
