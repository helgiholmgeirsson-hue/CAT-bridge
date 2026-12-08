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


NEW_JOB_CALLS = []


def new_job_model(system, context):
    # The acceptance case: a New job without workflow steps, reviewed as a translation job.
    NEW_JOB_CALLS.append(context)
    assert context['workflow'] == 'Translation'
    job = context['jobContext']
    assert job['status'] == 'New' and job['writable'] is True and job['workflowBasis'] == 'no-steps', job
    assert [row['id'] for row in context['segments']] == ['1', '2', '3']
    assert 'Terminology and translation memory' in system and 'translation assignment' in system
    assert context['catEvidence'][0]['matches'][0] == {
        'type': 'TB', 'score': 'TB preferred', 'source': 'size guide', 'target': 'størrelsesguide', 'resource': 'Shop terms'}
    return {'answer': 'Two corrections.', 'proposals': [
        {'id': '1', 'target': 'Se størrelsesguiden', 'reason': 'Translates the empty target with the preferred term.',
         'evidence': [{'kind': 'cat', 'excerpt': 'størrelsesguide'}]},
        {'id': '2', 'target': 'Gratis returnering inden for 30 dage.', 'reason': 'The source says 30 days; the target said 14.',
         'evidence': [{'kind': 'source', 'excerpt': '30 days'}]},
    ], 'reviews': [
        {'id': '1', 'decision': 'edit', 'reason': 'Empty target.'},
        {'id': '2', 'decision': 'edit', 'reason': 'Wrong number.'},
        {'id': '3', 'decision': 'keep', 'reason': 'Correct translation.', 'evidence': [{'kind': 'target', 'excerpt': 'Læs mere'}]},
    ]}


