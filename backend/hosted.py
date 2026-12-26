"""Authenticated managed CAT Bridge API. Run behind an HTTPS ingress."""

import json
import os
import re
import threading
import time
from collections import deque
from hashlib import sha256
from urllib.parse import urlsplit

import server


class Limits:
    def __init__(self):
        self.lock = threading.Lock()
        self.clients = {}
        self.global_times = deque()
        self.inflight = threading.BoundedSemaphore(6)

    def admit(self, subject):
        now = time.monotonic()
        start = now - 60
        with self.lock:
            while self.global_times and self.global_times[0] <= start:
                self.global_times.popleft()
            if len(self.global_times) >= 100:
                return False
            for key in list(self.clients):
                records = self.clients[key]
                while records and records[0] <= start:
                    records.popleft()
                if not records:
                    del self.clients[key]
            records = self.clients.setdefault(subject, deque())
            if len(records) >= 16:
                return False
            records.append(now)
            self.global_times.append(now)
            return True


class AccountVerifier:
    def __init__(self, issuer, audience, client):
        import jwt
        url = urlsplit(issuer)
        if url.scheme != 'https' or not url.hostname or url.username or url.password or url.port or url.query or url.fragment or url.path != '/':
            raise ValueError('CATBRIDGE_OIDC_ISSUER must be an HTTPS origin with a trailing slash.')
        self.jwt = jwt
        self.issuer = issuer
        self.audience = audience
        self.client = client
        self.keys = jwt.PyJWKClient(issuer + '.well-known/jwks.json', timeout=5, lifespan=300)
        self.cache = {}
        self.next_refresh = 0
        self.lock = threading.Lock()

    def signing_key(self, identifier):
        with self.lock:
            now = time.monotonic()
            if now >= self.next_refresh:
                self.next_refresh = now + 30
                self.cache = {}
                keys = self.keys.get_signing_keys()
                self.cache = {key.key_id: key.key for key in keys if key.key_type == 'RSA'}
                self.next_refresh = now + 300
            return self.cache.get(identifier)

    def __call__(self, token):
        try:
            header = self.jwt.get_unverified_header(token)
            if header.get('alg') != 'RS256' or not isinstance(header.get('kid'), str) or len(header['kid']) > 128:
                return None
            key = self.signing_key(header['kid'])
            if key is None:
                return None
            claims = self.jwt.decode(token, key, algorithms=['RS256'], issuer=self.issuer, audience=self.audience,
                                     options={'require': ['exp', 'iat', 'sub', 'iss', 'aud']}, leeway=15)
            if (claims.get('azp') or claims.get('client_id')) != self.client or not 1 <= len(claims['sub']) <= 255:
                return None
            return claims['sub']
        except (TypeError, self.jwt.PyJWTError):
            return None


