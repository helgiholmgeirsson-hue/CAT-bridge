/* Extracted reference text is scoped to the signed-in CB identity in this profile. */
(function(root) {
  const maxActive=10, maxBytes=384*1024*1024, retention=14*86400000;
  const maxClientFiles=50;
  let database;
  function openDatabase() {
    if (!database) database=new Promise((resolve,reject)=>{
      const req=indexedDB.open('catbridge-references',1);
      req.onupgradeneeded=()=>req.result.createObjectStore('accounts');
      req.onerror=()=>{database=null;reject(req.error);};
      req.onsuccess=()=>{const db=req.result;db.onversionchange=()=>{db.close();database=null;};resolve(db);};
    });
    return database;
  }
  function blank() {
    return {jobs:new Map(),docs:new Map(),clients:new Map(),projects:new Map(),recent:[],expires:0};
  }
  function clearSession(data) {
    data.jobs.clear();data.recent=[];data.expires=0;
    collectUnused(data);
  }
  function collectUnused(data) {
    const used=new Set(data.recent);
    for(const job of data.jobs.values()) for(const id of job.files.keys()) used.add(id);
    for(const client of data.clients.values()) for(const id of client.files) used.add(id);
    for(const id of data.docs.keys()) if (!used.has(id)) data.docs.delete(id);
  }
  async function change(owner,fn) {
    if (!owner) throw Error('Sign in before saving reference material.');
    const db=await openDatabase();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('accounts','readwrite'), store=tx.objectStore('accounts');
      const read=store.get(owner);
      let result,failure;
      read.onsuccess=()=>{
        try {
          const data=read.result || blank();
          if (data.expires && data.expires<=Date.now()) clearSession(data);
          result=fn(data);store.put(data,owner);
        } catch(error) {failure=error;tx.abort();}
      };
      tx.oncomplete=()=>resolve(result);
      tx.onabort=()=>reject(failure||tx.error||Error('Reference storage is unavailable.'));
    });
  }
  function size(item) {return item.bytes ?? new TextEncoder().encode(item.text || '').length;}
  function budget(items) {
    return items.length>maxActive || items.reduce((sum,item)=>sum+size(item),0)>maxBytes
      ? 'Include up to 10 references totaling 384 MB. Deselect a reference to make room.' : '';
  }
  function scopeClient(data,scope) {
    const identity=scope.client || data.projects.get(scope.project);
    if (!identity) return null;
    if (!data.clients.has(identity.id)) data.clients.set(identity.id,{...identity,files:new Set()});
    const client=data.clients.get(identity.id);
    client.name=identity.name;
    return client;
  }
  function jobView(data,scope) {
    const client=scopeClient(data,scope);
    let job=data.jobs.get(scope.job);
    if (!job) {
      const defaults=[...(client?.files || [])];
      const tooMany=budget(defaults.map(id=>data.docs.get(id)).filter(Boolean));
      job={files:new Map(defaults.map(id=>[id,!tooMany])),pasted:'',pastedIncluded:true,mode:'',issues:[],searchState:'not_started',clientChoiceNeeded:Boolean(tooMany)};
      data.jobs.set(scope.job,job);
    }
    const items=[...job.files].filter(([id])=>data.docs.has(id)).map(([id,included])=>({source:data.docs.get(id),included}));
    const recent=data.recent.filter(id=>!client?.files.has(id) && !job.files.has(id)).slice(0,10);
    const other=[...new Set([...(client?.files || []),...recent])].filter(id=>!job.files.has(id) && data.docs.has(id));
    return {items,pasted:job.pasted,pastedIncluded:job.pastedIncluded!==false,mode:job.mode,issues:job.issues||[],searchState:job.searchState,clientChoiceNeeded:job.clientChoiceNeeded,
      available:other.map(id=>data.docs.get(id)),saved:[...(client?.files || [])],
      client:client ? {id:client.id,name:client.name} : null, clients:[...data.clients.values()].map(({id,name})=>({id,name}))};
  }
  function touch(data,id) {data.recent=[id,...data.recent.filter(other=>other!==id)];}
  function trimRecent(data) {
    const saved=new Set([...data.clients.values()].flatMap(client=>[...client.files]));
    let others=0;
    data.recent=data.recent.filter(id=>saved.has(id) || ++others<=10);
  }
  function open(scope) {
    return change(scope.owner,data=>{
      data.expires=scope.expires || (data.expires || Date.now()+retention);
      const view=jobView(data,scope);
      for(const item of view.items.filter(item=>item.included).reverse()) touch(data,item.source.selectionId);
      trimRecent(data);collectUnused(data);
      return jobView(data,scope);
    });
  }
  function update(scope,delta) {
    return change(scope.owner,data=>{
      jobView(data,scope);
      const job=data.jobs.get(scope.job);
      for(const id of delta.removed) job.files.delete(id);
      for(const {source,included} of delta.edits) {
        const id=source.selectionId;
        data.docs.set(id,source);job.files.set(id,included);
        if (included) touch(data,id);
      }
      if ('pasted' in delta) job.pasted=delta.pasted;
      if ('pastedIncluded' in delta) job.pastedIncluded=delta.pastedIncluded;
      if ('mode' in delta) job.mode=delta.mode;
      if ('issues' in delta) job.issues=delta.issues;
      if ('searchState' in delta) job.searchState=delta.searchState;
      if (delta.edits.length || delta.removed.length || delta.pasted) job.clientChoiceNeeded=false;
      const active=[...job.files].filter(([,on])=>on).map(([id])=>data.docs.get(id));
      if (job.pasted && job.pastedIncluded!==false) active.push({text:job.pasted});
      const problem=budget(active);
      if (problem) throw Error(problem);
      trimRecent(data);collectUnused(data);
      return jobView(data,scope);
    });
  }
  function saveClient(scope,source,save,choice) {
    return change(scope.owner,data=>{
      if (choice && !scope.client) data.projects.set(scope.project,choice);
      const client=scopeClient(data,scope);
      if (!client) throw Error('Choose a client for this project first.');
      const id=source.selectionId;
      if (save && !client.files.has(id) && client.files.size>=maxClientFiles)
        throw Error('This client already has 50 saved references. Clear Save to client on one to make room.');
      if (save) {data.docs.set(id,source);client.files.add(id);}
      else client.files.delete(id);
      trimRecent(data);collectUnused(data);
      return jobView(data,scope);
    });
  }
  function selectClient(scope,choice) {
    return change(scope.owner,data=>{
      if (scope.client) throw Error('Phrase already identifies the client for this project.');
      data.projects.set(scope.project,choice);
      const client=scopeClient(data,scope), job=data.jobs.get(scope.job);
      if (job) {
        const ids=[...client.files].filter(id=>!job.files.has(id));
        const active=[...job.files].filter(([,on])=>on).map(([id])=>data.docs.get(id));
        if (job.pasted && job.pastedIncluded!==false) active.push({text:job.pasted});
        const problem=budget([...active,...ids.map(id=>data.docs.get(id))]);
        for(const id of ids) job.files.set(id,!problem);
        job.clientChoiceNeeded=Boolean(problem);
      }
      return jobView(data,scope);
    });
  }
  function disconnect(owner) {
    return change(owner,data=>{
      for (const [id,source] of data.docs) {
        if (!source.google && !['drive'].includes(source.kind)) continue;
        data.docs.delete(id);data.recent=data.recent.filter(key=>key!==id);
        for (const job of data.jobs.values()) { job.files.delete(id);job.issues=[];job.searchState='not_started'; }
        for (const client of data.clients.values()) client.files.delete(id);
      }
    });
  }
  function signOut(owner) {return owner?change(owner,clearSession):Promise.resolve();}
  const api={open,update,saveClient,selectClient,disconnect,signOut,budget,size,retention};
  root.CATReferenceStore=api;
  if (typeof module!=='undefined') module.exports=api;
})(globalThis);
