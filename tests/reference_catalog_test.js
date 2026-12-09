async function testReferenceCatalogue() {
  const store=globalThis.CATReferenceStore;
  const owner='test-'+crypto.randomUUID();
  const client={id:'a',name:'Client A'}, other={id:'b',name:'Client B'};
  const job={owner,project:'p',job:'job-a',client};
  const source=i=>({selectionId:'r'+i,title:'Guide '+i,text:'Guidance '+i,bytes:1024});
  const assert=(ok,what)=>{if(!ok) throw Error(what);};
  await store.open(job);
  await store.update(job,{edits:[{source:source(0),included:true},{source:source(1),included:false}],
    removed:[],pasted:'Job instructions',pastedIncluded:false,mode:'enhanced'});
  await store.saveClient(job,source(0),true);
  const reopened=await store.open(job);
  assert(reopened.items.length===2 && !reopened.items[1].included && !reopened.pastedIncluded && reopened.pasted==='Job instructions','Restore the job and its selections.');
  const next=await store.open({...job,job:'job-a2'});
  assert(next.items.length===1 && next.items[0].source.title==='Guide 0','New jobs inherit client references.');
  const different={owner,project:'p2',job:'job-b',client:other};
  const b=await store.open(different);
  assert(!b.items.length && b.available.some(s=>s.title==='Guide 0'),'Other clients see the recent file for manual inclusion.');
  await store.update(different,{edits:[{source:source(0),included:true}],removed:[]});
  await store.saveClient(different,source(0),true);
  await store.saveClient(job,source(0),false);
  assert(!(await store.open({...job,job:'job-a3'})).items.length,'Unchecking changes future defaults.');
  assert((await store.open(job)).items.length===2,'Removing a client default preserves earlier job selections.');
  for(let i=2;i<=13;i++) {
    const j={...job,job:'old-'+i};
    await store.open(j);await store.update(j,{edits:[{source:source(i),included:true}],removed:[]});
  }
  const recent=await store.open({...different,job:'job-b2'});
  assert(recent.available.length===10 && recent.items[0].source.selectionId==='r0','Ten recent files plus client defaults.');
  assert(store.budget(Array(10).fill(source(2)))==='' && store.budget(Array(11).fill(source(2))),'Ten active references.');
  assert(store.budget([{bytes:384*1024*1024}])==='' && store.budget([{bytes:384*1024*1024},{bytes:1}]),'Aggregate size limit.');
  const isolated=await store.open({...job,owner:owner+'-other'});
  assert(!isolated.items.length && !isolated.available.length,'Separate account catalogues.');
  const unknown={owner,job:'unknown',project:'unknown-project',client:null};
  await store.open(unknown);
  assert((await store.selectClient(unknown,other)).items.length===1,'Choosing a known client loads its defaults.');
  assert((await store.open({...unknown,job:'unknown-2'})).items.length===1,'Remember the project to client association.');
  await store.update(different,{edits:[{source:{...source(22),google:true},included:true}],removed:[]});
  await store.saveClient(different,{...source(22),google:true},true);
  await store.disconnect(owner);
  assert(!(await store.open(different)).items.some(i=>i.source.selectionId==='r22'),'Disconnect clears connected material, including saved client copies.');
  await store.signOut(owner);
  const clean=await store.open(job);
  assert(!clean.items.length && !clean.available.length && !clean.pasted,'Sign-out clears job-only material.');
  assert((await store.open({...different,job:'after-login'})).items[0].source.selectionId==='r0','Client files survive sign-out for the same identity.');
  return 'Verified job restore, scope isolation, client defaults, recents, limits, Google disconnect and sign-out.';
}