class ManagedAPI:
    sizes = {'/pair': 4096, '/test-ai': 4096, '/chat': 1000000,
             '/discover-links': 18000, '/read-pdf': 8500000, '/read-email': 8500000}

    def __init__(self, origins, verify):
        self.origins = frozenset(origins)
        if not self.origins or not all(server.approved_origin(origin) for origin in self.origins):
            raise ValueError('Set the exact released extension origin in CATBRIDGE_EXTENSION_ORIGINS.')
        self.verify = verify
        self.limits = Limits()

    def __call__(self, request, respond):
        origin = request.get('HTTP_ORIGIN')
        method, path = request.get('REQUEST_METHOD'), request.get('PATH_INFO')

        def reply(status, payload=None):
            data = b'' if payload is None else json.dumps(payload, ensure_ascii=False).encode('utf-8')
            headers = [('Cache-Control', 'no-store'), ('Content-Type', 'application/json; charset=utf-8'),
                       ('Content-Length', str(len(data))), ('X-Content-Type-Options', 'nosniff'), ('Vary', 'Origin')]
            if origin in self.origins:
                headers.extend([('Access-Control-Allow-Origin', origin), ('Access-Control-Allow-Methods', 'POST, OPTIONS'),
                                ('Access-Control-Allow-Headers', 'Authorization, Content-Type')])
            respond(status, headers)
            return [data] if data else []

        if path == '/health' and method == 'GET':
            return reply('200 OK', {'ok': True})
        if origin not in self.origins or path not in self.sizes:
            return reply('403 Forbidden', {'error': 'The managed service is limited to registered CAT Bridge builds.'})
        if method == 'OPTIONS':
            return reply('204 No Content')
        if method != 'POST':
            return reply('405 Method Not Allowed', {'error': 'Use the CAT Bridge extension to make this request.'})
        authorization = request.get('HTTP_AUTHORIZATION', '')
        if not re.fullmatch(r'Bearer [\w.-]{40,16000}', authorization, re.ASCII):
            return reply('401 Unauthorized', {'code': 'account_required', 'error': 'Sign in to CAT Bridge.'})
        if not self.limits.inflight.acquire(blocking=False):
            return reply('429 Too Many Requests', {'error': 'CAT Bridge is busy. Try again in a moment.'})
        try:
            subject = self.verify(authorization[7:])
            if not subject:
                return reply('401 Unauthorized', {'code': 'account_required', 'error': 'Your session ended. Sign in again.'})
            if not self.limits.admit(subject):
                return reply('429 Too Many Requests', {'error': 'You reached the request limit. Try again shortly.'})
            size = int(request.get('CONTENT_LENGTH') or 0)
            if not 0 < size <= self.sizes[path]:
                raise ValueError('This request exceeds the size limit.')
            data = json.loads(request['wsgi.input'].read(size))
            if path == '/discover-links':
                return reply('200 OK', server.discover_links(data))
            if path == '/read-email':
                return reply('200 OK', server.read_assignment_email(data))
            if path == '/read-pdf':
                return reply('200 OK', server.read_pdf_request(data))
            if path in {'/pair', '/test-ai'}:
                if data != {}:
                    raise ValueError('This check requires an empty request.')
                result = {'ok': True, 'apiConfigured': True, 'model': server.MODEL,
                          'phaseRouting': int(server.PROVIDER == 'openai'),
                          'roleRouting': int(server.PROVIDER == 'openai'),
                          'lowReview': int(server.PROVIDER == 'openai'),
                          'consentId': sha256(subject.encode('utf-8')).hexdigest()[:32]} if path == '/pair' else server.check_ai()
                return reply('200 OK', result)
            data = server.valid_request(data)
            if data.get('mode') != 'api':
                raise ValueError('Choose an AI task in CAT Bridge.')
            return reply('200 OK', server.ai(data))
        except server.ProviderError as error:
            guidance = {
                'api_rate_limited': 'The AI provider is busy. Retry this batch shortly.',
                'api_quota_exhausted': 'The hosted AI project has reached its usage limit. The CAT Bridge service owner needs to check its billing and usage limits.',
                'api_usage_or_rate_limit': 'The hosted AI provider reported a usage or rate limit. Try again shortly. If it persists, contact the CAT Bridge service owner.',
                'api_access_denied': 'The hosted provider denied this request. Contact the CAT Bridge service owner.',
                'api_model_unavailable': 'The configured model is unavailable. Contact the CAT Bridge service owner.',
                'api_key_invalid': 'The hosted provider credential needs attention from the CAT Bridge service owner.',
                'api_key_missing': 'The service owner needs to configure the hosted AI provider.',
                'api_response_invalid': 'The provider returned an incomplete review. Retry this batch.',
            }
            return reply('502 Bad Gateway', {'code': error.code, 'error': guidance.get(error.code,
                'The managed AI provider could not finish this request. Retry this batch.')})
        except (ValueError, TypeError, UnicodeError) as error:
            return reply('400 Bad Request', {'error': str(error)[:250]})
        except Exception:
            return reply('500 Internal Server Error', {'error': 'The service could not complete the request.'})
        finally:
            self.limits.inflight.release()