def fixture_model(messages, tools):
    system = messages[0]['content']
    request = json.loads(messages[1]['content'])
    context = request['data']
    assert 'CAT Bridge startup brief' in system
    if context['jobContext'].get('status') == 'New':
        return new_job_model(system, context)
    assert context['workflow'] == 'MTPE'
    assert context['targetLang'] == 'da-dk'
    assert context['jobContext']['editor'] == 'Phrase'
    discovery = context['jobContext']['discovery']
    assert discovery['editorScan'] == {'read': 7, 'checked': 7, 'complete': True}
    instruction = request['instruction']
    if instruction in (CONFIRM_COMMAND, REVEAL_COMMAND, QA_COMMAND):
        assert set(tool['name'] for tool in tools) == {
            'confirm_phrase_segments', 'open_phrase_segment', 'run_phrase_qa',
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
        assert discovery['mode'] == 'basic' and discovery['references'] is None
        assert [row['id'] for row in context['segments']] == ['7']
        return {'answer': 'One justified correction.', 'proposals': [{
            'id': '7', 'target': QA_TARGET, 'reason': 'Fills a missing target.', 'automatic': True,
            'evidence': [{'kind': 'source', 'excerpt': 'Example source 7'}],
        }]}
    assert discovery['mode'] == 'full'
    assert discovery['references'] == {'state': 'incomplete', 'sourcesRead': 4, 'sourcesIncluded': 3, 'issueCount': 2}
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
        edits={p['id'] for p in value.get('proposals', [])}
        if 'reviews' not in value:
            value['reviews']=[{'id':row['id'],'decision':'edit' if row['id'] in edits else 'open',
                               'reason':'Verified fixture correction.' if row['id'] in edits else 'Requires a translator decision.'}
                              for row in submitted]
        value = {'type': 'message', 'content': [{'type': 'output_text', 'text': json.dumps(value)}]}
    return BytesIO(json.dumps({'status': 'completed', 'output': [value]}).encode())


def install_fixture_routes(context, capture=False):
    fixture_script = (ROOT / 'tests/phrase_adapter_test.js').read_text(encoding='utf-8')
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
    mountFixtureQA(fixture.scroller, true);
    installFixtureBridge(fixture, {{notes: {{1: ['Use the approved Danish wording.']}}, lookups: display => display === 3 ? {{tm: [], tb: []}} : {{
      tm: [{{score: 1.01, source: 'Example ' + display, target: 'TM target ' + display, memory: 'Practice TM'}}],
      tb: display === 1 ? [{{source: 'Memory', termBase: 'Practice terms', targets: [{{text: 'Oversættelseshukommelse', preferred: true}}]}}] : [],
    }}}});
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
        <table id="job-list"><tr id="jobPart-Job99"><td class="jlc--file-info"><a href="#" class="twe">Practice job</a></td>
        <td class="jobStatus">Accepted</td><td class="jlc--project">Training</td></tr>
        <tr id="jobPart-Done88"><td class="jlc--file-info"><a href="#" class="twe">Finished job</a></td>
        <td class="jobStatus">Completed</td></tr></table>'''))
    context.route('https://editor.memsource.com/**', serve(EDITOR_URL, editor_html))


def install_new_job_routes(context):
    fixture_script = (ROOT / 'tests/phrase_adapter_test.js').read_text(encoding='utf-8')
    editor_html = f'''<!doctype html><body><script>{fixture_script}
    const fixture=mountPhraseFixture({{title:'CAT_Bridge_Review_Test_EN-DA-en-da_dk-T.mxliff', chip:null, status:'New', data:[
      {{source:'View the size guide', target:''}},
      {{source:'Free returns within 30 days.', target:'Gratis returnering inden for 14 dage.'}},
      {{source:'Read more', target:'Læs mere'}}]}});
    installFixtureBridge(fixture, {{status:'NEW', steps:0, lookups: display => display===1
      ? {{tm:[], tb:[{{source:'size guide', termBase:'Shop terms', targets:[{{text:'størrelsesguide', preferred:true}}]}}]}}
      : display===3 ? {{tm:[{{score:1.01, source:'Read more', target:'Læs mere', memory:'Shop TM'}}], tb:[]}} : {{tm:[], tb:[]}}}});
    document.querySelector('#qa-tab button').onclick=()=>{{const panel=document.getElementById('qa-panel');panel.hidden=false;panel.classList.add('active');}};
    document.getElementById('qa-run-button').onclick=()=>{{const body=document.querySelector('.qa-panel-body');body.textContent='';
      setTimeout(()=>{{body.innerHTML='<p role="status">No issues found.</p>';}},150);}};
    </script>'''
    shell_html = f'''<!doctype html><title>Review test</title>
    <iframe src="{EDITOR_URL}" style="width:100%;height:90vh;border:0"></iframe>'''

    def serve(url, html):
        def route_request(route):
            if route.request.url == url:
                route.fulfill(content_type='text/html; charset=utf-8', body=html)
            else:
                route.abort()
        return route_request

    context.route('https://cloud.memsource.com/**', serve(JOB_URL, shell_html))
    context.route('https://editor.memsource.com/**', serve(EDITOR_URL, editor_html))


def run_new_job_review(token):
    # Discovery to exactly two suggestions in a New job without a workflow label, applied one at
    # a time; a manual correction withdraws a suggestion; chat confirms, resolves and refreshes.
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
            install_new_job_routes(context)
            panel = context.new_page()
            panel.goto(f'chrome-extension://{extension_id}/panel.html')
            panel.evaluate("localStorage.setItem('catbridge.openaiTermsVersion','4')")
            panel.reload()
            job = context.new_page()
            job.goto(JOB_URL)
            editor = job.frame_locator('iframe')
            expect(editor.locator('#twe_translation_table')).to_be_visible()

            def panel_click(locator):
                job.bring_to_front()
                locator.evaluate('(element) => element.click()')

            def send(text):
                job.bring_to_front()
                panel.locator('#message').fill(text)
                panel_click(panel.locator('#send'))

            panel_click(panel.locator('[data-tab="setup"]'))
            panel.locator('#token').fill(token)
            panel_click(panel.locator('#connect'))
            expect(panel.locator('#backendState')).to_have_text('Connected · API key set')
            panel_click(panel.locator('#closeTool'))
            panel_click(panel.locator('#attach'))
            expect(panel.locator('#status')).to_have_text('Phrase connected')
            expect(panel.locator('#discoveryStatus')).to_have_text('Discovery complete.', timeout=12000)
            expect(panel.locator('#workflow')).to_have_text('Translation · en → da-dk · New')
            expect(panel.locator('#referencePrompt')).to_be_visible()
            assert not NEW_JOB_CALLS
            panel_click(panel.locator('#promptSkip'))

            # Review starts on its own and shows the first suggestion, which can be applied in a New job.
            expect(panel.locator('#proposalTarget1')).to_have_value('Se størrelsesguiden', timeout=12000)
            expect(panel.locator('#applySuggestion')).to_be_enabled()
            expect(panel.locator('.proposal .read-only')).to_have_count(0)
            why = panel.locator('.proposal details').filter(has=panel.get_by_text('Why', exact=True))
            panel_click(why.locator('summary'))
            expect(why).to_contain_text('Phrase termbase “Shop terms” · segment #1')
            rows = editor.locator('.twe_segment')
            panel_click(panel.locator('#applySuggestion'))
            expect(rows.nth(0).locator('.twe_target .te_text_container')).to_have_text('Se størrelsesguiden')
            expect(rows.nth(0).locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Confirmed')
            expect(panel.locator('#proposalTarget2')).to_have_value('Gratis returnering inden for 30 dage.')

            # The translator makes the same correction in Phrase: the outdated suggestion disappears.
            native = job.frames[1]
            native.evaluate("fixture.rows[1].target='Gratis returnering inden for 30 dage.'; fixture.populate()")
            expect(panel.locator('#proposalTarget2')).to_have_count(0, timeout=12000)
            expect(panel.locator('#questionTitle')).to_have_text('1 target needs no edits. Confirm and run QA?', timeout=12000)
            assert native.evaluate('fixture.writes') == [1], native.evaluate('fixture.writes')
            panel_click(panel.get_by_role('button', name='Confirm and run QA', exact=True))
            expect(rows.nth(2).locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Confirmed')
            expect(panel.locator('#runSummary h2')).to_have_text('Needs review', timeout=12000)
            expect(panel.locator('#runSummary')).to_contain_text('1 unconfirmed segment.')

            send('Confirm segment 2')
            expect(panel.locator('#messages')).to_contain_text('Verified 1 of 1 segment confirmations.', timeout=12000)
            expect(rows.nth(1).locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Confirmed')

            native.evaluate("fixture.threads.push({threadId:'t1', display:3, state:'unresolved', text:'Please check the CTA.'}); fixture.activate(3)")
            send('Resolve this')
            expect(panel.locator('#messages')).to_contain_text('Resolved the comment on segment #3.', timeout=12000)
            assert native.evaluate('fixture.threads[0].state') == 'resolved'

            send('Refresh Discovery')
            expect(panel.locator('#event')).to_have_text('Discovery refreshed.', timeout=12000)
            panel_click(panel.locator('#qaTask'))
            expect(panel.locator('#runSummary h2')).to_have_text('Ready for your review', timeout=12000)
            expect(editor.locator('#job-status-button')).to_have_text('New')
            assert len(NEW_JOB_CALLS) == 1, len(NEW_JOB_CALLS)
            print('New-job review passed: automatic Review, two suggestions, a withdrawn suggestion after a manual edit, '
                  'chat confirmation, comment resolution, refresh and QA, with the job left New.')
        finally:
            context.close()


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
                locator.evaluate('(element) => element.click()')

            def send(text):
                job.bring_to_front()
                panel.locator('#message').fill(text)
                job.bring_to_front()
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
            expect(panel.locator('#message')).to_have_attribute('placeholder', 'Ask about something')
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
            panel_click(panel.locator('#changeHistory > summary'))
            panel_click(panel.get_by_role('button', name='Restore original', exact=True))
            expect(panel.locator('#event')).to_contain_text('Restored #1 to “Præcis luft')
            expect(panel.locator('#event')).to_contain_text('(not confirmed). Phrase may keep the confirmed version')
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
            expect(panel.locator('#event')).to_contain_text('Phrase found a new issue.')
            expect(seventh.locator('.twe_target .te_text_container')).to_have_text('Test typo.')
            expect(seventh.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Not confirmed')
            panel_click(panel.locator('#qaTask'))
            expect(panel.locator('#proposalTarget7')).to_have_value(QA_TARGET)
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
            expect(panel.locator('#referencePrompt')).to_be_hidden()
            panel_click(panel.locator('#changeHistory > summary'))
            seventh = editor.locator('.twe_segment[data-position="6"]')
            panel_click(panel.locator('#changeHistory .jobline').filter(has_text='Segment #7')
                        .get_by_role('button', name='Restore original'))
            expect(panel.locator('#event')).to_contain_text('Restored #7 to an empty target (not confirmed).')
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
            panel_click(panel.get_by_role('button', name='Confirm and run QA', exact=True))
            expect(seventh.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Confirmed')
            expect(panel.locator('#runSummary h2')).to_have_text('Needs review', timeout=12000)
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
            # Segment 7 repeats segment 1 with different, confirmed wording: CAT Bridge asks first.
            expect(panel.locator('#questionTitle')).to_have_text('Confirm over different wording in a repetition?')
            expect(panel.locator('#questionDetail')).to_contain_text('confirmed #7 (“Original B.”)')
            assert seventh.locator('.twe_target .te_text_container').text_content() == 'Original B.'
            panel_click(panel.get_by_role('button', name='Confirm anyway', exact=True))
            expect(panel.locator('#event')).to_contain_text('Verified 1 of 1 segment confirmations',timeout=12000)
            expect(panel.locator('#event')).to_contain_text('Phrase also updated repetition #7.')
            expect(seventh.locator('.twe_target .te_text_container')).to_have_text('Reviewed text.')
            expect(seventh.locator('.twe_confirm_icon button')).to_have_attribute('aria-label','Confirmed')
            expect(panel.locator('#changeHistory')).to_contain_text('repetition of #1')
            native.evaluate("fixture.rows[6].target='Translator’s later edit.'; fixture.populate()")
            log=panel.locator('#changeHistory')
            if not log.evaluate('element=>element.open'):
                panel_click(log.locator('summary').first)
            panel_click(log.locator('.jobline').filter(has_text='Segment #1').get_by_role('button',name='Restore original'))
            expect(panel.locator('#questionTitle')).to_have_text('Restore over later changes?')
            expect(panel.locator('#questionDetail')).to_contain_text('Translator’s later edit.')
            panel_click(panel.locator('#questionChoices').get_by_role('button',name='Restore original'))
            expect(panel.locator('#event')).to_contain_text('Restored #1 to “Original A.” (not confirmed), #7 to “Original B.” (confirmed).',timeout=12000)
            expect(first.locator('.twe_target .te_text_container')).to_have_text('Original A.')
            expect(seventh.locator('.twe_target .te_text_container')).to_have_text('Original B.')
            expect(first.locator('.twe_confirm_icon button')).to_have_attribute('aria-label','Not confirmed')
            expect(seventh.locator('.twe_confirm_icon button')).to_have_attribute('aria-label','Confirmed')
            expect(panel.locator('#changeHistory')).to_have_count(0)
            expect(editor.locator('#job-status-button')).to_have_text('Accepted')
            print('Verified guided, semi-automatic and fully automatic workflows, protected repetitions and exact restore.')
            native.evaluate("fixture.rows.forEach(row=>row.confirmed=true);fixture.populate()")
            panel_click(panel.locator('#qaTask'))
            expect(panel.locator('#runSummary h2')).to_have_text('Ready for your review',timeout=12000)
            panel_click(panel.get_by_role('button',name='Finish review',exact=True))
            expect(panel.locator('#jobPicker')).to_be_visible()
            expect(panel.locator('#listedJobs')).to_contain_text('Reviewed in CAT Bridge')
            expect(listing.locator('#jobPart-Job99 .jobStatus')).to_have_text('Accepted')
            expect(editor.locator('#job-status-button')).to_have_text('Accepted')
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
                run_new_job_review(server.TOKEN)
            finally:
                backend.shutdown()
                thread.join()
    print('Phrase workflow passed: explained proposal, exact edit, chat-driven confirmation, reveal, native QA, and reopened job.')
