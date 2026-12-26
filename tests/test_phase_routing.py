"""Offline v0.14 protocol checks. The provider HTTP transport and authentication
are simulated. No live credential, account, model, or editor is used."""
import io
import json
import sys
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
import hosted
import server


SOL = 'gpt-6.2-sol'
ASTRA = 'gpt-6.2-astra'
ROW = dict(id='7', source='Open the door, please. ', target='Åbn døren.', locked=False,
           confirmed=False, tagged=False)
ORIGIN = 'chrome-extension://' + 'b' * 32


def request(phase, **options):
    payload = dict(mode='api', message='Apply the brief.', authorized=True, segments=[dict(ROW)],
                   sourceLang='en', targetLang='da-DK', workflow='MTPE',
                   jobContext={'phase': phase, 'editor': 'Phrase', 'writable': True},
                   reviewSegments=phase in ('review', 'editing', 'qa'))
    if phase == 'qa':
        payload['qaWarnings'] = [{'id': '7', 'message': 'Trailing spaces'}]
    payload.update(options)
    return payload


def response(model, output, usage=True):
    result = {'status': 'completed', 'model': model + '-2026-12-01',
              'output': [{'type': 'message', 'content': [{'type': 'output_text',
                                                           'text': json.dumps(output)}]}]}
    if usage:
        result['usage'] = dict(input_tokens=50, output_tokens=20,
                               input_tokens_details={'cached_tokens': 10},
                               output_tokens_details={'reasoning_tokens': 4})
    return io.BytesIO(json.dumps(result).encode())


def keep():
    return dict(answer='Valid', proposals=[], reviews=[dict(id='7', decision='keep', reason='Valid')])


