const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const core = require('../extension/core');
const code = name => fs.readFileSync(require.resolve(name), 'utf8');
const worker = vm.createContext({});
vm.runInContext(code('../extension/phrase-state.js'), worker);
const command = worker.phraseStateCommand.toString();

async function run() {
  const rows = [
    {source:'View the size guide',target:''},
    {source:'Free returns within 30 days.',target:'Gratis returnering inden for 14 dage.'},
    {source:'Read more',target:'Læs mere'},
  ];
  const elements=rows.map(()=>({}));
  let selected=0;
  const fixture = {rows, select(positions){selected=positions[0];}, populate(){}, save(){}};
  const page = vm.createContext({fixture, setTimeout: fn=>setTimeout(fn,0),
    location:{pathname:'/twe/translation/job/Project:Job'},document:{body:{},querySelectorAll:()=>[elements[selected]],querySelector(selector){
      const index=Number(selector.match(/position-(\d+)/)[1]);
      if (/^#segment-position-\d+$/.test(selector)) return elements[index];
      return {getAttribute:()=>null,click(){
        rows[index].confirmed=!rows[index].confirmed;
        if (rows[index].repeatTo!=null) Object.assign(rows[rows[index].repeatTo],{target:rows[index].target,confirmed:rows[index].confirmed});
      }};
    }}});
  vm.runInContext('window=globalThis',page);
  vm.runInContext(code('./phrase_state_fixture.js'),page);
  const api=vm.runInContext("installPhraseStateFixture(fixture,{steps:0,status:'NEW',legacy:false})",page);
  const invoke=vm.runInContext('('+command+')',page);
  const read=async n=>{
    const snapshot=await invoke('snapshot',{},'Job');
    const r=snapshot.rows[n-1];
    return {id:String(n),nativeId:r.id,source:r.source,target:r.target,locked:r.locked,
      confirmed:r.confirmed,readOnly:snapshot.job.readOnly,tagged:r.hasTags};
  };
  const act=(method,args)=>invoke(method,args,'Job');
  assert.match((await invoke('snapshot',{},'Wrong')).adapterError,/changed/);
  const initial=await act('snapshot',{});
  assert.equal(initial.job.steps,0);
  assert.equal(initial.job.readOnly,false);
  assert.equal(initial.job.jobStatus,'NEW');
  assert.equal(core.phraseReviewable({...await read(1),confirmed:true,readOnly:true}),true);
  assert.equal(core.phraseConfirmable({...await read(1),confirmed:true,readOnly:true},'New'),false);
  assert.deepEqual(core.repetitionPeers({...await read(1),score:100},[await read(2)]),[]);
  const lookup=await act('lookups',{displays:[1,2,3]});
  assert.equal(lookup.segments.length,3);
  assert.equal(lookup.segments[0].tb[0].termBase,'Project glossary');
  assert.equal(lookup.segments[0].tm[0].memory,'Project memory');
  assert.equal(api.counters.opened,0);

  const first=await read(1);
  assert.equal(core.phraseDraftable(first,'New'),true);
  assert.equal((await act('update',{before:first,text:'Se størrelsesguiden'})).target,'Se størrelsesguiden');
  assert.match((await act('update',{before:first,text:'Old proposal'})).adapterError,/changed/);
  assert.equal((await act('confirm',{before:await read(1),confirmed:true})).confirmed,true);
  const second=await read(2);
  rows[1].target='Translator’s saved target';
  assert.match((await act('update',{before:second,text:'Stale decision'})).adapterError,/changed/);
  api.setDirty(true);
  assert.match((await act('update',{before:await read(2),text:'Overwrite'})).adapterError,/unsaved draft/);
  const pending=await act('snapshot',{});
  assert.deepEqual([...pending.job.pendingIds],['1']);
  const before=await read(1);
  assert.match((await act('saveDraft',{before:{...before,target:'Another version'}})).adapterError,/changed/);
  assert.equal((await act('saveDraft',{before})).confirmed,before.confirmed);
  assert.equal((await act('snapshot',{})).job.unsavedSegments,0);
  assert.equal(core.phraseReviewable({...before,confirmed:true},true),true);
  assert.equal(core.phraseReviewable({...before,confirmed:true,locked:true},true),false);
  api.state.readOnlyMode.isReadOnlyMode=true;
  assert.equal(core.phraseReviewable(await read(2)),true);
  assert.match((await act('confirm',{before:await read(2),confirmed:true})).adapterError,/write access/);
  delete api.state.readOnlyMode.isReadOnlyMode;
  assert.equal((await act('snapshot',{})).job.readOnly,null);
  api.state.readOnlyMode.isReadOnlyMode=false;

  Object.assign(rows[0],{source:'Free {1>returns<1}',target:'Fri {1>retur<1}',confirmed:false});
  assert.equal((await act('update',{before:await read(1),text:'Gratis {1>returnering<1}'})).target,'Gratis {1>returnering<1}');
  assert.match((await act('update',{before:await read(1),text:'Gratis returnering'})).adapterError,/Tags/);
  assert.equal(rows[0].target,'Gratis {1>returnering<1}');
  Object.assign(rows[1],{source:rows[0].source,target:'Andet',confirmed:false});
  rows[0].repeatTo=1;
  assert.match((await act('confirm',{before:await read(1),confirmed:true})).adapterError,/repetition/i);
  assert.equal(rows[1].target,'Andet');
  const peer=await read(2);
  assert.equal((await act('confirm',{before:await read(1),confirmed:true,peers:[peer]})).confirmed,true);
  assert.equal(rows[1].target,rows[0].target);
  assert.equal(rows[1].confirmed,true);

  api.threads.set('thread1',{id:'thread1',references:{segmentId:'segment:2'},status:{name:'unresolved'},comments:[{text:'Check wording'}]});
  assert.equal((await act('comments',{id:'3'}))[0].threadId,'thread1');
  const [thread]=await act('openComments',{});
  api.threads.get('thread1').comments.push({text:'Please wait for client approval.'});
  assert.match((await act('resolveComment',{before:await read(3),threadId:'thread1',expectedThread:thread})).adapterError,/changed/);
  const [fresh]=await act('openComments',{});
  fresh.comments=fresh.comments.map(({created,id,text})=>({created,id,text}));
  assert.equal((await act('resolveComment',{before:await read(3),threadId:'thread1',expectedThread:fresh})).state,'resolved');
  assert.equal((await act('comments',{id:'3'})).length,0);
  assert.equal(rows[2].target,'Læs mere');
  assert.equal(api.state.jobStatus.jobStatusState,'NEW');
  console.log('Verified state lookups, writable New, read-only preview, saved manual edits, tags, scoped repetitions and native comment resolution.');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
