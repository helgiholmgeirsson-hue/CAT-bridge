const assert=require('node:assert/strict');const C=require('../extension/core.js');
const base={id:'1',source:'Save',target:'Gem',locked:false,confirmed:false,tagged:false};
assert(C.checkUpdate(base,{...base},'Gem nu'));
for(const change of [{locked:true},{locked:null},{confirmed:true},{confirmed:null},{tagged:true},{target:'changed'}])assert.throws(()=>C.checkUpdate(base,{...base,...change},'Gem nu'));
assert.throws(()=>C.checkUpdate(base,base,'{1>Gem<1}'));assert.throws(()=>C.checkConfirm({...base,target:''}));assert.throws(()=>C.checkConfirm({...base,tagged:true}));assert.equal(C.workflow('MT Post-Editing'),'MTPE');assert.equal(C.workflow('Revision'),'Revision');assert.equal(C.workflow('Unrecognized'),'Unknown');assert(C.allowedURL('https://cloud.memsource.com/web/editor'));assert(!C.allowedURL('https://phrase.com.evil.example'));assert(!C.allowedURL('https://evilphrase.com'));assert(!C.allowedURL('http://phrase.com'));assert(C.allowedURL('http://127.0.0.1:8765/demo'));console.log('Core validation tests passed.');

require('../extension/phrase.js');
require('../extension/phrase-connection.js');
const P=globalThis.CATPhrase;
const tab={id:7,url:'https://cloud.memsource.com/web/job/Job42/translate'};
const frame='https://editor.memsource.com/twe/translation/job/Project1:Job42';
assert.equal(P.shellJobId(tab.url),'Job42');
assert.equal(P.editorIdentity(frame+'?unread=query').jobId,'Job42');
assert.equal(P.editorIdentity(frame.replace('editor.memsource.com','editor.memsource.com.example.net')),null);
assert.equal(P.editorIdentity('https://editor.memsource.com/other'),null);
assert.equal(P.shellJobId('https://cloud.memsource.com/example'),null);
assert(P.hasPhraseParent(['https://cloud.memsource.com'], ''));
assert(P.hasPhraseParent(undefined, 'https://cloud.memsource.com/'));
assert(!P.hasPhraseParent(['https://example.net'], 'https://cloud.memsource.com/'));
assert(!P.hasPhraseParent(['https://cloud.memsource.com', 'https://example.net'], ''));
assert(!P.hasPhraseParent(undefined, 'https://cloud.memsource.com.example.net/'));
assert.throws(()=>C.validateReplacement('Plain text <1}'));
// One editor answer decides what CAT Bridge may do. Phrase's own read-only flag wins; an
// unreadable flag means read-only; a New job that Phrase lets the user edit is editable.
const editable=C.editorCapabilities({readOnly:false,jobStatus:'NEW',workflowSteps:0},{jobStatus:'New'});
assert.equal(editable.writable,true);assert.equal(editable.status,'New');assert.equal(editable.source,'phrase');
assert.equal(C.editorCapabilities({readOnly:true,jobStatus:'ACCEPTED'},{jobStatus:'Accepted'}).writable,false);
const unknown=C.editorCapabilities({readOnly:null,jobStatus:'ACCEPTED'},{jobStatus:'Accepted'});
assert.equal(unknown.writable,false);assert.match(unknown.reason,/did not report/);
assert.equal(C.editorCapabilities(null,{jobStatus:'Accepted'}).writable,true);
assert.equal(C.editorCapabilities(null,{jobStatus:'New'}).writable,true);
for (const status of ['Completed','Delivered','Emailed',''])assert.equal(C.editorCapabilities(null,{jobStatus:status}).writable,false);
assert.deepEqual(C.editorCapabilities({readOnly:false,repetitions:{propagate:true,confirm:true,toLocked:false}}).repetitions,{propagate:true,confirm:true,toLocked:false});
assert.equal(C.statusLabel('COMPLETED_BY_LINGUIST'),'Completed by linguist');
assert(C.phraseDraftable({...base,readOnly:false},editable));
assert(!C.phraseDraftable({...base,readOnly:true},editable));
assert(!C.phraseDraftable({...base,readOnly:false},unknown));
assert(!C.phraseDraftable({...base,readOnly:false},'Accepted'));
assert(C.phraseReviewable({...base,readOnly:true}));
assert(!C.phraseReviewable({...base,confirmed:true}));
// Workflow: a label wins; a project without workflow steps is translation; -T, -MTP and -R1 are fallbacks.
assert.deepEqual(C.resolveWorkflow({label:'MT Post-Editing',step:'T',steps:2}),{workflow:'MTPE',basis:'label'});
assert.deepEqual(C.resolveWorkflow({step:'R1',steps:0}),{workflow:'Translation',basis:'no-steps'});
assert.deepEqual(C.resolveWorkflow({step:'T'}),{workflow:'Translation',basis:'file'});
assert.deepEqual(C.resolveWorkflow({step:'MTP'}),{workflow:'MTPE',basis:'file'});
assert.deepEqual(C.resolveWorkflow({step:'R2',steps:3}),{workflow:'Revision',basis:'file'});
assert.deepEqual(C.resolveWorkflow({step:'X'}),{workflow:'Unknown',basis:'unknown'});
assert.deepEqual(C.resolveWorkflow({label:'Custom QA step',step:'MTP'}),{workflow:'Unknown',basis:'unknown'});
assert.equal(C.repetitionKey({source:'Read more',sourceTags:[]}),C.repetitionKey({source:'Read more'}));
assert.notEqual(C.repetitionKey({source:'Read more',sourceTags:[{id:'1',kind:'open',token:'{1>'}]}),C.repetitionKey({source:'Read more'}));

