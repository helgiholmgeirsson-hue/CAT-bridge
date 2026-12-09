"""Exercise the unpacked extension across a synthetic Phrase shell and editor frame."""

import base64
import hashlib
import json
import os
import sys
import shutil
from pathlib import Path
from io import BytesIO
from tempfile import TemporaryDirectory
from threading import Thread
from unittest.mock import patch
from zipfile import ZIP_DEFLATED, ZipFile

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
LIST_URL = 'https://cloud.memsource.com/web/job2/list'
JOB_URL = 'https://cloud.memsource.com/web/job/Job99/translate'
EDITOR_URL = 'https://editor.memsource.com/twe/translation/job/Project1:Job99'
REFERENCE = 'Prefer everyday words in notices.'
ORIGINAL_TARGET = ' Præcis luft\u00a0her. '
EDITED_TARGET = ' Gennemset dansk tekst\u00a0her. '
QA_TARGET = 'Færdig måltekst.'
CONFIRM_COMMAND = 'Could you confirm the target we just put into Phrase?'
QA_COMMAND = 'Please check what the editor’s built-in quality checks flag now.'
REVEAL_COMMAND = 'Show me where segment 1 is in the Phrase editor.'


def fixture_model(messages, tools):
    system = messages[0]['content']
    request = json.loads(messages[1]['content'])
    context = request['data']
    assert 'CAT Bridge startup brief' in system
    if any(warning['message'].startswith('Spelling · Test term') for warning in context.get('qaWarnings') or []):
        return {'answer':'','proposals':[],'question':{'prompt':'Is this spelling approved for this project?',
                'choices':['Use the project spelling','Suggest an alternative']}}
    if 'commentThread' in context:
        request_text=context['commentThread'][-1]
        row,=context['segments']
        corrected='Gratis fragt ved køb over 50 €.'
        if 'approved' in request_text and 'Client approved €50' not in request['instruction']:
            return {'action':'ask','reason':'Only the translator can supply the client decision.',
                    'question':{'prompt':'Has the client approved the €50 threshold?',
                                'choices':['Client approved €50','Approval is pending']}}
        proof={'reason':'The requested amount is in the saved target.','commentQuote':request_text,'targetQuote':'50 €'}
        return dict(proof,action='resolve') if row['target']==corrected else dict(proof,action='edit',target=corrected)
    if context['workflow']=='Translation' and any(r['source'] in ('Birthday banner','50% OFF','Footer label') for r in context['segments']):
        changes=[]
        for row in context['segments']:
            if row['target'].endswith('gav e'):
                changes.append({'id':row['id'],'target':row['target'].replace('gav e','gave'),'reason':'An unintended space splits a word.'})
            if row['target']=='50% rabat':
                changes.append({'id':row['id'],'target':'50 % rabat','reason':'General typography preference.',
                                'evidence':[{'kind':'source','excerpt':'50% OFF'}]})
        return {'answer':'','proposals':changes}
    if context['workflow']=='Translation' and context['jobContext']['rowsInView']==4:
        changes=[]
        for row in context['segments']:
            if row['source']=='Shop the tees':
                group=next(g for g in context['jobContext']['repetitions'] if g['id']==row['id'])
                assert group['count']==2
                target='Shop T-shirts'
            else:
                target='Gratis fragt ved køb over 50 €..' if row['target'].endswith('?') else 'Gratis fragt ved køb over 50 €.'
            if row['target']!=target:
                changes.append({'id':row['id'],'target':target,'automatic':True,'reason':'Verified source and wording.',
                                'evidence':[{'kind':'source','excerpt':row['source']}]})
        return {'answer':'','proposals':changes}
    if context['workflow']=='Translation':
        assert context['jobContext']['status']=='New'
        assert context['jobContext']['discovery']['editorScan']=={'read':3,'checked':3,'complete':True}
        desired={'1':'Se størrelsesguiden','2':'Gratis returnering inden for 30 dage.'}
        changes=[]
        for row in context['segments']:
            if row['id'] not in desired or row['target']==desired[row['id']]:
                continue
            changes.append({'id':row['id'],'target':desired[row['id']],'reason':'Fills the missing target.' if row['id']=='1' else 'The source specifies 30 days.',
                'evidence':[{'kind':'source','excerpt':row['source']}]})
        return {'answer':'','proposals':changes}
    assert context['workflow'] == 'MTPE'
    assert context['targetLang'] == 'da-dk'
    assert context['jobContext']['editor'] == 'Phrase'
    discovery = context['jobContext']['discovery']
    assert discovery['editorScan'] == {'read': 7, 'checked': 7, 'complete': True}
    instruction = request['instruction']
    if instruction in (CONFIRM_COMMAND, REVEAL_COMMAND, QA_COMMAND):
        assert set(tool['name'] for tool in tools) == {
            'confirm_phrase_segments', 'open_phrase_segment', 'run_phrase_qa', 'resolve_phrase_comment', 'refresh_phrase_discovery',
        }
        if instruction == CONFIRM_COMMAND:
            assert context['editorControls']['applied'] == ['1']
            return tool_call('confirm_phrase_segments', {'scope': 'applied', 'ids': []})
        if instruction == REVEAL_COMMAND:
            return tool_call('open_phrase_segment', {'id': '1'})
        assert any('Verified 1 of 1 segment confirmations' in entry['assistant'] for entry in context['history'])
        return tool_call('run_phrase_qa', {})
    if context['qaWarnings']:
        assert [row['id'] for row in context['segments']] == ['7']
        warning, = context['qaWarnings']
        assert warning['message'] in ('Empty target', 'Spelling')
        return {'answer': '', 'proposals': [{
            'id': '7', 'target': QA_TARGET, 'reason': 'Provide the complete Danish target.',
            'evidence': [{'kind': 'qa', 'excerpt': warning['message']}],
        }]}
    if 'Automatic editing is requested.' in system:
        assert discovery['mode'] == 'full' and discovery['references']['sourcesIncluded']==3
        assert [row['id'] for row in context['segments']] == ['7']
        return {'answer': 'One justified correction.', 'proposals': [{
            'id': '7', 'target': QA_TARGET, 'reason': 'Fills a missing target.', 'automatic': True,
            'evidence': [{'kind': 'source', 'excerpt': 'Example source 7'}],
        }]}
    if [r['id'] for r in context['segments']]==['1'] and context['segments'][0]['target']=='Original A.':
        assert context['segments'][0]['target']=='Original A.'
        return {'answer':'','proposals':[]}
    assert discovery['mode'] == 'full'
    assert discovery['references'] == {'state': 'incomplete', 'sourcesRead': 4, 'sourcesIncluded': 3, 'issueCount': 2}
    if all(row['confirmed'] for row in context['segments']):
        assert context['jobContext']['reviewScope']=='proofreading'
        return {'answer':'','proposals':[]}
    if [row['id'] for row in context['segments']]==['7']:
        return {'answer':'','proposals':[]}
    assert [row['id'] for row in context['segments']] == ['1', '7']
    assert context['references'] == f'Practice brief\n{REFERENCE}'
    assert [row['id'] for row in context['catEvidence']] == ['1', '7']
    assert context['catEvidence'][0]['matches'][0]['type'] == 'TB'
    assert context['referenceEvidence'][0]['title'] == 'Style guide.docx'
    assert 'Danish collection' not in {source['title'] for source in context['referenceEvidence']}
    assert 'Tøj til hverdagen.' not in json.dumps(context, ensure_ascii=False)
    assert any(line == {'line': 2, 'text': REFERENCE} for line in context['referenceEvidence'][0]['passages'])
    return {'answer': 'One correction.', 'proposals': [{
        'id': '1', 'target': 'En enkel dansk tekst.',
        'reason': 'Uses everyday wording for the notice.',
        'evidence': [{'kind': 'reference', 'sourceId': 'ref-1', 'excerpt': REFERENCE}],
    }]}


