/* Model the subset of the Phrase editor used by the installed extension.
   The browser test still traverses the actual extension worker, frame and panel. */
function installPhraseStateFixture(fixture,{steps=1,status='ACCEPTED',legacy=true}={}) {
  const rows=fixture.rows;
  const job=location.pathname.split(':').pop();
  const project=location.pathname.split('/').pop().split(':')[0];
  const config={projectWorkflowStepsCount:steps,_repetitionSettings:{autoPropagateRepetitions:true,confirmRepetitions:true}};
  const counters={lookups:0,opened:0,saves:0};
  const threads=new Map();
  let active=null, dirty=false;
  const table={
    getUnsavedSegments:()=>dirty && active?[active]:[],
    getActiveSegment:()=>active, isSourceActive:()=>false,
    goToDisplayPosition:n=>{active=segments[n-1];counters.opened++;fixture.select([n-1]);},
    saveCurrentSegment:async()=>{fixture.save();fixture.populate();dirty=false;counters.saves++;},
  };
  const segments=rows.map((row,index)=>{
    row.nativeToggle=true;
    const tokens=()=>row.target.match(/\{\d+[>}]|<\d+\}|[\s\S]/gu) || [];
    let left=0,right=0;
    const model={
      getText:()=>row.target,containsTags:()=>tokens().some(t=>t.length>1),
      getTextModelNodes:()=>tokens().map(t=>({isTag:()=>/^\{\d|^<\d/.test(t),getText:()=>t})),
      getTextLength:()=>tokens().length,setSelection:(a,b)=>{left=a;right=b;},
    };
    const replace=text=>{
      const all=tokens();all.splice(left,right-left,text);
      row.target=all.join('');dirty=true;fixture.populate();
    };
    return {_translationTable:table,model:{id:'segment:'+index,position:index,displayPosition:index+1,
      get sourceText(){return row.source;},get targetText(){return row.target;},
      get locked(){return !!row.locked || legacy && [1,2,3,5].includes(index);},
      get repetition(){return Number.isInteger(row.repeatTo) || rows.some(r=>r.repeatTo===index);},
      get firstRepetition(){return Number.isInteger(row.repeatTo);},
      get contextGroup(){return row.note?[{contextType:'note',value:row.note}]:[];}},
      is_confirmed:()=>Boolean(row.confirmed || legacy && index===4),getTargetTextModel:()=>model,
      getContextKey:()=>row.context || '',
      _textEditor:{handleInputText:replace,removeSelectedText:()=>replace(''),getTextArea:()=>({isSource:()=>false})}};
  });
  const state={services:{projectUid:project,tweConfig:config},translationTable:{segments,totalSegments:rows.length},
    readOnlyMode:{isReadOnlyMode:false},jobStatus:{jobStatusState:status},comment:{conversations:{}}};
  document.body.__vue_app__={config:{globalProperties:{$pinia:{state:{value:state}}}}};
  window.TWE={jobParts:{getOpenedJobParts:()=>[{uid:job}]},webApi:{
    getTranslationMemoryResults:async(p,j,body)=>{
      counters.lookups++;
      return {searchResults:[{score:1,source:{text:body.segment},translations:[{text:'Danish fixture memory'}],transMemory:{name:'Project memory'}}]};
    },
    searchInTextByJob:async()=>({searchResults:[{sourceTerm:{text:'size guide'},termBase:{name:'Project glossary'},
      translationTerms:[{text:'størrelsesguide',preferred:true,note:'Retail product pages'}]}]}),
    getConversationsForJobParts:async()=>[...threads.values()],
    updateConversations:async body=>{
      const item=body.items[0],thread=threads.get(item.conversation.id);
      thread.status={name:item.status};return {conversations:[thread]};
    },
  }};
  return {state,config,counters,threads,setDirty:value=>{dirty=value;}};
}
