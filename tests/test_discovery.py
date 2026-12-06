import base64
import json
import socket
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
import discovery
import server


class PublicReferences(unittest.TestCase):
    def test_reject_unsafe_addresses_and_credentials(self):
        for url in ('http://example.com', 'https://name:pass@example.com/', 'https://localhost/',
                    'https://machine.local/', 'https://example.com:444/', 'https://example.com\\@other.com/',
                    'https://example.com/\r\nprivate'):
            with self.subTest(url=url), self.assertRaises(ValueError):
                discovery.safe_url(url)
        for ip in ('127.0.0.1', '169.254.169.254', '10.1.1.1', '100.64.0.2', '::1', 'fe80::1', '::ffff:10.0.0.1'):
            with self.subTest(ip=ip), patch.object(discovery.socket, 'getaddrinfo', return_value=[(0, 0, 0, '', (ip, 443))]):
                with self.assertRaises(ValueError):
                    discovery.public_ips('example.com')

    def test_redirect_is_resolved_and_checked_again(self):
        response = Mock(status=302)
        response.__enter__ = Mock(return_value=response)
        response.__exit__ = Mock(return_value=False)
        response.getheader.return_value = 'https://private.example.com/file'
        public = [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('93.184.216.34', 443))]
        private = [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('127.0.0.1', 443))]
        with patch.object(discovery.socket, 'getaddrinfo', side_effect=[public, private]), \
                patch.object(discovery, 'PublicConnection') as connect:
            connect.return_value.getresponse.return_value = response
            with self.assertRaisesRegex(ValueError, 'private or reserved'):
                discovery.fetch_public('https://example.com/reference', time.monotonic() + 1)
        self.assertEqual(connect.call_count, 1)
        connect.return_value.request.assert_called_once()
        self.assertNotIn('Authorization', connect.return_value.request.call_args.kwargs['headers'])

    def test_full_follows_relevant_pages_within_the_site(self):
        site = b'''<html><head><title>Winter collection</title></head><body><h1>Wear it anywhere</h1>
        <a href="/da/kollektion">Danish collection</a><a href="/account/login">Sign in</a>
        <a href="https://elsewhere.test/da/collection">External</a><script>confidential()</script></body></html>'''
        with patch.object(discovery, 'fetch_public', side_effect=[
            ('https://brand.example/', 'text/html', site),
            ('https://brand.example/da/kollektion', 'text/html', b'<p>Let og varm</p>'),
        ]) as fetch:
            result = discovery.discover_links({'mode': 'full', 'links': ['https://brand.example'], 'locale': 'da-dk'})
        self.assertEqual([call.args[0] for call in fetch.call_args_list], [
            'https://brand.example/', 'https://brand.example/da/kollektion'])
        self.assertEqual(result['sources'][0]['title'], 'Winter collection')
        self.assertIn('Wear it anywhere', result['sources'][0]['text'])
        self.assertNotIn('confidential()', result['sources'][0]['text'])
        self.assertEqual(result['sources'][1]['text'], 'Let og varm')

    def test_enhanced_reads_the_supplied_document(self):
        link = 'https://brand.example/guide.tbx?download=fixture-secret'
        content = b'<tbx><conceptEntry/></tbx>'
        with patch.object(discovery, 'fetch_public', return_value=(link, 'application/xml', content)) as fetch:
            result = discovery.discover_links({'mode': 'enhanced', 'links': [link]})
        fetch.assert_called_once()
        source = result['sources'][0]
        self.assertEqual(base64.b64decode(source['content']), content)
        self.assertEqual(source['url'], 'https://brand.example/guide.tbx')

    def test_invalid_pdf_is_rejected(self):
        with self.assertRaises(ValueError):
            discovery.read_pdf_request({'content': base64.b64encode(b'not a PDF').decode('ascii')})


class CitationEvidence(unittest.TestCase):
    def test_reference_id_and_line_follow_the_exact_excerpt(self):
        row = {'id': '1', 'source': 'Example', 'target': 'Eksempel', 'locked': False, 'confirmed': False, 'tagged': False}
        sources = [
            {'id': 'ref-1', 'title': 'Style guide.docx', 'kind': 'file', 'passages': [{'line': 7, 'text': 'Use plain Danish.'}]},
            {'id': 'ref-2', 'title': 'Company site', 'kind': 'website', 'passages': [{'line': 2, 'text': 'Let og varm.'}]},
        ]
        proposal = {'id': '1', 'target': 'Prøvetekst', 'reason': 'Keep the wording natural.', 'evidence': [
            {'kind': 'reference', 'sourceId': 'ref-2', 'excerpt': 'Use plain Danish.'},
            {'kind': 'reference', 'sourceId': 'ref-1', 'excerpt': 'Use plain Danish.'},
        ]}
        with patch.object(server, 'openai_json', return_value={'answer': '', 'proposals': [proposal]}) as provider:
            result = server.ai({'authorized': True, 'workflow': 'MTPE', 'segments': [row],
                                'message': 'Post-edit.', 'referenceEvidence': sources})
        self.assertEqual(json.loads(provider.call_args.args[0][1]['content'])['data']['referenceEvidence'], sources)
        self.assertEqual(result['proposals'][0]['evidence'], [{
            'kind': 'reference', 'excerpt': 'Use plain Danish.', 'title': 'Style guide.docx', 'sourceId': 'ref-1', 'line': 7,
        }])

    def test_automatic_flag_requires_verified_evidence(self):
        row = {'id': '1', 'source': 'Example', 'target': 'Eksempel', 'locked': False, 'confirmed': False, 'tagged': False}
        proposal = {'id': '1', 'target': 'Prøvetekst', 'reason': 'Fixture correction.', 'automatic': True,
                    'evidence': [{'kind': 'reference', 'excerpt': 'Unverified rule.'}]}
        with patch.object(server, 'openai_json', return_value={'answer': '', 'proposals': [proposal]}):
            result = server.ai({'authorized': True, 'workflow': 'MTPE', 'segments': [row],
                                'message': 'Post-edit.', 'automatic': True})
        self.assertNotIn('automatic', result['proposals'][0])



class AssignmentImportTests(unittest.TestCase):
    def test_selected_email_preserves_reply_address_visible_text_links_and_attachments(self):
        from email.message import EmailMessage
        import base64
        import discovery
        mail = EmailMessage()
        mail['Subject'] = 'Practice assignment'
        mail['From'] = 'automations@example.org'
        mail['Reply-To'] = 'manager@example.org'
        mail.set_content('Your deadline is Friday at 14:00.')
        mail.add_alternative('<p>See <a href="https://brand.example/guide">instructions</a></p>', subtype='html')
        mail.add_attachment('Use short sentences.', filename='Style.txt')
        decoded=discovery.read_assignment_email({'content':base64.b64encode(mail.as_bytes()).decode()})
        self.assertEqual(decoded['sender'], 'manager@example.org')
        self.assertIn('14:00',decoded['text'])
        self.assertEqual(decoded['links'], ['https://brand.example/guide'])
        self.assertEqual(decoded['attachments'][0]['name'], 'Style.txt')
        self.assertIn(b'Use short sentences.',base64.b64decode(decoded['attachments'][0]['content']))
        with self.assertRaises(ValueError):
            discovery.read_assignment_email({'content':'JUM='})

if __name__ == '__main__':
    unittest.main()
