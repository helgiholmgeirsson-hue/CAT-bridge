import json
import sys
import threading
import unittest
from http.client import HTTPConnection
from io import BytesIO
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'backend'))
import server

class Tests(unittest.TestCase):
 def test_origin(self):
  self.assertTrue(server.approved_origin('chrome-extension://'+'a'*32));self.assertFalse(server.approved_origin('https://evil.example'));self.assertFalse(server.approved_origin(None))
 def test_validation(self):
  with self.assertRaises(ValueError):server.valid_request({'message':'test','segments':[{'id':'abc'}]})
  with self.assertRaises(ValueError):server.valid_request({'message':'test','segments':[{}]*31})
 def test_mock(self):
  s={'id':'1','source':'Save','target':'Gem','locked':False,'confirmed':False,'tagged':False};d=server.valid_request({'message':'process remaining','segments':[s]});self.assertEqual(len(server.mock(d)['proposals']),1);d['segments'][0]['locked']=True;self.assertEqual(server.mock(d)['proposals'],[])


class PairingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.backend = server.ThreadingHTTPServer((server.HOST, 0), server.Handler)
        cls.thread = threading.Thread(target=cls.backend.serve_forever, kwargs={'poll_interval': 0.01})
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.backend.shutdown()
        cls.backend.server_close()
        cls.thread.join(timeout=3)

    def post(self, path='/pair', *, token=server.TOKEN, origin='chrome-extension://' + 'a' * 32, body='{}'):
        conn = HTTPConnection(*self.backend.server_address, timeout=3)
        headers = {
            'Host': f'{server.HOST}:{server.PORT}',
            'Authorization': f'Bearer {token}',
            'Content-Type': 'application/json',
        }
        if origin is not None:
            headers['Origin'] = origin
        try:
            conn.request('POST', path, body=body, headers=headers)
            response = conn.getresponse()
            return response.status, json.loads(response.read())
        finally:
            conn.close()

    def test_pairing_reports_configuration_only(self):
        with patch.object(server, 'KEY', 'test-provider-key'), patch.object(server, 'ai') as provider:
            status, result = self.post()
        provider.assert_not_called()
        self.assertEqual(status, 200)
        self.assertEqual(result, {'ok': True, 'apiConfigured': True, 'model': server.MODEL})

    def test_pairing_rejects_stale_token_and_other_origins(self):
        status, result = self.post(token='old-pairing-token')
        self.assertEqual((status, result['code']), (403, 'pairing_token_mismatch'))
        for origin in (None, 'https://example.test'):
            with self.subTest(origin=origin):
                status, result = self.post(origin=origin)
                self.assertEqual((status, result['code']), (403, 'extension_origin_required'))

    def test_pairing_accepts_an_empty_object_only(self):
        status, result = self.post(body='{"message":"sample"}')
        self.assertEqual(status, 400)
        self.assertIn('empty request object', result['error'])

    def test_ai_check_calls_the_model_with_sample_text_only(self):
        with patch.object(server, 'KEY', 'test-provider-key'), patch.object(server, 'MODEL', 'gpt-6.2-astra'), \
                patch.object(server.OPENAI_HTTP, 'open', new=self.answer_test_request):
            status, result = self.post('/test-ai')
        self.assertEqual((status, result), (200, {'ok': True, 'model': 'gpt-6.2-astra'}))

    def test_ai_check_rejects_project_content_before_calling_openai(self):
        with patch.object(server.OPENAI_HTTP, 'open') as provider:
            status, _ = self.post('/test-ai', body='{"segments":["synthetic example"]}')
        self.assertEqual(status, 400)
        provider.assert_not_called()

    def answer_test_request(self, request, timeout):
        self.assertEqual(request.full_url, 'https://api.openai.com/v1/responses')
        self.assertEqual(request.get_header('Authorization'), 'Bearer test-provider-key')
        data = json.loads(request.data)
        self.assertEqual(data['input'][1]['content'], 'Test the CAT Bridge connection.')
        self.assertEqual(data['reasoning'], {'effort': 'medium'})
        self.assertNotIn('tools', data)
        self.assertFalse(data['store'])
        return self.completion({'ok': True})

    @staticmethod
    def completion(value):
        return PairingTests.response_output({
            'type': 'message', 'content': [{'type': 'output_text', 'text': json.dumps(value)}],
        })

    @staticmethod
    def response_output(*items):
        return BytesIO(json.dumps({'status': 'completed', 'output': items}).encode())

    def test_openai_key_failure_is_actionable(self):
        failure = HTTPError('https://api.openai.com/v1/responses', 401, 'Fixture key rejection', None, None)
        with patch.object(server, 'KEY', 'test-provider-key'), patch.object(server.OPENAI_HTTP, 'open', side_effect=failure):
            status, result = self.post('/test-ai')
        self.assertEqual(status, 502)
        self.assertIn('OpenAI rejected the API key', result['error'])
        self.assertNotIn('Fixture key rejection', result['error'])

    def test_chat_asks_one_question_before_returning_proposals(self):
        row = {'id': '1', 'source': 'Practice text', 'target': 'Prøvetekst', 'locked': False, 'confirmed': False, 'tagged': False}
        payload = {'message': 'Post-edit this example.', 'mode': 'api', 'authorized': True,
                   'interactive': True, 'workflow': 'MTPE', 'segments': [row],
                   'jobContext': {'editor': 'Phrase', 'coverage': 'mounted', 'totalRows': 3},
                   'qaWarnings': [{'id': '1', 'message': 'Sample warning'}]}
        question = {'prompt': 'Which voice should I use?', 'choices': ['Neutral', 'Informal']}
        proposal = {'id': '1', 'target': 'Eksempeltekst', 'reason': 'More natural wording'}
        completions = [self.completion({'answer': '', 'question': question, 'proposals': [proposal]}),
                       self.completion({'answer': 'One correction.', 'proposals': [proposal]})]
        with patch.object(server, 'KEY', 'test-provider-key'), patch.object(server.OPENAI_HTTP, 'open', side_effect=completions) as provider:
            status, result = self.post('/chat', body=json.dumps(payload))
            self.assertEqual((status, result['question'], result['proposals']), (200, question, []))
            payload.update(message='Neutral', history=[{'user': payload['message'], 'assistant': question['prompt']}])
            status, result = self.post('/chat', body=json.dumps(payload))
        self.assertEqual((status, result['proposals']), (200, [proposal]))
        sent = json.loads(provider.call_args.args[0].data)
        user = json.loads(sent['input'][1]['content'])
        self.assertEqual(user['instruction'], 'Neutral')
        self.assertEqual(user['data']['history'][0]['assistant'], question['prompt'])
        system = sent['input'][0]['content']
        self.assertIn('CAT Bridge startup brief', system)
        self.assertIn('machine translation post-editing assignment', system)
        self.assertIn('exactly one focused question', system)
        self.assertEqual(user['data']['jobContext'], payload['jobContext'])
        self.assertEqual(user['data']['qaWarnings'], payload['qaWarnings'])

    def test_native_phrase_call_uses_a_typed_tool_and_preserves_exact_scope(self):
        payload = {'message': 'Could you confirm the targets I just applied?', 'mode': 'api',
                   'authorized': True, 'workflow': 'MTPE', 'segments': [],
                   'jobContext': {'editor': 'Phrase', 'status': 'Accepted'},
                   'editorControls': {'selected': [], 'selectedCount': 0, 'applied': ['12'], 'appliedCount': 1}}
        args = {'scope': 'applied', 'ids': []}
        with patch.object(server, 'KEY', 'test-provider-key'), patch.object(
                server.OPENAI_HTTP, 'open', return_value=self.response_output(
                    {'type': 'reasoning'},
                    {'type': 'function_call', 'name': 'confirm_phrase_segments', 'arguments': json.dumps(args)},
                )) as provider:
            status, result = self.post('/chat', body=json.dumps(payload))
        self.assertEqual((status, result['editorAction']), (200, {'name': 'confirm_phrase_segments', **args}))
        sent = json.loads(provider.call_args.args[0].data)
        self.assertFalse(sent['parallel_tool_calls'])
        self.assertEqual({tool['name'] for tool in sent['tools']},
                         {'open_phrase_segment', 'confirm_phrase_segments', 'run_phrase_qa'})
        self.assertEqual(json.loads(sent['input'][1]['content'])['data']['editorControls']['applied'], ['12'])

    def test_unavailable_or_unscoped_editor_calls_are_rejected(self):
        payload = {'message': 'Check the wording.', 'mode': 'api', 'authorized': True, 'segments': [],
                   'jobContext': {'editor': 'Phrase', 'status': 'Accepted'},
                   'editorControls': {'selected': [], 'selectedCount': 0, 'applied': [], 'appliedCount': 0}}
        cases = [
            ('complete_phrase_job', {}),
            ('confirm_phrase_segments', {'scope': 'selected', 'ids': []}),
            ('confirm_phrase_segments', {'scope': 'numbered', 'ids': ['7', '7']}),
        ]
        for name, args in cases:
            with self.subTest(name=name, arguments=args), patch.object(
                    server, 'openai_json', return_value=server.EditorCall(name, args)):
                self.assertEqual(self.post('/chat', body=json.dumps(payload))[0], 502)

    def test_new_chat_actions_follow_editor_capabilities(self):
        payload={'message':'Resolve the comment on segment 2.', 'mode':'api','authorized':True,'segments':[],
                 'jobContext':{'editor':'Phrase','status':'New','writable':True},
                 'editorControls':{'selected':[],'selectedCount':0,'applied':[],'appliedCount':0,
                                   'capabilities':['resolve_phrase_comment','refresh_phrase_discovery']}}
        with patch.object(server,'openai_json',return_value=server.EditorCall('resolve_phrase_comment',{'id':'2'})):
            self.assertEqual(self.post('/chat',body=json.dumps(payload))[1]['editorAction'],
                             {'name':'resolve_phrase_comment','id':'2'})
            payload['jobContext']['writable']=False
            self.assertEqual(self.post('/chat',body=json.dumps(payload))[0],502)
        with patch.object(server,'openai_json',return_value=server.EditorCall('refresh_phrase_discovery',{})):
            self.assertEqual(self.post('/chat',body=json.dumps(payload))[1]['editorAction'],{'name':'refresh_phrase_discovery'})

    def test_chat_discards_suggestions_that_repeat_the_current_target(self):
        row = {'id': '1', 'source': 'NIGHT SHIFT', 'target': 'NIGHT SHIFT',
               'locked': False, 'confirmed': False, 'tagged': False}
        payload = {'message': 'Review the existing title.', 'mode': 'api', 'authorized': True,
                   'workflow': 'MTPE', 'segments': [row]}
        answer = {'answer': 'Keep the title.', 'proposals': [
            {'id': '1', 'target': row['target'], 'reason': 'Use the approved title.'},
        ]}
        with patch.object(server, 'openai_json', return_value=answer):
            status, result = self.post('/chat', body=json.dumps(payload))
        self.assertEqual((status, result['proposals']), (200, []))

    def test_chat_keeps_evidence_from_the_submitted_job_context(self):
        row = {'id': '1', 'source': 'Shop the example', 'target': 'Køb eksemplet',
               'locked': False, 'confirmed': False, 'tagged': False}
        payload = {'message': 'Review this example.', 'mode': 'api', 'authorized': True,
                   'workflow': 'Revision', 'segments': [row],
                   'references': 'Example style guide\nUse Shop for retail links.',
                   'qaWarnings': [{'id': '1', 'message': 'Term not used'}, {'id': '2', 'message': 'Extra space'}]}
        suggestion = {'id': '1', 'target': 'Shop eksemplet', 'reason': 'Use the approved wording for links.',
                      'evidence': [
                          {'kind': 'reference', 'excerpt': 'Use Shop for retail links.'},
                          {'kind': 'reference', 'excerpt': 'An invented rule.'},
                          {'kind': 'qa', 'excerpt': 'Extra space'},
                          {'kind': 'source', 'excerpt': 'Shop the example'},
                          {'kind': 'qa', 'excerpt': 'Term not used'},
                      ]}
        with patch.object(server, 'KEY', 'test-provider-key'), patch.object(
            server.OPENAI_HTTP, 'open', return_value=self.completion({'answer': '', 'proposals': [suggestion]}),
        ):
            status, result = self.post('/chat', body=json.dumps(payload))
        self.assertEqual(status, 200)
        self.assertEqual(result['proposals'][0]['evidence'], [
            {'kind': 'reference', 'excerpt': 'Use Shop for retail links.', 'line': 2},
            {'kind': 'source', 'excerpt': 'Shop the example'},
            {'kind': 'qa', 'excerpt': 'Term not used'},
        ])

    def test_unknown_phrase_workflow_and_termbase_precedence(self):
        row = dict(id='1', source='Size guide', target='Guide', confirmed=True, locked=False, tagged=False)
        matches = [dict(type=kind, source='Size guide', target='Størrelsesguide', name=name, score=score,
                        status=status, matchId=match_id) for kind,name,score,status,match_id in
                   [('TM','Retail memory','100','','m'), ('TB','Danish glossary','','required','t')]]
        payload = {'message':'Review this job.', 'mode':'api','workflow':'Unknown','authorized':True,'reviewSegments':True,
                   'jobContext':{'editor':'Phrase','status':'New','writable':False},'segments':[row],
                   'catEvidence':[{'id':'1','note':'','matches':matches}]}
        result = {'answer':'','proposals':[{'id':'1','target':'Størrelsesguide','reason':'Use the required term.',
                  'evidence':[{'kind':'cat','excerpt':'Størrelsesguide','matchId':'t'}]}]}
        with patch.object(server,'openai_json',return_value=result) as provider:
            status, response = self.post('/chat',body=json.dumps(payload))
        self.assertEqual(status,200)
        citation=response['proposals'][0]['evidence'][0]
        self.assertEqual((citation['resource'],citation['name'],citation['status']),('TB','Danish glossary','required'))
        brief=provider.call_args.args[0][0]['content']
        self.assertIn('applicable mandatory term takes precedence',brief)
        self.assertIn('Translate eligible empty targets',brief)

    def test_cat_evidence_is_tied_to_its_segment(self):
        rows = [dict(id=str(n), source='Example', target='Eksempel', locked=False, confirmed=False, tagged=False)
                for n in (1, 2)]
        context = [
            {'id': '1', 'note': '', 'matches': [{'type': 'TB', 'score': 'TB', 'source': 'Model', 'target': 'Godkendt model'}]},
            {'id': '2', 'note': 'Guide for a different segment.', 'matches': []},
        ]
        payload = {'message': 'Review.', 'mode': 'api', 'authorized': True, 'workflow': 'Revision',
                   'segments': rows, 'catEvidence': context}
        response = {'answer': '', 'proposals': [{'id': '1', 'target': 'Godkendt model', 'reason': 'Approved term.',
            'evidence': [{'kind': 'cat', 'excerpt': 'Guide for a different segment.'},
                         {'kind': 'cat', 'excerpt': 'Godkendt model'}]}]}
        with patch.object(server, 'openai_json', return_value=response) as provider:
            status, result = self.post('/chat', body=json.dumps(payload))
            sent = json.loads(provider.call_args.args[0][1]['content'])['data']
            self.assertEqual(sent['catEvidence'], context)
            self.assertEqual(status, 200)
            self.assertEqual(result['proposals'][0]['evidence'], [
                {'kind': 'cat', 'resource': 'TB', 'excerpt': 'Godkendt model'},
            ])
            provider.reset_mock()
            context[0]['id'] = '8'
            self.assertEqual(self.post('/chat', body=json.dumps(payload))[0], 400)
            provider.assert_not_called()

    def test_paired_setup_uses_a_tested_key_for_the_session(self):
        key = 'sk-synthetic-fixture-key'
        replies = [self.completion({'ok': True}), self.completion({'ok': True})]
        with patch.object(server, 'KEY', ''), patch.object(server.OPENAI_HTTP, 'open', side_effect=replies) as provider:
            status, configured = self.post('/configure-ai', body=json.dumps({'apiKey': key}))
            self.assertEqual((status, configured), (200, {'ok': True, 'apiConfigured': True, 'model': server.MODEL}))
            self.assertEqual(self.post()[1], configured)
            self.assertEqual(self.post('/test-ai')[0], 200)
        self.assertEqual(provider.call_count, 2)
        for call in provider.call_args_list:
            sent_request = call.args[0]
            self.assertEqual(sent_request.get_header('Authorization'), 'Bearer ' + key)
            self.assertNotIn(key, sent_request.data.decode())

    def test_setup_rejects_key_ids_and_invalid_pairing(self):
        with patch.object(server.OPENAI_HTTP, 'open') as provider:
            status, result = self.post('/configure-ai', body='{"apiKey":"key_fixture_identifier"}')
            self.assertEqual(status, 400)
            self.assertIn('This is a key ID', result['error'])
            self.assertNotIn('key_fixture_identifier', result['error'])
            body = '{"apiKey":"sk-synthetic-fixture-key"}'
            self.assertEqual(self.post('/configure-ai', body=body, token='old-pairing-token')[0], 403)
            self.assertEqual(self.post('/configure-ai', body=body, origin='https://example.test')[0], 403)
        provider.assert_not_called()

    def test_setup_keeps_the_current_key_when_openai_rejects_a_replacement(self):
        failure = HTTPError('https://api.openai.com/v1/responses', 401, 'Fixture key rejection', None, None)
        with patch.object(server, 'KEY', 'sk-current-fixture-key'), patch.object(server.OPENAI_HTTP, 'open', side_effect=failure):
            status, result = self.post('/configure-ai', body='{"apiKey":"sk-rejected-fixture-key"}')
            self.assertEqual((status, result['code']), (502, 'api_key_invalid'))
            self.assertEqual(server.KEY, 'sk-current-fixture-key')


if __name__=='__main__':unittest.main()