def tool_call(name, arguments):
    return {'type': 'function_call', 'name': name, 'arguments': json.dumps(arguments)}


def fixture_openai(request, timeout):
    assert request.full_url == 'https://api.openai.com/v1/responses'
    body = json.loads(request.data)
    try:
        value = fixture_model(body['input'], body.get('tools', []))
    except AssertionError:
        # The service redacts exceptions. Expose fixture assertions only in this synthetic test.
        import traceback
        traceback.print_exc()
        raise
    if value.get('type') != 'function_call':
        submitted=json.loads(body['input'][1]['content'])['data']['segments']
        context_is_translation=json.loads(body['input'][1]['content'])['data'].get('workflow')=='Translation'
        edits={p['id'] for p in value.get('proposals', [])}
        value['reviews']=[{'id':row['id'],'decision':'edit' if row['id'] in edits else 'keep' if context_is_translation else 'open',
                           'reason':'Verified fixture correction.' if row['id'] in edits else 'Requires a translator decision.'}
                          for row in submitted]
        value = {'type': 'message', 'content': [{'type': 'output_text', 'text': json.dumps(value)}]}
    return BytesIO(json.dumps({'status': 'completed', 'output': [value]}).encode())


def install_fixture_routes(context, capture=False):
    fixture_script = '\n'.join((ROOT/'tests'/name).read_text(encoding='utf-8') for name in ('phrase_adapter_test.js','phrase_state_fixture.js'))
    appearance = '''<style>
        body { padding: 16px; font: 15px system-ui, sans-serif; color: #172d40; background: #f7f9fc; }
        #navbar-header-container::before { content: 'Synthetic Phrase editor'; font-size: 24px; font-weight: 750; }
        .wf-chip { margin: 8px 0; color: #607487; }
        #job-status-button { color: #12634d; background: #e7f5ed; border: 1px solid #c8e5d4; border-radius: 6px; padding: 6px 10px; }
        #status-bar-segments { padding: 15px 0; font-weight: 750; }
        #status-bar-segments::before { content: attr(aria-label); }
        input { border: 1px solid #c9d5e0; padding: 7px; border-radius: 5px; margin-bottom: 12px; }
        #twe_translation_table { background: white; border: 1px solid #dce4ec; border-radius: 6px; }
        .twe_segment { border-bottom: 1px solid #e6ebf0; box-sizing: border-box; }
        .twe_selected { background: #deedf5; }
        .twe_position { text-align: center; font-size: 13px; }
        .twe_confirm_icon button { padding: 2px 4px; }
        .twe_confirm_icon button::before { content: '○'; color: #607487; }
        .twe_confirm_icon button[aria-label="Confirmed"]::before { content: '✓'; color: #12634d; font-weight: bold; }
        #qa-tab, #qa-panel, #right-panel-navigation-tabs { margin-top: 12px; }
        #qa-results-table { margin-top: 8px; background: white; border: 1px solid #dce4ec; }
        #qa-results-table td { padding: 5px; }
    </style>''' if capture else ''
    editor_html = f'''<!doctype html>{appearance}<body><script>{fixture_script}
    const fixture=mountPhraseFixture({{count:7,persist:true,cat:true}});
    const phraseState=installPhraseStateFixture(fixture);
    mountFixtureQA(fixture.scroller, true);
    </script>'''
    shell_html = f'''<!doctype html><title>Practice job</title>
    <iframe src="{EDITOR_URL}" style="width:100%;height:90vh;border:0"></iframe>'''

    def serve(url, html):
        def route_request(route):
            if route.request.url == url:
                route.fulfill(content_type='text/html; charset=utf-8', body=html)
            else:
                route.abort()
        return route_request

    context.route('https://cloud.memsource.com/**', serve(JOB_URL, shell_html))
    context.route(LIST_URL, lambda route: route.fulfill(content_type='text/html',body='''
        <table id="job-list"><tr><th>Name</th><th>Status</th><th>Project</th></tr>
        <tr id="jobPart-Job99"><td class="jlc--file-info"><a href="#" class="twe"><span class="fileName">Practice job</span></a></td>
        <td class="jobStatus"><div><span class="statusName">Accepted</span><div class="data" hidden>
        <table><tr><td>Job history</td><td><a href="/web/job/Wrong/translate">Previous job</a></td></tr></table></div></div></td>
        <td class="jlc--project"><a class="project-name">Training</a><div hidden>Project owner</div></td></tr>
        <tr id="jobPart-Done88"><td class="jlc--file-info"><a href="#" class="twe">Finished job</a></td>
        <td class="jobStatus"><span class="statusName">Completed</span><div hidden>Previously Accepted</div></td></tr></table>'''))
    context.route('https://editor.memsource.com/**', serve(EDITOR_URL, editor_html))


def install_test_extension(directory):
    extension = Path(directory) / 'unpacked'
    shutil.copytree(ROOT / 'extension', extension)
    path = extension / 'manifest.json'
    manifest = json.loads(path.read_text())
    key = (ROOT / 'scripts/pilot-extension-public-key.txt').read_text().strip()
    manifest['key'] = key
    path.write_text(json.dumps(manifest), encoding='utf-8')
    digest = hashlib.sha256(base64.b64decode(key)).hexdigest()[:32]
    return extension, ''.join(chr(ord('a')+int(digit,16)) for digit in digest)