class PhaseRouting(unittest.TestCase):
    def setUp(self):
        env = patch.multiple(server, PROVIDER='openai', MODEL='legacy-model', KEY='synthetic-key')
        env.start()
        self.addCleanup(env.stop)
        self.api = hosted.ManagedAPI([ORIGIN], lambda token: 'test-subject')
        self.calls = []
        self.produce = lambda body: response(body['model'], keep())

        def http(req, timeout):
            body = json.loads(req.data)
            self.calls.append(body)
            return self.produce(body)

        transport = patch.object(server.OPENAI_HTTP, 'open', side_effect=http)
        transport.start()
        self.addCleanup(transport.stop)

    def post(self, payload, path='/chat', expected='200 OK'):
        data = json.dumps(payload).encode()
        info = {'HTTP_ORIGIN': ORIGIN, 'HTTP_AUTHORIZATION': 'Bearer ' + 'x' * 55,
                'REQUEST_METHOD': 'POST', 'PATH_INFO': path,
                'CONTENT_LENGTH': str(len(data)), 'wsgi.input': io.BytesIO(data)}
        status = []
        result = json.loads(b''.join(self.api(info, lambda code, headers: status.append(code))))
        self.assertEqual(status, [expected], result)
        return result

    def test_pair_capability_and_legacy_requests(self):
        self.assertEqual(self.post({}, '/pair')['phaseRouting'], 1)
        self.assertFalse(self.calls)
        answer = self.post(request('chat', jobContext={'editor': 'Phrase'}))
        self.assertEqual(self.calls[0]['model'], 'legacy-model')
        self.assertEqual(answer, {'answer': 'Valid', 'mode': 'api', 'proposals': []})
        with patch.object(server, 'PROVIDER', 'anthropic'):
            self.assertEqual(self.post({}, '/pair')['phaseRouting'], 0)
            self.post(request('discovery'), expected='400 Bad Request')
        self.assertEqual(len(self.calls), 1)

    def test_sol_astra_sol_handoff_and_request_bound_usage(self):
        original = 'PM, line 1: Use “Åbn døren.” for this offer.'
        shared = {'instruction': original, 'decisions': ['Keep punctuation.']}
        for phase, model in [('discovery', SOL), ('review', ASTRA), ('qa', SOL),
                             ('editing', ASTRA), ('chat', ASTRA)]:
            payload = request(phase, references=original, model='other', effort='max')
            payload['jobContext'].update(shared=shared, model='spoof', effort='low')
            output = self.post(payload)
            body = self.calls[-1]
            self.assertEqual((body['model'], body['reasoning']['effort'], body['store']),
                             (model, 'medium', False))
            self.assertEqual((output['phase'], output['effort'], output['model']),
                             (phase, 'medium', model + '-2026-12-01'))
            self.assertEqual(output['usage'], dict(calls=1, complete=True, inputTokens=50,
                             outputTokens=20, cachedInputTokens=10, reasoningTokens=4))
            self.assertGreaterEqual(output['durationMs'], 0)
            incoming = json.loads(body['input'][1]['content'])['data']
            self.assertEqual(incoming['jobContext']['shared'], shared)
            self.assertEqual(incoming['references'], original)
            self.assertEqual(incoming['segments'][0], ROW)
            if phase == 'discovery':
                shared['notes'] = output['answer']
            elif phase == 'review':
                shared['decisions'].append(output['reviews'][0]['decision'])
        self.assertEqual(server.MODEL, 'legacy-model')

    def test_discovery_cannot_send_any_mutation_or_claim_usage(self):
        fake = dict(answer='Brief.', proposals=[{'id': '7', 'target': 'overwritten'}],
                    editorAction={'action': 'confirm'}, reviews=[{'id': '7'}],
                    model='spoof', usage={'calls': 72}, question={'prompt': 'test'})
        self.produce = lambda body: response(SOL, fake)
        result = self.post(request('discovery', segments=[], references='Notes only'))
        self.assertEqual(result['answer'], 'Brief.')
        self.assertEqual(result['proposals'], [])
        self.assertEqual(result['usage']['calls'], 1)
        self.assertEqual(result['model'], SOL + '-2026-12-01')
        self.assertFalse({'editorAction', 'reviews', 'question'} & result.keys())
        self.assertNotIn('tools', self.calls[0])

    def test_invalid_requests_stop_before_provider(self):
        for sample in (request('discovery', reviewSegments=True), request('discovery', editorControls={'x': 1}),
                       request('qa', reviewSegments=False), request('qa', qaWarnings=[]),
                       request('qa', qaWarnings=[{'id': '3', 'message': 'Not 7'}]),
                       request('qa', segments=[ROW, dict(ROW, id='3')]),
                       request('chat', authorized=False), request('chat', references='x' * 50001),
                       request('other-provider'), request(['bogus'])):
            self.post(sample, expected='400 Bad Request')
        self.assertFalse(self.calls)

    def test_research_calls_and_second_pass_use_same_phase_with_total_usage(self):
        sequence = [dict(research=[{'id': '7', 'term': 'door'}]), {}, keep()]
        self.produce = lambda body: response(body['model'], sequence.pop(0))
        data = request('review')
        data['jobContext']['discovery'] = {'mode': 'full'}
        out = self.post(data)
        self.assertEqual([body['model'] for body in self.calls], [ASTRA] * 3)
        self.assertTrue(all(b['reasoning']['effort'] == 'medium' for b in self.calls))
        self.assertEqual(out['usage'], dict(inputTokens=150, outputTokens=60,
                         cachedInputTokens=30, reasoningTokens=12, calls=3, complete=True))

    def test_simultaneous_jobs_never_share_the_route_or_context(self):
        barrier = threading.Barrier(4, timeout=5)

        def simulate(body):
            data = json.loads(body['input'][1]['content'])['data']
            barrier.wait()
            return response(body['model'], dict(keep(), answer=data['references']))

        self.produce = simulate
        phases = ('discovery', 'chat', 'qa', 'review')
        with ThreadPoolExecutor(max_workers=4) as pool:
            jobs = [pool.submit(self.post, request(phase, references='only-' + phase)) for phase in phases]
            for phase, job in zip(phases, jobs):
                out = job.result(timeout=10)
                self.assertEqual(out['answer'], 'only-' + phase)
                self.assertEqual(out['usage']['calls'], 1)
                self.assertTrue(out['model'].startswith(SOL if phase in ('qa', 'discovery') else ASTRA))

    def test_unavailable_model_has_no_silent_fallback(self):
        self.produce = lambda body: response(ASTRA, keep())
        out = self.post(request('qa'), expected='502 Bad Gateway')
        self.assertEqual(out['code'], 'api_response_invalid')
        self.assertEqual(len(self.calls), 1)
        self.produce = lambda body: response(body['model'], keep(), usage=False)
        out = self.post(request('chat'))
        self.assertEqual(out['usage']['calls'], 1)
        self.assertFalse(out['usage']['complete'])

    def test_malformed_discovery_cannot_feed_the_next_phase(self):
        for answer in (None, '', 'x' * 5001):
            self.produce = lambda body: response(SOL, dict(answer=answer))
            self.post(request('discovery'), expected='502 Bad Gateway')


if __name__ == '__main__':
    unittest.main()
