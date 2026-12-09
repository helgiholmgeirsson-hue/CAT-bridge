"""Exercise the actual adapter in Chromium against the synthetic editor. Extension messaging and demo URL identity are mocked."""
import subprocess,sys,json,urllib.request,urllib.error,os,re
from pathlib import Path
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parents[1]
environment = os.environ.copy()
environment.pop('OPENAI_API_KEY', None)
proc = subprocess.Popen(
    [sys.executable, '-u', str(root / 'backend/server.py')],
    stdout=subprocess.PIPE, text=True, encoding='utf-8', env=environment,
)
try:
    proc.stdout.readline(); token=proc.stdout.readline().strip().split(': ',1)[1]
    with sync_playwright() as p:
        executable = os.getenv('CHROMIUM')
        browser = p.chromium.launch(executable_path=executable, headless=True)
        page=browser.new_page();page.set_content((root/'backend/demo.html').read_text())
        page.evaluate("globalThis.chrome={runtime:{id:'test',onMessage:{addListener:fn=>globalThis.catListener=fn}}}")
        page.evaluate((root/'extension/core.js').read_text())
        page.evaluate('(()=>{const location={origin:"http://127.0.0.1:8765",pathname:"/demo",href:"http://127.0.0.1:8765/demo"};'+(root/'extension/content.js').read_text()+'})()')
        def raw(op,**kwargs):return page.evaluate('m=>new Promise(resolve=>catListener(m,{id:"test"},resolve))',{'cat':True,'op':op,**kwargs})
        def rpc(op,**kwargs):
            v=raw(op,**kwargs);assert v['ok'],v;return v['value']
        snap=rpc('snapshot');assert snap['workflow']=='MTPE' and snap['mounted']==8
        diag=json.dumps(rpc('diagnostic'));assert 'Save your changes' not in diag and 'Demo job' not in diag
        assert rpc('filter',source='Customer')['mounted']==1;rpc('filter',clear=True)
        q=rpc('runQA');assert len(q['issues'])==2 and q['more'];page.locator('#qaMore').click();q=rpc('qa');assert len(q['issues'])==3 and q['done']
        headers={'Origin':'chrome-extension://'+'a'*32,'Authorization':'Bearer '+token,'Content-Type':'application/json'}
        request=urllib.request.Request('http://127.0.0.1:8765/chat',data=json.dumps({'message':'process remaining','mode':'mock','demo':True,'segments':snap['segments']}).encode(),headers=headers)
        result=json.load(urllib.request.urlopen(request));assert len(result['proposals'])==4
        try:urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:8765/health',headers={'Origin':'https://evil.example','Authorization':'Bearer '+token}));raise AssertionError('unauthorized origin accepted')
        except urllib.error.HTTPError as e:assert e.code==403
        for item in result['proposals']:
            before=next(s for s in snap['segments'] if s['id']==item['id']);after=rpc('update',before=before,text=item['target']);assert after['target']==item['target']
        q=rpc('runQA');assert len(q['issues'])==1 and q['issues'][0]['id']=='8'
        rpc('qaClick',**q['issues'][0]);assert page.locator('.seg.active .num').inner_text()=='8'
        rpc('qaClick',**q['issues'][0],ignore=True,reason='Synthetic punctuation exception');assert len(rpc('runQA')['issues'])==0
        s=next(s for s in rpc('snapshot')['segments'] if s['id']=='1');assert rpc('confirm',before=s)['confirmed'] is True
        for id in ('3','4'):
            s=next(s for s in rpc('snapshot')['segments'] if s['id']==id);assert not raw('update',before=s,text='Bad')['ok']
        page.evaluate((root/'extension/phrase.js').read_text())
        page.evaluate((root/'tests/phrase_adapter_test.js').read_text())
        print(page.evaluate("testPhraseAdapter()"))
        print(page.evaluate("testPhraseDiscovery()"))
        def open_panel_fixture(viewport=None):
            panel=browser.new_page(viewport=viewport) if viewport else browser.new_page()
            url='http://127.0.0.1:8765/panel-fixture'
            html=re.sub(r'<script[^>]+></script>','',(root/'extension/panel.html').read_text())
            panel.route(url,lambda route:route.fulfill(content_type='text/html',body=html))
            panel.goto(url)
            return panel
        preview=open_panel_fixture()
        preview.evaluate((root/'tests/proposal_preview_test.js').read_text())
        preview.evaluate("globalThis.previewFixture=mockProposalWorkflow()")
        for script in ('config.js','core.js','phrase.js','phrase-connection.js','job-list.js','references.js','workspace.js',
                       'account.js','reference-store.js','source-panel.js','review-repetitions.js','review-comments.js','review-qa.js','review-flow.js','panel.js'):
            preview.add_script_tag(path=root/'extension'/script)
        print(preview.evaluate("testProposalPreview(previewFixture)"))
        sources=open_panel_fixture()
        sources.evaluate((root/'tests/workspace_test.js').read_text())
        sources.evaluate('mockWorkspace()')
        for script in ('references.js','workspace.js','account.js','reference-store.js'):
            sources.evaluate((root/'extension'/script).read_text())
        print(sources.evaluate('testWorkspaceSources()'))
        sources.evaluate('mockWorkspace()')
        sources.evaluate((root/'extension/source-panel.js').read_text())
        print(sources.evaluate('testWorkspacePanel()'))
        sources.evaluate((root/'tests/reference_catalog_test.js').read_text())
        print(sources.evaluate('testReferenceCatalogue()'))
        managed=open_panel_fixture({'width':320,'height':620})
        managed.add_style_tag(path=root/'extension/panel.css')
        for script in ('proposal_preview_test.js','workspace_test.js'):
            managed.evaluate((root/'tests'/script).read_text())
        managed.evaluate('mockManagedPanel()')
        for script in ('core.js','phrase.js','phrase-connection.js','job-list.js','references.js','workspace.js',
                       'account.js','reference-store.js','source-panel.js','review-repetitions.js','review-comments.js','review-qa.js','review-flow.js','panel.js'):
            managed.add_script_tag(path=root/'extension'/script)
        print(managed.evaluate('testManagedPanel()'))
        browser.close();print('Adapter integration passed: synthetic Chromium DOM, authenticated HTTP backend, filters, QA, navigation, ignore, edits, confirmation, lock/tag rejection. Extension runtime messaging and URL identity mocked.')
finally:
    proc.terminate();proc.wait(timeout=5)