def verify_setup_provider():
    """Verify translation and discussion decisions with invented project content."""
    samples = [('View the size guide', ''), ('Free returns within 30 days.', 'Gratis returnering inden for 14 dage.'),
               ('Read more', 'Læs mere')]
    rows = [dict(id=str(n),source=src,target=target,locked=False,confirmed=False,tagged=False)
            for n,(src,target) in enumerate(samples,1)]
    request = server.valid_request({
        'message':'Translate empty targets and review filled targets for necessary corrections.',
        'mode':'api','authorized':True,'workflow':'Translation','reviewSegments':True,'automatic':True,
        'sourceLang':'en','targetLang':'da-DK','segments':rows,
        'jobContext':{'editor':'Phrase','status':'New','writable':True},
        'catEvidence':[{'id':'1','note':'','matches':[{'type':'TB','score':'','source':'size guide',
            'target':'størrelsesguide','name':'Synthetic project glossary','status':'required','matchId':'1-0'}]},
            {'id':'2','note':'','matches':[{'type':'TM','score':'90','source':'Free returns within 14 days.',
            'target':'Gratis returnering inden for 14 dage.','name':'Synthetic project memory','matchId':'2-0'}]}],
    })
    try:
        answer = server.ai(request)
        edits = {item['id']:item['target'] for item in answer['proposals']}
        decisions = {item['id']:item['decision'] for item in answer.get('reviews',[])}
        checked = {'missing_target': 'størrelsesguide' in edits.get('1','').casefold(),
                   'source_number': '30' in edits.get('2','') and '14' not in edits.get('2',''),
                   'correct_target_kept': decisions.get('3')=='keep' and '3' not in edits}
        saved = dict(rows[1], target='Gratis returnering inden for 30 dage.', confirmed=True)
        for check, discussion, expected in [
                ('addressed_comment', 'Please correct the return period from 14 to 30 days.', 'resolve'),
                ('client_decision', 'Has the client signed off on the 30-day return policy? Awaiting their approval.', 'ask')]:
            assessment = server.ai(server.valid_request({
                'message': 'Assess this open Phrase discussion against the saved target.',
                'mode':'api','authorized':True,'workflow':'Translation','sourceLang':'en','targetLang':'da-DK',
                'segments':[saved],'jobContext':{'editor':'Phrase','status':'New','writable':True},
                'commentThread':[discussion],
            })).get('commentDecision', {})
            checked[check] = assessment.get('action') == expected
        passed = set(edits)=={'1','2'} and decisions=={'1':'edit','2':'edit','3':'keep'} and all(checked.values())
        result = {'status':'passed' if passed else 'unexpected_proposal','model':server.MODEL,'checks':checked}
    except server.ProviderError as error:
        # ProviderError contains only the application's prewritten guidance.
        result = {'status': 'provider_error', 'code': error.code, 'message': str(error)}
    except Exception as error:
        result = {'status': 'application_error', 'code': type(error).__name__}
    print(f'CAT Bridge synthetic AI check {json.dumps(result, ensure_ascii=False)}', flush=True)


def setup_app(request, respond):
    health = request.get('REQUEST_METHOD') == 'GET' and request.get('PATH_INFO') == '/health'
    payload = {'ok': True, 'mode': 'setup'} if health else {
        'code': 'service_not_configured', 'error': 'CAT Bridge is waiting for managed sign-in and AI setup.',
    }
    data = json.dumps(payload).encode('utf-8')
    respond('200 OK' if health else '503 Service Unavailable', [
        ('Content-Type', 'application/json; charset=utf-8'), ('Content-Length', str(len(data))),
        ('Cache-Control', 'no-store'), ('X-Content-Type-Options', 'nosniff'),
    ])
    return [data]


def create_app():
    if os.getenv('CATBRIDGE_SETUP_MODE') == '1':
        if os.getenv('CATBRIDGE_SETUP_CHECK_AI') == '1':
            verify_setup_provider()
        return setup_app
    issuer, audience, client, origins = [os.getenv('CATBRIDGE_' + name, '').strip() for name in (
        'OIDC_ISSUER', 'OIDC_AUDIENCE', 'OIDC_CLIENT_ID', 'EXTENSION_ORIGINS')]
    if not all((issuer, audience, client, origins, server.KEY)):
        raise ValueError('Configure the managed identity, released extension origin and provider key before starting the service.')
    verifier = AccountVerifier(issuer, audience, client)
    api = ManagedAPI([origin.strip() for origin in origins.split(',')], verifier)
    if os.getenv('CATBRIDGE_SETUP_CHECK_AI') == '1':
        def release_check():
            try:
                keys = verifier.keys.get_signing_keys()
                status = 'passed' if any(key.key_type == 'RSA' for key in keys) else 'no_signing_key'
            except Exception:
                status = 'unavailable'
            print('CAT Bridge managed identity check ' + status, flush=True)
            verify_setup_provider()
        threading.Thread(target=release_check, daemon=True).start()
    return api
