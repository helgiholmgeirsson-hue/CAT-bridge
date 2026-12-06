"""Exercise the unpacked extension in a clean Chromium profile."""
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
from phrase_extension_test import verify_phrase_extension
root=Path(__file__).resolve().parents[1]; ext=root/'extension'
environment = os.environ.copy()
environment.pop('OPENAI_API_KEY', None)
server = subprocess.Popen(
    [sys.executable, '-u', str(root / 'backend/server.py')],
    stdout=subprocess.PIPE, text=True, encoding='utf-8', env=environment,
)
try:
    server.stdout.readline()
    label, _, token = server.stdout.readline().strip().partition(': ')
    if not label.startswith('Pairing token') or not token:
        raise RuntimeError('The CAT Bridge test backend did not print a pairing token.')
    with sync_playwright() as p, tempfile.TemporaryDirectory() as temp:
        executable = os.getenv('CHROMIUM')
        browser_options = (
            {'executable_path': executable, 'headless': False}
            if executable else {'channel': 'chromium', 'headless': True}
        )
        ctx = p.chromium.launch_persistent_context(
            temp, **browser_options,
            args=[f'--disable-extensions-except={ext}', f'--load-extension={ext}'],
        )
        sw=ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker',timeout=15000)
        eid=sw.url.split('/')[2]; page=ctx.new_page(); page.goto('http://127.0.0.1:8765/demo')
        # Execute extension scripts via service worker using declared localhost permission.
        tid=sw.evaluate("async()=> (await chrome.tabs.query({url:'http://127.0.0.1:8765/demo'}))[0].id")
        sw.evaluate("async id=>chrome.scripting.executeScript({target:{tabId:id},files:['core.js','content.js']})",tid)
        def rpc(op,**kwargs):
            v=sw.evaluate('async ({id,msg})=>chrome.tabs.sendMessage(id,msg)',{'id':tid,'msg':{'cat':True,'op':op,**kwargs}})
            assert v['ok'],v; return v['value']
        snap=rpc('snapshot');assert snap['workflow']=='MTPE' and snap['mounted']==8
        diag=json.dumps(rpc('diagnostic'));assert 'Save your changes' not in diag and 'Demo job' not in diag
        assert rpc('filter',source='Customer')['mounted']==1;rpc('filter',clear=True)
        q=rpc('runQA');assert len(q['issues'])==2 and q['more'];page.locator('#qaMore').click();q=rpc('qa');assert len(q['issues'])==3 and q['done']
        # Pair and request demo edits from an actual extension origin.
        panel=ctx.new_page();panel.goto(f'chrome-extension://{eid}/panel.html')
        panel.locator('[data-tab="setup"]').click()
        panel.locator('#token').fill(token)
        panel.locator('#connect').click()
        panel.wait_for_function("document.getElementById('backendState').textContent.startsWith('Connected · ')",timeout=7000)
        result=panel.evaluate('''async ({token,segments})=>{const r=await fetch('http://127.0.0.1:8765/chat',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({message:'process remaining',mode:'mock',demo:true,segments})});return {status:r.status,data:await r.json()}}''',{'token':token,'segments':snap['segments']})
        assert result['status']==200,result;assert len(result['data']['proposals'])==4
        # Open the panel as a tab for UI testing; use the browser adapter directly for deterministic tests.
        for item in result['data']['proposals']:
            before=next(s for s in snap['segments'] if s['id']==item['id']);after=rpc('update',before=before,text=item['target']);assert after['target']==item['target']
        q=rpc('runQA');assert len(q['issues'])==1 and q['issues'][0]['id']=='8'
        rpc('qaClick',**q['issues'][0]);assert page.locator('.seg.active .num').inner_text()=='8'
        rpc('qaClick',**q['issues'][0],ignore=True,reason='Synthetic punctuation exception');assert len(rpc('runQA')['issues'])==0
        s=next(s for s in rpc('snapshot')['segments'] if s['id']=='1');assert rpc('confirm',before=s)['confirmed'] is True
        s=next(s for s in rpc('snapshot')['segments'] if s['id']=='3');bad=sw.evaluate('async ({id,s})=>chrome.tabs.sendMessage(id,{cat:true,op:"update",before:s,text:"Bad"})',{'id':tid,'s':s});assert not bad['ok']
        ctx.close();print('Chromium integration passed: extension, authenticated backend, filters, QA, navigation, ignore, edits, confirmation, lock rejection.')
finally:
    if server.poll() is None:
        server.terminate()
    server.wait(timeout=5)

verify_phrase_extension()
