const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {runInNewContext} = require('node:vm');

async function testDispositions() {
  const rows=['1','2','3','4'].map(id=>({id,nativeId:'s'+id,position:Number(id),source:'Same item',target:'Same target',locked:false,readOnly:false}));
  const issues=rows.map(({id})=>({id,type:'Missing number',message:'Missing number · '+(id==='3'?'49':'5'),ignored:false,canIgnore:id!=='4'}));
  const run={selectedScope:null,held:new Map(),heldEdits:new Map(),questions:new Map(),asked:new Set(),qaHolds:new Set(),pending:[],exceptions:0};
  const scan=()=>({ready:true,issues:issues.map(i=>({...i}))});
  let checks=0;
  let applied=[];
  const env={snap:{coverage:'view',jobTotal:4,segments:rows},reviewCurrent:r=>r===run,C:{same:(a,b)=>a.target===b.target},
    warningKey:w=>JSON.stringify([w.id,w.type,w.message]),currentDiscovery:()=>null,
    canWritePhrase:()=>true,proposals:[],setQuestion(){},showProposals(){},renderRunSummary(){},async finishHandoff(){},event(){},
    async collectPhraseQA(){checks++;return scan();},
    async rpc(op,args){
      if(op==='row') return rows.find(r=>r.id===args.id);
      if(op==='qa') return scan();
      assert.equal(op,'qaIgnoreVerified');
      const issue=issues.find(i=>i.id===args.id);
      assert(issue.canIgnore && !issue.ignored);
      issue.ignored=true; applied.push(issue.id); return scan();
    }};
  const script=readFileSync(require.resolve('../extension/review-qa.js'),'utf8');
  const api=runInNewContext(script+'\n;({warningActions,skipFinding,openRowWarnings,substantiveQA})',env);
  for (const type of ['Not confirmed segment','Segments not confirmed','Unconfirmed segments','Not confirmed'])
    assert.equal(api.substantiveQA({type,ignored:false}),false,type);
  assert.equal(api.substantiveQA({type:'Unconfirmed terminology',ignored:false}),true);
  const statusOnly={ready:true,issues:rows.map(row=>({id:row.id,type:'Not confirmed segment',ignored:false}))};
  assert(rows.every(row=>!api.openRowWarnings(statusOnly,row).length));
  const edit=i=>({id:rows[i].id,before:{...rows[i]},qaIssue:{...issues[i]},qaReview:{baseline:scan()}});
  assert.equal(api.warningActions(run,edit(3))[0].disabled,true);
  await api.skipFinding(run,edit(2));
  assert.equal(checks,0);
  assert.equal(api.openRowWarnings(scan(),rows[2]).length,0);
  assert(!issues[2].ignored);
  rows[2].target+=' updated';
  assert.equal(api.openRowWarnings(scan(),rows[2]).length,1);
  const group=api.warningActions(run,edit(0)).find(a=>a.label==='Ignore all identical (2)');
  assert(group);
  await group.run();
  assert.deepEqual(applied,['1','2']);
  assert.equal(checks,1);
  assert(issues.slice(2).every(w=>!w.ignored));
}
testDispositions().then(()=>console.log('Verified distinct QA values, grouped Ignore, blocked Ignore, Skip and reopening after a manual edit.')).catch(error=>{console.error(error);process.exitCode=1;});
