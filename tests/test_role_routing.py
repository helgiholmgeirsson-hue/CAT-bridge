"""Role-based AI profiles, exercised offline through the managed wire format."""
import io
import json
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

if __package__:
    from . import test_phase_routing as old
else:
    import test_phase_routing as old

ASTRA = 'gpt-6.3-astra'


def modern(phase, **options):
    return old.request(phase, roleRouting=1, **options)


class RoleRouting(unittest.TestCase):
    setUp = old.PhaseRouting.setUp
    post = old.PhaseRouting.post

    def test_pair_and_fixed_server_routes(self):
        pair = self.post({}, '/pair')
        self.assertEqual((pair['phaseRouting'], pair['roleRouting']), (1, 1))
        with patch.object(old.server, 'PROVIDER', 'anthropic'):
            self.assertEqual(self.post({}, '/pair')['roleRouting'], 0)
        self.assertFalse(self.calls)
        for phase, model, effort in (('review', ASTRA, 'medium'), ('chat', ASTRA, 'high'),
                                     ('qa', old.SOL, 'medium'), ('discovery', old.SOL, 'medium'),
                                     ('editing', ASTRA, 'medium'), ('comments', ASTRA, 'high')):
            payload = modern(phase, model='other', effort='max')
            payload['jobContext'].update(model='other', effort='low')
            output = self.post(payload)
            body = self.calls[-1]
            self.assertEqual((body['model'], body['reasoning']['effort'], body['store']),
                             (model, effort, False))
            self.assertEqual((output['phase'], output['effort'], output['model'], output['roleRouting']),
                             (phase, effort, model + '-2026-12-01', 1))

    def test_low_review_is_negotiated_by_each_client(self):
        self.assertEqual(self.post({}, '/pair')['lowReview'], 1)
        with patch.object(old.server, 'PROVIDER', 'anthropic'):
            self.assertEqual(self.post({}, '/pair')['lowReview'], 0)
        for payload, expected in [(modern('review', lowReview=1, effort='max'), 'low'),
                                  (modern('review'), 'medium'), (modern('chat'), 'high'),
                                  (modern('qa'), 'medium')]:
            output = self.post(payload)
            body = self.calls[-1]
            self.assertEqual((output['effort'], body['reasoning']['effort']), (expected, expected))

    def test_low_profile_is_limited_to_valid_role_review(self):
        for version in (0, 2, True, 1.0, '1', None):
            self.post(modern('review', lowReview=version), expected='400 Bad Request')
        for phase in ('chat', 'comments', 'discovery', 'qa', 'editing'):
            self.post(modern(phase, lowReview=1), expected='400 Bad Request')
        self.post(old.request('review', lowReview=1), expected='400 Bad Request')
        self.assertFalse(self.calls)

    def test_low_review_lookup_uses_the_same_profile_on_reassessment(self):
        sequence = [dict(research=[{'id': '7', 'term': 'door'}]), {}, old.keep()]
        self.produce = lambda body: old.response(body['model'], sequence.pop(0))
        data = modern('review', lowReview=1)
        data['jobContext'].update(discovery={'mode': 'full'}, writable=False)
        out = self.post(data)
        self.assertEqual(out['usage']['calls'], 3)
        self.assertEqual([(b['model'], b['reasoning']['effort']) for b in self.calls], [(ASTRA, 'low')] * 3)
        self.assertEqual(self.calls[1]['tools'], [{'type': 'web_search'}])

    def test_invalid_profiles_cannot_reach_the_provider(self):
        for version in (0, 2, True, 1.0, '1', None):
            self.post(old.request('review', roleRouting=version), expected='400 Bad Request')
        self.post(modern('chat', jobContext={}), expected='400 Bad Request')
        self.post(modern('qa', qaWarnings=[]), expected='400 Bad Request')
        self.assertFalse(self.calls)

    def test_claire_web_lookups_and_reassessment_keep_high_effort(self):
        sequence = [dict(research=[{'id': '7', 'term': 'door'}]), {}, old.keep()]
        self.produce = lambda body: old.response(body['model'], sequence.pop(0))
        data = modern('chat', reviewSegments=True)
        data['jobContext'].update(discovery={'mode': 'full'}, writable=False)
        out = self.post(data)
        self.assertEqual(out['usage']['calls'], 3)
        self.assertEqual([(b['model'], b['reasoning']['effort']) for b in self.calls], [(ASTRA, 'high')] * 3)
        self.assertEqual(self.calls[1]['tools'], [{'type': 'web_search'}])

    def test_parallel_old_and_new_clients_do_not_mix_models_or_effort(self):
        wait = threading.Barrier(5, timeout=5)

        def simulate(body):
            wait.wait()
            return old.response(body['model'], old.keep())

        self.produce = simulate
        cases = [(modern('chat'), ASTRA, 'high'), (modern('review'), ASTRA, 'medium'),
                 (modern('qa'), old.SOL, 'medium'), (old.request('chat'), old.ASTRA, 'medium')]
        cases.append((modern('review', lowReview=1), ASTRA, 'low'))
        with ThreadPoolExecutor(max_workers=5) as pool:
            jobs = [pool.submit(self.post, data) for data, _, _ in cases]
            for (data, model, effort), job in zip(cases, jobs):
                out = job.result(timeout=10)
                self.assertEqual((out.get('roleRouting'), out['model'], out['effort']),
                                 (data.get('roleRouting'), model + '-2026-12-01', effort))

    def test_missing_model_wrong_model_or_wrong_effort_blocks_the_answer(self):
        for model, effort in [(None, 'high'), (old.ASTRA, 'high'), (ASTRA+'-other', 'high'), (ASTRA, 'medium')]:
            def simulate(body):
                data = json.loads(old.response(body['model'], old.keep()).read())
                data.update(model=model, reasoning={'effort': effort})
                return io.BytesIO(json.dumps(data).encode())
            self.produce = simulate
            out = self.post(modern('chat'), expected='502 Bad Gateway')
            self.assertEqual(out['code'], 'api_response_invalid')
        self.assertEqual(len(self.calls), 4)


if __name__ == '__main__':
    unittest.main()
