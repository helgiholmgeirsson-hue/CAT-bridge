"""Exercise the unpacked extension across a synthetic Phrase shell and editor frame."""

import json
import os
import sys
from pathlib import Path
from io import BytesIO
from tempfile import TemporaryDirectory
from threading import Thread
from unittest.mock import patch
from zipfile import ZIP_DEFLATED, ZipFile

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
JOB_URL = 'https://cloud.memsource.com/web/job/Job99/translate'
EDITOR_URL = 'https://editor.memsource.com/twe/translation/job/Project1:Job99'
REFERENCE = 'Prefer everyday words in notices.'
EDITED_TARGET = ' Gennemset dansk tekst\u00a0her. '


def fixture_model(messages):
    system = messages[0]['content']
    context = json.loads(messages[1]['content'])['data']
    assert 'CAT Bridge startup brief' in system
    assert context['workflow'] == 'MTPE'
    assert context['targetLang'] == 'da-dk'
    assert context['jobContext']['editor'] == 'Phrase'
    discovery = context['jobContext']['discovery']
    assert discovery['editorScan'] == {'read': 7, 'checked': 7, 'complete': True}
    if 'Automatic editing is requested.' in system:
        assert discovery['mode'] == 'basic' and discovery['references'] is None
        assert [row['id'] for row in context['segments']] == ['7']
        return {'answer': 'One justified correction.', 'proposals': [{
            'id': '7', 'target': 'Færdig måltekst.', 'reason': 'Fills a missing target.', 'automatic': True,
            'evidence': [{'kind': 'source', 'excerpt': 'Example source 7'}],
        }]}
    assert discovery['mode'] == 'full'
    assert discovery['references'] == {'state': 'incomplete', 'sourcesRead': 3, 'issueCount': 1}
    assert [row['id'] for row in context['segments']] == ['1', '7']
    assert context['references'] == f'Practice brief\n{REFERENCE}'
    assert [row['id'] for row in context['catEvidence']] == ['1', '7']
    assert context['catEvidence'][0]['matches'][0]['type'] == 'TB'
    assert context['referenceEvidence'][0]['title'] == 'Style guide.docx'
    assert any(line == {'line': 2, 'text': REFERENCE} for line in context['referenceEvidence'][0]['passages'])
    return {'answer': 'One correction.', 'proposals': [{
        'id': '1', 'target': 'En enkel dansk tekst.',
        'reason': 'Uses everyday wording for the notice.',
        'evidence': [{'kind': 'reference', 'sourceId': 'ref-1', 'excerpt': REFERENCE}],
    }]}