const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const contentScript=readFileSync(require.resolve('../extension/content.js'),'utf8');

function probeEditor(referrer, parentIsTop=true) {
  const top={};
  const emitted=[];
  let onMessage;
  const {origin, pathname, href}=new URL(frame);
  runInNewContext(contentScript,{
    CATCore:C, CATPhrase:P, location:{origin,pathname,href},
    window:{top,parent:parentIsTop?top:{}},
    document:{referrer},
    chrome:{runtime:{
      id:'fixture', onMessage:{addListener:fn=>{onMessage=fn}},
      sendMessage:async message=>{emitted.push(message)},
    }},
  });
  onMessage({cat:true,op:'locatePhrase',nonce:'attach-test'},{id:'fixture'});
  return emitted;
}

assert.equal(probeEditor('https://cloud.memsource.com/')[0]?.phraseParent,true);
assert.equal(probeEditor('https://example.net/').length,0);
assert.equal(probeEditor('https://cloud.memsource.com/',false).length,0);

async function testConnection(){
  const listeners=new Set();
  let permission=false;
  let multipleFrames=false;
  const allowed={origins:['https://editor.memsource.com/*']};
  globalThis.chrome={
    permissions:{
      contains:async spec=>{assert.deepEqual(spec,allowed);return permission;},
    },
    runtime:{id:'fixture',onMessage:{
      addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn),
    }},
    tabs:{
      sendMessage:async (tabId,message)=>{
        assert.equal(tabId,tab.id);
        if(message.jobId) assert.equal(message.jobId,'Job42');
        const reply={...message,op:'phraseFrame',jobId:'Job42',phraseParent:true};
        const sender={id:'fixture',url:frame,tab:{id:tabId},frameId:2,documentId:'correct'};
        for(const listen of [...listeners]){
          listen(reply,{...sender,tab:{id:9},documentId:'wrong-tab'});
          listen(reply,{...sender,url:frame.replace('Job42','Job77'),documentId:'wrong-job'});
          listen(reply,{...sender,url:frame.replace('memsource.com','memsource.com.evil.example'),documentId:'wrong-origin'});
          listen({...reply,nonce:'wrong'}, {...sender,documentId:'wrong-nonce'});
          if(!message.jobId) {
            listen({...reply,phraseParent:false},{...sender,documentId:'unverified-parent'});
            listen(reply,{...sender,frameId:0,documentId:'top-level'});
            listen(reply,{...sender,tab:{...sender.tab,url:'https://example.net/'},documentId:'wrong-embedding-site'});
            if(multipleFrames) listen(reply,{...sender,documentId:'second-editor'});
          }
          listen(reply,sender);
        }
      },
    },
  };
  await assert.rejects(CATPhraseConnection.connect(tab),/Allow Phrase editor access/);
  const hidden={id:tab.id};
  await assert.rejects(CATPhraseConnection.connect(hidden),/Allow Phrase editor access/);
  permission=true;
  const connected=await CATPhraseConnection.connect(tab);
  assert.deepEqual(connected,{jobId:'Job42',target:{documentId:'correct'}});
  const recovered=await CATPhraseConnection.connect(hidden);
  assert.deepEqual(recovered,connected);
  const attachment={...hidden,...recovered};
  assert(CATPhraseConnection.matchesTab(attachment,hidden));
  assert(CATPhraseConnection.matchesTab(attachment,tab));
  assert(!CATPhraseConnection.matchesTab(attachment,{...tab,url:tab.url.replace('Job42','Job77')}));
  assert(!CATPhraseConnection.matchesTab(attachment,{id:5}));
  multipleFrames=true;
  await assert.rejects(CATPhraseConnection.connect(hidden),/More than one Phrase editor/);
  assert.equal(listeners.size,0);
  console.log('Phrase connection tests passed, including a hidden tab address and ambiguous frames.');
}
testConnection().catch(error=>{console.error(error);process.exitCode=1;});

const inlineTag = {id:'1',kind:'opening',token:'1',offset:6};
const taggedRow = {...base, readOnly:false, source:'Label text', target:'Intro text',
  tagged:true, sourceTags:[inlineTag], targetTags:[inlineTag]};
assert(C.phraseDraftable(taggedRow,editable));
assert.equal(C.expectedTarget(taggedRow,'Introduction text').targetTags[0].offset,13);
assert.equal(C.expectedTarget(taggedRow,'Intro text.').targetTags[0].offset,6);
assert.throws(()=>C.expectedTarget(taggedRow,'Other content'),/crosses an inline tag/);
assert.throws(()=>C.expectedTarget(taggedRow,'Intro Atext'),/crosses an inline tag/);
assert(C.protectedText({...taggedRow,targetTags:[]}));
assert(!C.same(taggedRow,{...taggedRow,targetTags:[{...inlineTag,offset:7}]}));
assert.deepEqual(C.changeRange('A😀Z','A🙂Z'),{start:1,end:3,insert:'🙂'});
assert.deepEqual(C.changeRange(' a\u00a0b ',' a\u00a0c '),{start:3,end:4,insert:'c'});
