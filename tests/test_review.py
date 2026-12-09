import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
import server


def segment(key, target='Good target', **extra):
    return dict(id=key, source='The Atlas Dictionary is well known.', target=target,
                locked=False, tagged=False, confirmed=False) | extra


def review(key, decision):
    return {'id': key, 'decision': decision, 'reason': 'Checked against the reference.'}


def data(rows, mode='basic', warnings=None):
    return dict(workflow='MTPE', message='Review the assignment.', segments=rows,
                jobContext={'discovery': {'mode': mode}}, qaWarnings=warnings or [],
                authorized=True, interactive=True, automatic=True, reviewSegments=True)


class ReviewTests(unittest.TestCase):
    def test_project_typography_exception_cannot_carry_over_to_another_assignment(self):
        compact = 'Promotional percentages take no space before the percent sign.'
        spaced = 'Use a space before the percent sign in this publication.'
        warning = 'Missing space before percent sign'
        row = segment('1', source='50% off', target='50% rabat')
        candidate = dict(id='1', decision='exception', reason='The campaign guide specifies this format.',
                         warning=warning, automatic=True,
                         evidence=[{'kind':'reference', 'sourceId':'ref-1', 'excerpt':compact}])
        response = dict(answer='', proposals=[], reviews=[candidate])
        with patch.object(server, 'model_json', return_value=response) as provider:
            for rule, expected in [(compact, 'exception'), (spaced, 'open'), (None, 'open')]:
                with self.subTest(rule=rule):
                    request = data([row], mode='enhanced', warnings=[{'id':'1', 'message':warning}])
                    if rule:
                        request['referenceEvidence'] = [dict(id='ref-1', title='Style guide', kind='file',
                                                             passages=[{'line':1, 'text':rule}])]
                    result = server.ai(request)
                    self.assertEqual(result['reviews'][0]['decision'], expected)
                    system, message = provider.call_args.args[0]
                    self.assertNotIn(compact, system['content'])
                    self.assertNotIn(spaced, system['content'])
                    current = json.loads(message['content'])['data']['referenceEvidence']
                    self.assertEqual(current, request.get('referenceEvidence', []))

    def test_explicit_decisions_only(self):
        rows = [segment(str(n)) for n in range(1, 7)]
        rows[-1]['target'] = ' '
        response = dict(answer='', proposals=[], reviews=[review('1','keep'), review('2','edit'),
                        review('3','open'), review('5','keep'), review('5','keep'), review('6','keep')])
        with patch.object(server,'openai_json',return_value=response):
            decisions = server.ai(data(rows))['reviews']
        self.assertEqual([r['decision'] for r in decisions], ['keep','open','open','open','open','open'])

    def test_only_confirmed_segment_with_native_warning_is_editable(self):
        rows = [segment('1',confirmed=True),segment('2',confirmed=True),segment('3',locked=True)]
        response = dict(answer='', proposals=[{'id':r['id'],'target':'Correct spelling.',
                        'reason':'Correct the spelling.','automatic':True,
                        'evidence':[{'kind':'qa','excerpt':'Spelling'}]} for r in rows],
                        reviews=[review(r['id'],'edit') for r in rows])
        with patch.object(server,'openai_json',return_value=response):
            answer = server.ai(data(rows,warnings=[{'id':'1','message':'Spelling'}]))
        self.assertEqual([p['id'] for p in answer['proposals']], ['1'])
        self.assertTrue(answer['proposals'][0]['automatic'])
        self.assertEqual([r['decision'] for r in answer['reviews']], ['edit','open','open'])

    def test_full_lookup_sends_only_the_term_and_requires_retrieved_evidence(self):
        lookup = {'answer':'', 'proposals':[], 'research':[{'id':'1','term':'Atlas Dictionary'}]}
        page = {'title':'Publisher catalog','url':'https://publisher.example/catalog',
                'text':'Catalog\nThe Atlas Dictionary is the published title.'}
        citation = {'type':'url_citation','url':page['url']}
        lookup_answer = {'output':[{'content':[{'annotations':[citation]}]}]}
        for cited in (True,False):
            verdict = review('1','keep')
            if cited:
                verdict['evidence'] = [{'kind':'reference','sourceId':'web-1','excerpt':'Atlas Dictionary is the published title'}]
            response = {'answer':'Reviewed.', 'proposals':[], 'reviews':[verdict]}
            with patch.object(server,'openai_json',side_effect=[lookup,response]), \
                    patch.object(server,'provider_response',return_value=lookup_answer) as outbound, \
                    patch.object(server,'discover_links',return_value={'sources':[page]}) as fetch:
                record, = server.ai(data([segment('1')], 'full'))['reviews']
            payload = outbound.call_args.args[0]
            self.assertEqual(payload['input'][1]['content'], 'Atlas Dictionary')
            self.assertNotIn('Good target', json.dumps(payload))
            self.assertFalse(payload['store'])
            self.assertEqual(fetch.call_args.args[0]['links'],[page['url']])
            self.assertEqual(record['decision'], 'keep' if cited else 'open')
            if cited:
                self.assertEqual(record['evidence'][0]['url'],page['url'])
                self.assertEqual(record['evidence'][0]['line'],2)

    def test_comment_resolution_requires_evidence_in_both_thread_and_saved_target(self):
        row=segment('1')
        request={**data([row]), 'commentThread':['Please use the approved target.']}
        decision={'action':'resolve','reason':'The target matches.','commentQuote':'approved target','targetQuote':row['target']}
        for change, expected in [({},'resolve'),({'targetQuote':'unseen'},'ask'),({'commentQuote':'unseen'},'ask'),
                                 ({'action':'edit','target':row['target']},'ask')]:
            with patch.object(server,'openai_json',return_value={**decision,**change}):
                self.assertEqual(server.ai(request)['commentDecision']['action'],expected)
        with self.assertRaises(ValueError):
            server.ai({**request,'commentThread':[]})

    def test_native_exception_needs_an_exact_warning_and_project_rule(self):
        row = segment('1')
        rule = 'The approved product name stays in English.'
        for kind, warning, expected in [('reference','Untranslated','exception'),
                                         ('reference','Spelling','open'),('source','Untranslated','open')]:
            decision = dict(id='1', decision='exception', reason='Approved product name.',
                            warning=warning, automatic=True,
                            evidence=[{'kind':kind,'excerpt':rule if kind=='reference' else row['source']}])
            request=data([row],warnings=[{'id':'1','message':'Untranslated'}])
            request['references']=rule
            with patch.object(server,'openai_json',return_value={'answer':'','proposals':[],'reviews':[decision]}):
                verdict,=server.ai(request)['reviews']
            self.assertEqual(verdict['decision'],expected)
            if expected=='exception':
                self.assertEqual(verdict['evidence'][0]['excerpt'],rule)

    def test_private_or_unverifiable_terms_remain_open(self):
        rows = [segment('1'),segment('2'),segment('3')]
        with patch.object(server,'provider_response',side_effect=ValueError()) as outbound:
            sources, missed, matches = server.research_public([
                {'id':'1','term':rows[0]['source']}, {'id':'2','term':'Atlas Dictionary'},
                {'id':'3','term':'Atlas Dictionary'}], rows)
        self.assertEqual((sources, missed, matches),([],{'1','2','3'},{}))
        self.assertEqual(outbound.call_count,1)
        lookup = {'answer':'', 'proposals':[], 'research':[{'id':'1','term':'Atlas Dictionary'}]}
        with patch.object(server,'openai_json',return_value=lookup),patch.object(server,'provider_response') as web:
            self.assertEqual(server.ai(data(rows, 'enhanced'))['reviews'][0]['decision'],'open')
            web.assert_not_called()