def install_fixture_routes(context):
    fixture_script = (ROOT / 'tests/phrase_adapter_test.js').read_text(encoding='utf-8')
    editor_html = f'''<!doctype html><body><script>{fixture_script}
    const fixture=mountPhraseFixture({{count:7,persist:true,cat:true}});
    mountFixtureQA(fixture.scroller);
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
    context.route('https://editor.memsource.com/**', serve(EDITOR_URL, editor_html))


def run_in_chromium(token):
    with sync_playwright() as playwright, TemporaryDirectory() as temporary:
        temporary = Path(temporary)
        extension = ROOT / 'extension'

        executable = os.getenv('CHROMIUM')
        options = ({'executable_path': executable, 'headless': False} if executable
                   else {'channel': 'chromium', 'headless': True})
        context = playwright.chromium.launch_persistent_context(
            temporary / 'profile', **options,
            args=[f'--disable-extensions-except={extension}', f'--load-extension={extension}'],
        )
        try:
            install_fixture_routes(context)
            worker = context.service_workers[0] if context.service_workers else context.wait_for_event('serviceworker')
            extension_id = worker.url.split('/')[2]
            panel = context.new_page()
            panel.goto(f'chrome-extension://{extension_id}/panel.html')
            job = context.new_page()
            job.goto(JOB_URL)
            job.bring_to_front()
            editor = job.frame_locator('iframe')
            expect(editor.locator('#twe_translation_table')).to_be_visible()

            def panel_click(locator):
                # The Side Panel's document runs beside the foreground job in Chrome.
                # Invoke the same handler from a background extension page in the test.
                locator.evaluate('(element) => element.click()')

            panel_click(panel.locator('#attach'))
            expect(panel.locator('#status')).to_have_text('Phrase connected')
            expect(panel.locator('#discoveryStatus')).to_have_text('Discovery complete.', timeout=12000)
            expect(panel.locator('#workflow')).to_contain_text('MT Post-Editing')
            expect(panel.locator('#eligible')).to_have_text('2')
            expect(editor.locator('#status-bar-segments')).to_have_attribute('aria-label', 'Confirmed 1 segments out of 7')
            expect(editor.locator('#job-status-button')).to_have_text('Accepted')
            panel_click(panel.locator('[data-tab="setup"]'))
            panel.locator('#token').fill(token)
            panel_click(panel.locator('#connect'))
            expect(panel.locator('#backendState')).to_contain_text('Connected')
            panel_click(panel.locator('[data-tab="discovery"]'))
            panel.locator('#discoveryMode').select_option('enhanced')
            document = BytesIO()
            with ZipFile(document, 'w', ZIP_DEFLATED) as archive:
                archive.writestr('word/document.xml', '<w:document xmlns:w="word"><w:body>'
                                 '<w:p><w:r><w:t>Practice brief</w:t></w:r></w:p>'
                                 f'<w:p><w:r><w:t>{REFERENCE}</w:t></w:r></w:p></w:body></w:document>')
            panel.locator('#referenceFiles').set_input_files({'name': 'Style guide.docx',
                'mimeType': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'buffer': document.getvalue()})
            expect(panel.locator('#referenceSources')).to_contain_text('Style guide.docx')
            panel_click(panel.locator('#outsideReferences summary').first)
            panel.locator('#references').fill(f'Practice brief\n{REFERENCE}')
            panel.locator('#referenceLink').fill('https://company.example/')
            panel_click(panel.locator('#addReferenceLink'))
            expect(panel.locator('#referenceSources')).to_contain_text('Company web page')
            panel.locator('#discoveryMode').select_option('full')
            expect(panel.locator('#referenceSources')).to_contain_text('Danish collection')
            panel_click(panel.locator('[data-tab="chat"]'))
            panel_click(panel.locator('#previewTask'))
            expect(panel.locator('#questionTitle')).to_have_text('Accept AI processing terms')
            panel_click(panel.get_by_role('button', name='Accept and continue', exact=True))
            expect(panel.locator('#proposalTarget1')).to_have_value('En enkel dansk tekst.')
            panel_click(panel.locator('.proposal summary'))
            expect(panel.locator('.proposal blockquote')).to_have_text(REFERENCE)
            expect(panel.locator('.proposal details')).to_contain_text('Style guide.docx · line 2')

            panel.locator('#proposalTarget1').fill(EDITED_TARGET)
            first = editor.locator('.twe_segment[data-position="0"]')
            job.bring_to_front()
            panel_click(panel.locator('#applySuggestion'))
            expect(panel.locator('#event')).to_contain_text('Verified 1 of 1 requested edits')
            assert first.locator('.twe_target .te_text_container').text_content() == EDITED_TARGET
            expect(first.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Not confirmed')

            panel_click(panel.locator('#confirmAppliedEdits'))
            expect(panel.locator('#questionTitle')).to_have_text('Confirm 1 Phrase segment?')
            panel_click(panel.get_by_role('button', name='Confirm segments', exact=True))
            expect(panel.locator('#event')).to_contain_text('Verified 1 of 1 segment confirmations')
            expect(first.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Confirmed')
            panel_click(panel.locator('#qaTask'))
            expect(panel.locator('#qaStatus')).to_contain_text('2 listed issue(s)')
            expect(editor.locator('#job-status-button')).to_have_text('Accepted')

            job.close()
            expect(panel.locator('#status')).to_have_text('Not attached')
            reopened = context.new_page()
            reopened.goto(JOB_URL)
            reopened.bring_to_front()
            editor = reopened.frame_locator('iframe')
            first = editor.locator('.twe_segment[data-position="0"]')
            expect(first.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Confirmed')
            assert first.locator('.twe_target .te_text_container').text_content() == EDITED_TARGET
            expect(editor.locator('#job-status-button')).to_have_text('Accepted')
            panel_click(panel.locator('#attach'))
            expect(panel.locator('#status')).to_have_text('Phrase connected')
            expect(panel.locator('#discoveryStatus')).to_have_text('Discovery complete.', timeout=12000)
            expect(panel.locator('#confirmed')).to_have_text('2')
            panel_click(panel.locator('[data-tab="chat"]'))
            panel.locator('#editReviewMode').select_option('automatic')
            expect(panel.locator('#previewTask')).to_have_text('Start automatic editing')
            reopened.bring_to_front()
            panel_click(panel.locator('#previewTask'))
            expect(panel.locator('#event')).to_contain_text('verified 1 edit and ran Phrase QA')
            seventh = editor.locator('.twe_segment[data-position="6"]')
            expect(seventh.locator('.twe_target .te_text_container')).to_have_text('Færdig måltekst.')
            expect(seventh.locator('.twe_confirm_icon button')).to_have_attribute('aria-label', 'Not confirmed')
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

    with patch.object(server, 'KEY', 'sk-fixture-only'), patch.object(server, 'openai_json', fixture_model), \
            patch.object(server, 'discover_links', linked_references):
        with server.ThreadingHTTPServer((server.HOST, server.PORT), server.Handler) as backend:
            thread = Thread(target=backend.serve_forever, kwargs={'poll_interval': 0.01})
            thread.start()
            try:
                run_in_chromium(server.TOKEN)
            finally:
                backend.shutdown()
                thread.join()
    print('Phrase extension workflow passed: cross-origin attachment, explained proposal, exact edit, confirmation, QA, and reopened job.')