def run_in_chromium(token):
    capture_path = os.getenv('CATBRIDGE_OPERATOR_CAPTURE')
    capture = Path(capture_path) if capture_path else None
    if capture:
        capture.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright, TemporaryDirectory() as temporary:
        temporary = Path(temporary)
        extension, extension_id = install_test_extension(temporary)

        executable = os.getenv('CHROMIUM')
        options = ({'executable_path': executable, 'headless': False} if executable
                   else {'channel': 'chromium', 'headless': True})
        context = playwright.chromium.launch_persistent_context(
            temporary / 'profile', **options,
            args=[f'--disable-extensions-except={extension}', f'--load-extension={extension}'],
        )
        try:
            install_fixture_routes(context, capture=bool(capture))
            panel = context.new_page()
            panel.goto(f'chrome-extension://{extension_id}/panel.html')
            job = context.new_page()
            if capture:
                panel.set_viewport_size({'width': 450, 'height': 760})
                job.set_viewport_size({'width': 700, 'height': 760})
            job.goto(JOB_URL)
            job.bring_to_front()
            editor = job.frame_locator('iframe')
            expect(editor.locator('#twe_translation_table')).to_be_visible()

            displayed_job=job

            def panel_click(locator):
                # The Side Panel's document runs beside the foreground job in Chrome.
                # Invoke the same handler from a background extension page in the test.
                displayed_job.bring_to_front()
                expect(locator).to_be_enabled(timeout=12000)
                locator.evaluate('(element) => element.click()')

            def send(text):
                displayed_job.bring_to_front()
                panel.locator('#message').fill(text)
                displayed_job.bring_to_front()
                panel_click(panel.locator('#send'))

            def record(name):
                if capture:
                    panel.evaluate('window.scrollTo(0, 0)')
                    panel.screenshot(path=capture / f'{name}-bridge.png')
                    job.screenshot(path=capture / f'{name}-phrase.png')
                    job.bring_to_front()

            listing = context.new_page()
            listing.goto(LIST_URL)
            displayed_job = listing
            panel_click(panel.locator('#attach'))
            expect(panel.locator('#listedJobs .job-choice')).to_have_count(1)
            expect(panel.locator('#listedJobs .job-choice')).to_have_text('Practice jobTraining')
            panel_click(panel.get_by_role('button', name='Practice job', exact=False))
            displayed_job = job
            expect(panel.locator('#status')).to_have_text('Phrase connected')
            expect(panel.locator('#discoveryStatus')).to_have_text('Discovery complete.', timeout=12000)
            expect(panel.locator('#workflow')).to_contain_text('MT Post-Editing')
            expect(panel.locator('#eligible')).to_have_text('2')
            expect(editor.locator('#status-bar-segments')).to_have_attribute('aria-label', 'Confirmed 1 segments out of 7')
            expect(editor.locator('#job-status-button')).to_have_text('Accepted')
            expect(panel.locator('#referencePrompt')).to_be_visible()
            expect(panel.locator('#linguistIntro')).to_be_hidden()
            expect(panel.locator('#message')).to_have_attribute('placeholder', 'How can I help?')
            panel_click(panel.locator('#promptAdd'))
            panel_click(panel.locator('[data-tab="setup"]'))
            panel.locator('#token').fill(token)
            panel_click(panel.locator('#connect'))
            expect(panel.locator('#backendState')).to_contain_text('Connected')
            panel_click(panel.locator('#jobReferences'))
            expect(panel.locator('#referenceDrop')).to_be_visible()
            document = BytesIO()
            with ZipFile(document, 'w', ZIP_DEFLATED) as archive:
                archive.writestr('word/document.xml', '<w:document xmlns:w="word"><w:body>'
                                 '<w:p><w:r><w:t>Practice brief</w:t></w:r></w:p>'
                                 f'<w:p><w:r><w:t>{REFERENCE}</w:t></w:r></w:p></w:body></w:document>')
            panel.locator('#referenceFiles').set_input_files({'name': 'Style guide.docx',
                'mimeType': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'buffer': document.getvalue()})
            expect(panel.locator('#referenceSources')).to_contain_text('Style guide.docx')
            expect(panel.locator('#inlineSources #jobSources')).to_be_visible()
            client_box=panel.locator('#referenceSources').get_by_role('checkbox',name='Save to client',exact=True)
            panel_click(client_box)
            panel.locator('#clientName').fill('Training client')
            panel_click(panel.locator('#setClient'))
            expect(client_box).to_be_checked()
            expect(panel.locator('#clientLabel')).to_have_text('Client · Training client')
            panel_click(client_box)
            expect(client_box).not_to_be_checked()
            expect(panel.locator('#includedCount')).to_have_text('1 of 1 included')
            panel_click(panel.locator('[data-tab="discovery"]'))
            panel_click(panel.locator('#runDiscovery'))
            expect(panel.locator('#toolTray')).to_be_hidden(timeout=12000)
            expect(panel.locator('#referencePrompt')).to_be_hidden()
            expect(panel.locator('#linguistIntro')).to_be_visible()
            expect(panel.locator('#introText')).to_have_text("I've read the reference material, now I'm all set and ready!")
            expect(panel.locator('#tasks')).to_be_visible()
            panel_click(panel.locator('#jobReferences'))
            panel_click(panel.locator('#outsideReferences summary').first)
            panel.locator('#references').fill(f'Practice brief\n{REFERENCE}')
            panel.locator('#referenceLink').fill('https://company.example/')
            panel_click(panel.locator('#addReferenceLink'))
            expect(panel.locator('#referenceSources')).to_contain_text('Company web page')
            panel_click(panel.locator('[data-tab="discovery"]'))
            panel.locator('#discoveryMode').select_option('full')
            expect(panel.locator('#referenceSources')).to_contain_text('Danish collection')
            expect(panel.locator('#referenceIssueList')).to_contain_text('This build cannot search Gmail or Drive.')
            expect(panel.locator('#referenceIssueList')).to_contain_text('HTTP 403')
            panel_click(panel.get_by_role('checkbox', name='Danish collection', exact=True))
            expect(panel.locator('#includedCount')).to_have_text('3 of 4 included')
            assert panel.locator('#includeAllReferences').evaluate('element => element.indeterminate')
            panel_click(panel.locator('#continueReview'))
            expect(panel.locator('#linguistIntro')).to_be_hidden()
            panel_click(panel.locator('#previewTask'))
            panel_click(panel.get_by_role('button',name='Review unconfirmed (2)',exact=True))
            expect(panel.locator('#questionTitle')).to_have_text('Accept AI processing terms')
            panel_click(panel.get_by_role('button', name='Accept and continue', exact=True))
            expect(panel.locator('#proposalTarget1')).to_have_value('En enkel dansk tekst.')
            why = panel.locator('.proposal details').filter(has=panel.get_by_text('Why', exact=True))
            panel_click(why.locator('summary'))
            expect(why.locator('blockquote')).to_have_text(REFERENCE)
            expect(why).to_contain_text('Style guide.docx · line 2')

            panel.locator('#proposalTarget1').fill(EDITED_TARGET)
            first = editor.locator('.twe_segment[data-position="0"]')
            job.bring_to_front()
            panel_click(panel.locator('#applySuggestion'))
            expect(panel.locator('#event')).to_contain_text('Confirmed 1 of 1 written targets.')
            assert first.locator('.twe_target .te_text_container').text_content() == EDITED_TARGET
            expect(first.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Confirmed')
            panel_click(panel.locator('#openHistory'))
            panel_click(panel.locator('#changeHistory .jobline').get_by_role('button', name='Restore original', exact=True))
            expect(panel.locator('#event')).to_have_text('Restored the original target and confirmation state for #1.')
            assert first.locator('.twe_target .te_text_container').text_content() == ORIGINAL_TARGET
            expect(first.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Not confirmed')

            panel_click(panel.locator('#previewTask'))
            expect(panel.locator('#proposalTarget1')).to_have_value('En enkel dansk tekst.')
            panel.locator('#proposalTarget1').fill(EDITED_TARGET)
            panel_click(panel.locator('.edit-options summary'))
            panel_click(panel.get_by_role('button', name='Apply as draft', exact=True))
            expect(panel.locator('#event')).to_contain_text('Verified 1 of 1 requested edits')
            expect(first.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Not confirmed')
            send(CONFIRM_COMMAND)
            expect(panel.locator('#questionTitle')).to_have_text('Confirm 1 Phrase segment?')
            expect(panel.locator('#questionDetail')).to_contain_text('#1')
            expect(editor.locator('#status-bar-segments')).to_have_attribute('aria-label', 'Confirmed 1 segments out of 7')
            record('01-confirmation-review')
            panel_click(panel.get_by_role('button', name='Confirm segments', exact=True))
            expect(panel.locator('#event')).to_contain_text('Verified 1 of 1 segment confirmations')
            expect(first.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Confirmed')
            expect(editor.locator('#status-bar-segments')).to_have_attribute('aria-label', 'Confirmed 2 segments out of 7')
            record('02-confirmed-in-phrase')
            send(REVEAL_COMMAND)
            expect(panel.locator('#event')).to_contain_text('Revealed segment #1 in Phrase.')
            send(QA_COMMAND)
            expect(panel.locator('#proposalTarget7')).to_have_value(QA_TARGET)
            expect(editor.locator('#qa-results-table')).to_be_visible()
            expect(panel.locator('[data-tab="qa"]')).to_be_hidden()
            expect(panel.locator('#issues')).to_be_empty()
            record('03-native-qa')
            seventh = editor.locator('.twe_segment[data-position="6"]')
            panel.locator('#proposalTarget7').fill('Test typo.')
            panel_click(panel.locator('#applySuggestion'))
            expect(seventh.locator('.twe_target .te_text_container')).to_have_text('Test typo.')
            expect(seventh.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Not confirmed')
            # CB should assess the new spelling warning without another Run QA click.
            expect(panel.locator('#proposalTarget7')).to_have_value(QA_TARGET,timeout=15000)
            panel_click(panel.locator('#applySuggestion'))
            expect(seventh.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Confirmed')
            expect(panel.locator('#runSummary h2')).to_have_text('Needs review')
            expect(editor.locator('#qa-results-table .seq-no', has_text='7')).to_have_count(0)
            expect(editor.locator('#job-status-button')).to_have_text('Accepted')

            job.close()
            listing.bring_to_front()
            expect(panel.locator('#status')).to_have_text('Phrase jobs')
            expect(panel.locator('#listedJobs .job-choice')).to_have_count(1)
            reopened = context.new_page()
            displayed_job=reopened
            reopened.goto(JOB_URL)
            reopened.bring_to_front()
            editor = reopened.frame_locator('iframe')
            first = editor.locator('.twe_segment[data-position="0"]')
            expect(first.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Confirmed')
            assert first.locator('.twe_target .te_text_container').text_content() == EDITED_TARGET
            expect(editor.locator('#job-status-button')).to_have_text('Accepted')
            expect(panel.locator('#status')).to_have_text('Phrase connected')
            expect(panel.locator('#discoveryStatus')).to_have_text('Discovery complete.', timeout=12000)
            expect(panel.locator('#confirmed')).to_have_text('3')
            expect(panel.locator('#jobReferences')).to_have_text('References · 3', timeout=12000)
            expect(panel.locator('#referencePrompt')).to_be_hidden()
            panel_click(panel.locator('#openHistory'))
            expect(panel.locator('#attach')).to_be_enabled()
            expect(panel.locator('#reviewHistory')).to_be_visible()
            expect(panel.locator('#changeHistory > summary')).to_have_text('Changes in this job')
            seventh = editor.locator('.twe_segment[data-position="6"]')
            panel_click(panel.locator('#changeHistory .jobline').filter(has_text='Segment #7')
                        .get_by_role('button', name='Restore original'))
            expect(panel.locator('#event')).to_contain_text('Restored the original target and confirmation state for #7.')
            expect(seventh.locator('.twe_target .te_text_container')).to_be_empty()
            expect(seventh.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Not confirmed')
            panel_click(panel.locator('#editOptions summary'))
            panel.locator('#editReviewMode').select_option('batch')
            reopened.bring_to_front()
            panel_click(panel.locator('#previewTask'))
            expect(panel.locator('#questionTitle')).to_have_text('Confirm 1 reviewed target?', timeout=12000)
            expect(seventh.locator('.twe_target .te_text_container')).to_have_text(QA_TARGET)
            expect(seventh.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Not confirmed')
            panel_click(panel.get_by_role('button', name='Inspect changes', exact=True))
            expect(panel.locator('#changeHistory')).to_be_visible()
            panel_click(panel.locator('#closeTool'))
            panel_click(panel.get_by_role('button', name='Confirm and run QA', exact=True))
            expect(seventh.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Confirmed')
            expect(panel.locator('#runSummary h2')).to_have_text('Needs review', timeout=12000)
            panel_click(panel.locator('#openHistory'))
            panel_click(panel.locator('#changeHistory .jobline').filter(has_text='Segment #7')
                        .get_by_role('button', name='Restore original'))
            expect(seventh.locator('.twe_target .te_text_container')).to_be_empty()
            panel.locator('#editReviewMode').select_option('automatic')
            expect(panel.locator('#previewTask')).to_have_text('Start automatic editing')
            reopened.bring_to_front()
            panel_click(panel.locator('#previewTask'))
            expect(panel.locator('#event')).to_contain_text('Review the remaining warnings in Phrase.')
            expect(seventh.locator('.twe_target .te_text_container')).to_have_text(QA_TARGET)
            expect(seventh.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Confirmed')
            expect(editor.locator('#job-status-button')).to_have_text('Accepted')

            # A native warning can appear in an already confirmed target on a later pass.
            expect(panel.locator('#runSummary h2')).to_have_text('Needs review', timeout=12000)
            native = reopened.frames[1]
            native.evaluate("fixture.rows[6].target='Test typo.'; fixture.populate()")
            panel.locator('#editReviewMode').select_option('each')
            panel_click(panel.locator('#qaTask'))
            expect(panel.locator('#proposalTarget7')).to_have_value(QA_TARGET)
            panel_click(panel.locator('#applySuggestion'))
            expect(seventh.locator('.twe_target .te_text_container')).to_have_text(QA_TARGET)
            expect(seventh.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Confirmed')
            expect(editor.locator('#qa-results-table .seq-no', has_text='7')).to_have_count(0)
            expect(panel.locator('#runSummary h2')).to_have_text('Needs review', timeout=12000)

            # The editor reports pending confirmation as a QA row even when the saved translation is correct.
            native.evaluate("""() => {
                fixture.rows[6].confirmed=false;
                fixture.populate();
                document.querySelector('#qa-run-button').onclick=()=>{
                    document.querySelector('.qa-panel-body').innerHTML='<table id="qa-results-table">'
                      +'<tr seq-no="1"><td class="seq-no">7</td><td class="type-column">Not confirmed segment</td></tr></table>';
                };
            }""")
            expect(panel.locator('#qaTask')).to_be_enabled(timeout=12000)
            panel_click(panel.locator('#qaTask'))
            expect(editor.locator('#qa-results-table .type-column')).to_have_text(['Not confirmed segment'],timeout=12000)
            expect(panel.locator('#runSummary')).to_contain_text('unconfirmed',timeout=12000)
            expect(panel.locator('#qaTask')).to_be_enabled(timeout=12000)
            expect(panel.locator('#runSummary')).not_to_contain_text('Review the remaining warnings')
            expect(panel.locator('#proposalTarget7')).to_have_count(0)
            expect(panel.locator('#question')).to_be_hidden()
            expect(seventh.locator('.twe_target .te_text_container')).to_have_text(QA_TARGET)
            expect(seventh.locator('.twe_confirm_icon button')).to_have_attribute('aria-label','Not confirmed')

            # The handoff can turn ready only after the actual native warnings and open rows clear.
            native.evaluate("""() => {
                fixture.rows.forEach(row=>row.confirmed=true);
                fixture.populate();
                const run=document.querySelector('#qa-run-button');
                run.onclick=()=>{run.disabled=true;setTimeout(()=>{
                    document.querySelector('.qa-panel-body').textContent='No issues found.';
                    run.disabled=false;
                },60)};
            }""")
            panel_click(panel.locator('#qaTask'))
            expect(panel.locator('#runSummary h2')).to_have_text('Ready for your review', timeout=12000)
            expect(editor.locator('#job-status-button')).to_have_text('Accepted')
            panel_click(panel.get_by_role('button', name='View changes',exact=True))
            panel_click(panel.locator('#changeHistory').get_by_role('button',name='Clear history',exact=True))
            panel_click(panel.locator('#questionChoices').get_by_role('button',name='Clear history',exact=True))
            expect(panel.locator('#event')).to_have_text('Change history cleared for this job.')
            native.evaluate("""() => {
                const primary=fixture.rows[0],repeat=fixture.rows[6];
                primary.target='Original A.';primary.confirmed=false;primary.repeatTo=6;
                repeat.source=primary.source;repeat.target='Original B.';repeat.confirmed=true;
                fixture.populate();
            }""")
            panel_click(panel.locator('[data-tab="discovery"]'))
            panel_click(panel.locator('#runDiscovery'))
            expect(panel.locator('#discoveryStatus')).to_have_text('Discovery complete.',timeout=12000)
            expect(panel.locator('#referencePrompt')).to_be_hidden()
            expect(panel.locator('#jobReferences')).to_have_text('References · 3')
            expect(panel.locator('#runSummary h2')).to_have_text('Needs review',timeout=12000)
            expect(panel.locator('#runDiscovery')).to_be_enabled()
            panel_click(panel.locator('[data-tab="segments"]'))
            panel.locator('#segmentLookup').fill('1')
            panel_click(panel.locator('#rows').get_by_role('button',name='Draft target'))
            panel.locator('#draftText').fill('Reviewed text.')
            panel_click(panel.locator('#previewDraft'))
            panel_click(panel.locator('.edit-options summary'))
            panel_click(panel.get_by_role('button', name='Apply as draft', exact=True))
            expect(first.locator('.twe_target .te_text_container')).to_have_text('Reviewed text.')
            expect(first.locator('.twe_confirm_icon button')).to_have_attribute('aria-label','Not confirmed')
            expect(seventh.locator('.twe_target .te_text_container')).to_have_text('Original B.')
            panel_click(panel.locator('#confirmAppliedEdits'))
            panel_click(panel.get_by_role('button', name='Confirm segments', exact=True))
            expect(panel.locator('#event')).to_contain_text('may also change segment 7',timeout=12000)
            expect(seventh.locator('.twe_target .te_text_container')).to_have_text('Original B.')
            expect(first.locator('.twe_confirm_icon button')).to_have_attribute('aria-label','Not confirmed')
            expect(seventh.locator('.twe_confirm_icon button')).to_have_attribute('aria-label','Confirmed')
            expect(editor.locator('#job-status-button')).to_have_text('Accepted')
            print('Verified guided, semi-automatic and fully automatic workflows, protected repetitions and exact restore.')
            native.evaluate("fixture.rows.forEach(row=>row.confirmed=true);fixture.populate()")
            panel_click(panel.locator('#qaTask'))
            expect(panel.locator('#runSummary h2')).to_have_text('Ready for your review',timeout=12000)
            panel_click(panel.get_by_role('button',name='Finish review',exact=True))
            expect(panel.locator('#jobPicker')).to_be_visible()
            expect(panel.locator('#listedJobs')).to_contain_text('Reviewed in CAT Bridge')
            expect(listing.locator('#jobPart-Job99 .statusName')).to_have_text('Accepted')
            expect(editor.locator('#job-status-button')).to_have_text('Accepted')
            new_job='https://cloud.memsource.com/web/job/NewTrial/translate'
            new_frame=EDITOR_URL.replace('Job99','NewTrial')+'?memsourceServerUrl=https%3A%2F%2Fcloud.memsource.com&dc=eu&targetAccount=trial'
            frame_script=chr(10).join((ROOT/'tests'/name).read_text() for name in ('phrase_adapter_test.js','phrase_state_fixture.js'))
            frame_html='<body><script>'+frame_script+"""
              const fixture=mountPhraseFixture({count:3,cat:true});
              Object.assign(fixture.rows[0],{source:'View the size guide',target:''});
              Object.assign(fixture.rows[1],{source:'Free returns within 30 days.',target:'Gratis returnering inden for 14 dage.'});
              Object.assign(fixture.rows[2],{source:'Read more',target:'Læs mere'});
              fixture.populate();document.title='CAT_Bridge_Review_Test_EN-DA-en-da_dk-T.mxliff - CAT web editor';
              document.querySelector('.wf-chip').textContent='';
              document.querySelector('#job-status-button').textContent='New';
              const phraseState=installPhraseStateFixture(fixture,{steps:0,status:'NEW',legacy:false});
              mountFixtureQA(fixture.scroller,true);
            </script>"""
            context.route(new_frame,lambda route:route.fulfill(content_type='text/html',body=frame_html))
            context.route(new_job,lambda route:route.fulfill(content_type='text/html',body='<iframe src="'+new_frame+'"></iframe>'))
            trial=context.new_page()
            trial.goto(new_job)
            displayed_job=trial
            panel_click(panel.locator('#attach'))
            expect(panel.locator('#referencePrompt')).to_be_visible(timeout=12000)
            panel_click(panel.locator('#promptSkip'))
            expect(panel.locator('#proposalTarget1')).to_have_value('Se størrelsesguiden',timeout=15000)
            expect(panel.locator('#proposalView')).to_be_visible()
            expect(panel.locator('#proposalTarget3')).to_have_count(0)
            expect(panel.locator('#applySuggestion')).to_be_enabled()
            expect(panel.locator('#qaTask')).to_be_hidden()
            expect(panel.locator('#previewTask')).to_be_hidden()
            expect(trial.frame_locator('iframe').locator('#translation-table-virtual-scroll')).to_have_attribute('data-cat-bridge-review','1')
            original_size=panel.viewport_size
            panel.set_viewport_size({'width':350,'height':590})
            assert panel.evaluate("""() => {
                const rect=id=>document.getElementById(id).getBoundingClientRect();
                return rect('applySuggestion').top>=rect('conversation').top &&
                    rect('skipSuggestion').bottom<=rect('composer').top &&
                    rect('proposalView').top>=rect('applySuggestion').bottom;
            }""")
            panel.set_viewport_size(original_size)
            assert trial.frames[1].evaluate('phraseState.counters.opened')==0
            panel_click(panel.locator('#applySuggestion'))
            expect(panel.locator('#proposalTarget2')).to_have_value('Gratis returnering inden for 30 dage.',timeout=12000)
            assert trial.frames[1].evaluate('fixture.rows[0].confirmed') is True
            trial.frames[1].evaluate("fixture.rows[1].target='Gratis returnering inden for 30 dage.';fixture.populate()")
            panel.locator('#editReviewMode').evaluate("select=>select.value='automatic'")
            panel_click(panel.locator('#refreshSuggestions'))
            panel_click(panel.get_by_role('button',name='Review unconfirmed (2)',exact=True))
            expect(panel.locator('#proposalTarget2')).to_have_count(0)
            expect(panel.locator('#questionTitle')).to_contain_text('need no edits',timeout=12000)
            expect(panel.locator('#referencePrompt')).to_be_hidden()
            assert trial.frames[1].evaluate('Boolean(fixture.rows[1].confirmed)') is False
            assert trial.frames[1].evaluate("document.querySelector('#job-status-button').textContent")=='New'
            print('Writable New job prepared two justified targets automatically, kept the third, confirmed the first and respected a saved manual edit.')
            # Saved vs active drafts, mixed and fully confirmed proofreading.
            live=trial.frames[1]
            live.evaluate("""() => {
              Object.assign(fixture.rows[0],{source:'50% OFF',target:'50% rabat',confirmed:true});
              Object.assign(fixture.rows[1],{source:'Birthday banner',target:'Din fødselsdag – din gav e',confirmed:false});
              Object.assign(fixture.rows[2],{source:'Footer label',target:'Læs mere',confirmed:false});
              fixture.populate();phraseState.state.translationTable.segments[1]._translationTable.goToDisplayPosition(2);
              phraseState.setDirty(true);
            }""")
            panel_click(panel.locator('#refreshReview'))
            expect(panel.locator('#draftNotice')).to_contain_text('#2')
            expect(panel.locator('#draftNotice')).to_contain_text('1 of 2 reviewed')
            assert not live.evaluate('fixture.rows[1].confirmed')
            panel_click(panel.get_by_role('button',name='Save draft & review',exact=True))
            expect(panel.locator('#proposalTarget2')).to_have_value('Din fødselsdag – din gave',timeout=12000)
            assert not live.evaluate('fixture.rows[1].confirmed')
            panel_click(panel.locator('#chooseReviewScope'))
            panel_click(panel.get_by_role('button',name='Review all (3)',exact=True))
            expect(panel.locator('#proposalTarget2')).to_have_value('Din fødselsdag – din gave')
            expect(panel.locator('#proposalTarget1')).to_have_count(0)
            expect(panel.locator('#attach')).to_be_enabled()
            live.evaluate("fixture.rows.forEach(r=>r.confirmed=true);fixture.populate()")
            panel_click(panel.locator('#refreshReview'))
            expect(panel.locator('.proposal-meta')).to_contain_text('Confirmed',timeout=12000)
            expect(panel.locator('#proposalTarget2')).to_have_value('Din fødselsdag – din gave')
            expect(panel.locator('#applySuggestion')).to_be_enabled()
            panel_click(panel.locator('#applySuggestion'))
            expect(panel.locator('#attach')).to_be_enabled(timeout=16000)
            assert live.evaluate('fixture.rows[1].target')=='Din fødselsdag – din gave',panel.locator('#event').inner_text()
            expect(trial.frame_locator('iframe').locator('[data-position="1"] .twe_confirm_icon button')).to_have_attribute('aria-label','Confirmed',timeout=12000)
            expect(panel.locator('#attach')).to_be_enabled()
            assert live.evaluate('fixture.rows.every(r=>r.confirmed) && fixture.rows[0].target==="50% rabat"')
            assert live.evaluate("document.querySelector('#job-status-button').textContent")=='New'
            # Rereading a draft also resumes automatically after Phrase saves it.
            live.evaluate("""() => {
              const row=fixture.rows[1];row.target='En gav e';row.confirmed=false;fixture.populate();
              phraseState.setDirty(true);
            }""")
            panel_click(panel.locator('#refreshReview'))
            expect(panel.locator('#draftNotice')).to_be_visible()
            live.evaluate('phraseState.setDirty(false)')
            expect(panel.locator('#proposalTarget2')).to_have_value('En gave',timeout=18000)
            assert not live.evaluate('fixture.rows[1].confirmed')
            print('Verified review scope, user drafts, automatic resumption, client typography and proofreading confirmed targets.')
            # One Phrase-marked group, three different originals, one keep verdict.
            # The fixture propagates only to segment 2; CB must check and finish segment 3.
            scenario=new_job.replace('NewTrial','Repeats')
            scenario_frame=new_frame.replace('NewTrial','Repeats')
            scenario_html='<body><script>'+frame_script+"""
              const fixture=mountPhraseFixture({count:4,cat:true});
              const strings=['Shop t-shirts','Shop T-shirts','Shop tees'];
              for(let i=0;i<3;i++) Object.assign(fixture.rows[i],{source:'Shop the tees',target:strings[i],confirmed:false});
              fixture.rows[0].repeatTo=1;fixture.rows[1].repeatTo=2;
              Object.assign(fixture.rows[3],{source:'Free shipping over €50.',target:'Gratis fragt ved køb over 40 €.',confirmed:true});
              fixture.populate();document.title='Repeats-en-da_dk-T.mxliff - CAT web editor';
              document.querySelector('.wf-chip').textContent='';document.querySelector('#job-status-button').textContent='New';
              const state=installPhraseStateFixture(fixture,{steps:0,status:'NEW',legacy:false});
              const qa=mountFixtureQA(fixture.scroller);
              let checks=0;
              qa.qaRun.onclick=()=>{
                checks++;
                const text=fixture.rows[3].target;
                const warning=text.endsWith('?')?'Incorrect punctuation mark':text.endsWith('..')?'Repeated punctuation':'';
                qa.qaBody.innerHTML=warning?'<table id="qa-results-table"><tr><td class="seq-no">4</td><td class="type-column">'+warning+'</td></tr></table>':'No issues found.';
              };
            </script>"""
            context.route(scenario_frame,lambda route:route.fulfill(content_type='text/html',body=scenario_html))
            context.route(scenario,lambda route:route.fulfill(content_type='text/html',body='<iframe src="'+scenario_frame+'"></iframe>'))
            example=context.new_page()
            example.goto(scenario)
            displayed_job=example
            panel_click(panel.locator('#attach'))
            expect(panel.locator('#referencePrompt')).to_be_visible(timeout=12000)
            panel_click(panel.locator('#promptSkip'))
            panel_click(panel.get_by_role('button',name='Review unconfirmed (3)',exact=True))
            expect(panel.locator('#proposalTarget1')).to_have_value('Shop T-shirts',timeout=15000)
            expect(panel.get_by_text('Also appears in segments 2, 3')).to_be_visible()
            panel_click(panel.locator('#applySuggestion'))
            expect(panel.locator('#questionTitle')).to_have_text('Run Phrase QA?',timeout=30000)
            native=example.frames[1]
            assert native.evaluate("fixture.rows.slice(0,3).every(r=>r.target==='Shop T-shirts' && r.confirmed)")
            native.evaluate("""() => {
                for (const [id,text] of [['one','Use 50 € in the offer.'],['two','Has the client approved the €50 threshold?']])
                  state.threads.set(id,{id,references:{segmentId:'segment:3'},status:{name:'unresolved'},comments:[{id,text}]});
            }""")
            panel_click(panel.locator('#questionChoices').get_by_role('button',name='Run Phrase QA',exact=True))
            expect(panel.get_by_role('button',name='Apply & recheck',exact=True)).to_be_visible(timeout=12000)
            panel_click(panel.get_by_role('button',name='Apply & recheck',exact=True))
            expect(panel.locator('#questionTitle')).to_have_text('Has the client approved the €50 threshold?',timeout=20000)
            assert native.evaluate("state.threads.get('one').status.name")=='resolved'
            assert native.evaluate("state.threads.get('two').status.name")=='unresolved'
            panel_click(panel.get_by_role('button',name='Leave open',exact=True))
            expect(panel.locator('#runSummary h2')).to_have_text('Needs review',timeout=12000)
            expect(panel.get_by_role('button',name='Finish review',exact=True)).to_have_count(0)
            panel_click(panel.locator('#qaTask'))
            expect(panel.locator('#questionTitle')).to_have_text('Has the client approved the €50 threshold?',timeout=12000)
            panel_click(panel.get_by_role('button',name='Client approved €50',exact=True))
            expect(panel.locator('#runSummary h2')).to_have_text('Ready for your review',timeout=12000)
            assert native.evaluate("state.threads.get('two').status.name")=='resolved'
            native.evaluate("fixture.rows[3].target='Gratis fragt ved køb over 50 €?';fixture.populate()")
            send('Use fully automatic mode')
            expect(panel.locator('#editReviewMode')).to_have_value('automatic')
            send('Resolve QA issues and comments')
            expect(example.frame_locator('iframe').locator('[data-position="3"] .twe_target .te_text_container')).to_have_text('Gratis fragt ved køb over 50 €.',timeout=30000)
            expect(panel.locator('#runSummary h2')).to_have_text('Ready for your review',timeout=12000)
            assert native.evaluate("fixture.rows[3].confirmed && document.querySelector('#job-status-button').textContent==='New'")
            panel_click(panel.get_by_role('button', name='View changes',exact=True))
            entry=panel.locator('#changeHistory .jobline').filter(has_text='Segment #1')
            panel_click(entry.get_by_role('button',name='Restore original',exact=True))
            expect(panel.locator('#event')).to_contain_text('Restored the original',timeout=20000)
            assert native.evaluate("fixture.rows.slice(0,3).map(r=>[r.target,r.confirmed])")==[
                ['Shop t-shirts',False],['Shop T-shirts',False],['Shop tees',False]]
            native.evaluate("""() => {
                for (const [id,seg,text] of [['pending',3,'Has the client approved the €50 threshold?'],['other',0,'Check the collection name.']])
                  state.threads.set(id,{id,references:{segmentId:'segment:'+seg},status:{name:'unresolved'},comments:[{id,text}]});
            }""")
            send('Resolve the comment on segment 4')
            expect(panel.locator('#questionTitle')).to_have_text('Has the client approved the €50 threshold?',timeout=15000)
            assert native.evaluate("state.threads.get('pending').status.name")=='unresolved'
            panel_click(panel.get_by_role('button',name='Client approved €50',exact=True))
            expect(panel.locator('#event')).to_have_text('Verified comment resolution on segment 4.',timeout=15000)
            assert native.evaluate("state.threads.get('other').status.name")=='unresolved'
            print('Verified three repetition originals, an unchanged peer, partial propagation, multi-pass native QA, and checked comment closure with a translator decision.')

            # Two identical findings and one different term in otherwise identical segments.
            native.evaluate("""() => {
                state.threads.clear();
                fixture.rows.forEach(row=>{row.confirmed=true;row.target='Reviewed copy.';});
                fixture.populate();
                const ignored=new Set();
                window.ignoredFixtureWarnings=ignored;
                function paint() {
                  qa.qaBody.innerHTML='<table id="qa-results-table"><tbody></tbody></table>';
                  const body=qa.qaBody.querySelector('tbody');
                  for (const [id,term] of [[1,'Test term A'],[2,'Test term A'],[3,'Test term B']]) {
                    if (ignored.has(id)) continue;
                    const row=body.insertRow();
                    row.innerHTML='<td class="seq-no">'+id+'</td><td class="type-column">Spelling</td>'
                      +'<td class="info-column">'+term+'</td><td class="ignore-column"><button aria-label="Ignore">Ignore</button></td>';
                    row.querySelector('button').onclick=()=>{ignored.add(id);paint();};
                    row.querySelector('.type-column').onclick=()=>{
                      fixture.scroller.querySelectorAll('.twe_segment').forEach(el=>
                        el.classList.toggle('twe_active',Number(el.dataset.position)===id-1));
                    };
                  }
                }
                qa.qaRun.onclick=paint;
            }""")
            send('Use one at a time mode')
            expect(panel.locator('#editReviewMode')).to_have_value('each')
            panel_click(panel.locator('#qaTask'))
            choices=panel.locator('#questionChoices')
            group=choices.get_by_role('button',name='Ignore all identical (2)',exact=True)
            expect(group).to_be_enabled(timeout=20000)
            panel_click(group)
            expect(panel.locator('#questionDetail')).to_contain_text('Test term B',timeout=20000)
            assert native.evaluate('[...ignoredFixtureWarnings]')==[1,2]
            expect(choices.get_by_role('button',name='Ignore',exact=True)).to_be_enabled()
            panel_click(choices.get_by_role('button',name='Skip',exact=True))
            expect(panel.locator('#runSummary h2')).to_have_text('QA checked · warnings left open',timeout=12000)
            expect(example.frame_locator('iframe').locator('#qa-results-table .info-column')).to_have_text('Test term B')
            panel_click(panel.get_by_role('button',name='Finish review',exact=True))
            expect(panel.locator('#jobPicker')).to_be_visible(timeout=12000)
            assert native.evaluate("document.querySelector('#job-status-button').textContent")=='New'
            print('Verified native Ignore all identical, a distinct Skip, final QA and return to Jobs without changing status.')

            # The current Jobs view can expose a filename control instead of an editor URL.
            picked_job=new_job.replace('NewTrial','PickedFromList')
            picked_frame=new_frame.replace('NewTrial','PickedFromList')
            context.route(picked_frame,lambda route:route.fulfill(content_type='text/html',body=frame_html))
            context.route(picked_job,lambda route:route.fulfill(content_type='text/html',body='<iframe src="'+picked_frame+'"></iframe>'))
            listing.bring_to_front()
            displayed_job=listing
            listing.evaluate("""destination => {
              document.body.innerHTML='<table><thead><tr><th>Name</th><th>Status</th><th>Project</th></tr></thead><tbody></tbody></table>';
              setTimeout(()=>{
                document.querySelector('tbody').innerHTML='<tr><td><button>Spring banner.xlsx</button></td><td>Accepted</td><td>Catalog</td></tr><tr><td>Closed.xlsx</td><td>Completed</td><td>Catalog</td></tr>';
                document.querySelector('td button').onclick=()=>location.assign(destination);
              },400);
            }""",picked_job)
            panel_click(panel.locator('#refreshJobs'))
            picker=panel.locator('#listedJobs .job-choice')
            expect(picker).to_have_count(1)
            expect(picker).to_contain_text('Spring banner.xlsx')
            expect(panel.locator('#refreshJobs')).to_be_enabled()
            panel_click(picker)
            expect(listing).to_have_url(picked_job,timeout=12000)
            expect(panel.locator('#discoveryStatus')).to_have_text('Discovery complete.',timeout=20000)
            expect(panel.locator('#referencePrompt')).to_be_visible(timeout=12000)
            assert listing.frames[1].evaluate("document.querySelector('#job-status-button').textContent")=='New'
            print('Selected a delayed filename-only row in the job picker, opened its editor and completed Discovery.')


        finally:
            context.close()


def verify_phrase_extension():
    sys.path.insert(0, str(ROOT / 'backend'))
    import server

    def linked_references(payload):
        assert payload['links'] == ['https://company.example/'] and payload['locale'] == 'da-dk'
        sources = [{'title': 'Company web page', 'url': 'https://company.example/', 'kind': 'website',
                    'text': 'Clothing for everyday use.'}]
        issues = []
        if payload['mode'] == 'full':
            sources.append({'title': 'Danish collection', 'url': 'https://company.example/da', 'kind': 'website',
                            'text': 'Tøj til hverdagen.'})
            issues.append('https://company.example/guide · The site returned HTTP 403.')
        return {'sources': sources, 'issues': issues}

    with patch.object(server, 'KEY', 'sk-fixture-only'), patch.object(server.OPENAI_HTTP, 'open', fixture_openai), \
            patch.object(server, 'discover_links', linked_references):
        with server.ThreadingHTTPServer((server.HOST, server.PORT), server.Handler) as backend:
            thread = Thread(target=backend.serve_forever, kwargs={'poll_interval': 0.01})
            thread.start()
            try:
                run_in_chromium(server.TOKEN)
            finally:
                backend.shutdown()
                thread.join()
    print('Phrase workflow passed: explained proposal, exact edit, chat-driven confirmation, reveal, native QA, and reopened job.')
