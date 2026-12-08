/* One discussion at a time. Phrase supplies the thread and verifies the resolution. */
function commentStamp(thread) {
  return JSON.stringify([thread.display,thread.state,thread.comments.map(c=>[c.id,c.text,c.created])]);
}

async function reviewOpenComments(run,qa,view,resume,onlyThread=null) {
  if (!reviewCurrent(run)) return true;
  if (!view.nativePhrase || !view.segments.some(row=>row.nativeId)) {
    if (view.nativePhrase) run.held.set('comments','Phrase discussion access could not be verified.');
    return false;
  }
  let threads;
  try { threads=await rpc('openComments'); }
  catch {
    if (!reviewCurrent(run)) return true;
    run.held.set('comments','Phrase could not return its discussions. Run QA again to retry.');
    return false;
  }
  if (!reviewCurrent(run)) return true;
  run.held.delete('comments');
  run.openCommentRows=new Set(threads.map(t=>String(t.display)));
  run.leftCommentRows=new Set();
  const liveKeys=new Set(threads.map(t=>'comment:'+t.threadId));
  for (const key of run.held.keys()) if (key.startsWith('comment:') && !liveKeys.has(key)) run.held.delete(key);
  for (const thread of threads) {
    if (onlyThread && thread.threadId!==onlyThread) continue;
    const id=String(thread.display), key='comment:'+thread.threadId;
    const row=view.segments.find(r=>r.id===id);
    if (!row?.nativeId || row.readOnly!==false || row.locked!==false || run.selectedScope && !run.selectedScope.has(id)) {
      run.held.set(key,'An open Phrase discussion is on a protected segment or outside this review.');
      continue;
    }
    const messages=thread.comments.map(c=>c.text);
    if (!thread.threadId || !['open','unresolved'].includes(thread.state) || !messages.some(t=>t.trim()) ||
        messages.length>50 || messages.join('').length>12000) {
      run.held.set(key,'Check the full discussion on segment '+id+' in Phrase.');
      continue;
    }
    if (run.commentSkips.get(key)===commentStamp(thread)) {run.leftCommentRows.add(id);continue;}
    if (run.commentEdits.has(key) && qa?.issues.some(w=>w.id===id && substantiveQA(w))) {
      run.held.set(key,'Segment '+id+' · Recheck this discussion after the remaining QA finding clears.');
      continue;
    }
    run.held.delete(key);
    const next=async (latestQA=qa)=>{
      if (!reviewCurrent(run)) return;
      const live=await rpc('scan');
      if (!reviewCurrent(run) || live.viewSignature!==run.view) return;
      snap=live;
      if (!(await reviewOpenComments(run,latestQA,live,resume,onlyThread))) return resume(latestQA);
    };
    const plan=makeRequest('Assess this open Phrase discussion against the saved target and the project instructions.',[row],'api');
    const answer=run.commentAnswers.get(key);
    if (answer?.stamp===commentStamp(thread)) plan.data.message+='\nTranslator’s decision: '+answer.text;
    plan.data.commentThread=messages;
    plan.data.interactive=false;
    plan.commentCheck={run,thread,key,row,qa,next};
    run.stage='comments';
    showStage(run,'Reviewing a Phrase comment','Segment '+id);
    await authorizeAI(plan);
    return true;
  }
  return false;
}

function leaveComment(plan,reason) {
  const {run,thread,key,next}=plan.commentCheck;
  if (!reviewCurrent(run)) return;
  run.commentSkips.set(key,commentStamp(thread));
  run.held.set(key,'Segment '+thread.display+' · '+reason);
  setQuestion(null);
  return next();
}

function commentServiceFailure(plan,error) {
  setQuestion({title:'Retry the comment review?',detail:error.message,
    actions:[{label:'Retry',primary:true,run:()=>executeRequest(plan)}],cancelLabel:'Leave open',
    onCancel:()=>leaveComment(plan,'The AI could not assess this discussion.')});
}

async function handleCommentDecision(plan,decision) {
  const {run,thread,row,qa,next,key}=plan.commentCheck;
  if (!reviewCurrent(run)) return;
  async function current() {
    const live=await rpc('row',{id:row.id,position:row.position});
    const threads=await rpc('comments',{id:row.id});
    const open=threads.find(t=>t.threadId===thread.threadId);
    return reviewCurrent(run) && C.same(row,live) && open && commentStamp(thread)===commentStamp(open);
  }
  if (!(await current())) return next();
  const reason=decision?.reason || 'The discussion needs a translator decision.';
  const clarify=answer=>{
    run.commentAnswers.set(key,{stamp:commentStamp(thread),text:answer.slice(0,4000)});
    return executeRequest({...plan,data:{...plan.data,message:'Assess the discussion using the translator’s decision: '+answer.slice(0,4000)}});
  };
  const ask=(title,actions=[])=>{
    setQuestion({title,segment:{id:row.id,before:row},detail:'Segment '+row.id+' · '+thread.comments.at(-1).text+'\n'+reason,
      actions,reply:clarify,cancelLabel:'Leave open',onCancel:()=>leaveComment(plan,reason)});
  };
  const cited=Boolean(decision?.commentQuote?.trim() && decision?.targetQuote?.trim() &&
    thread.comments.some(c=>c.text.includes(decision.commentQuote)));
  if (decision?.action==='resolve' && cited && row.target.includes(decision.targetQuote)) {
    try { await rpc('resolveComment',{before:row,threadId:thread.threadId,expectedThread:thread}); }
    catch(error) {
      if (!reviewCurrent(run)) return;
      if (!(await current())) return next();
      return setQuestion({title:'Retry resolving this Phrase comment?',detail:error.message,
        actions:[{label:'Retry',primary:true,run:next}],cancelLabel:'Leave open',onCancel:()=>leaveComment(plan,'Phrase could not verify the resolution.')});
    }
    if (!reviewCurrent(run)) return;
    run.held.delete(key);
    run.commentsResolved++;
    event('Verified comment resolution on segment '+row.id+'.');
    return next();
  }
  if (decision?.action==='edit' && decision.target!==row.target && cited && decision.target?.includes(decision.targetQuote)) {
    const edit={id:row.id,before:row,target:decision.target,originalTarget:decision.target,
      reason,evidence:[{kind:'comment',excerpt:decision.commentQuote}],decision:'edit'};
    const apply=async()=>{
      if (!(await current())) return next();
      const baseline=qa || await collectPhraseQA();
      if (!(await current())) return next(baseline);
      edit.qaReview={baseline};
      const issue=proposalIssue(edit);
      if (issue) return leaveComment(plan,issue);
      const result=await applyProposals([edit]);
      if (!reviewCurrent(run)) return;
      if (!result?.verified || result.issue || result.stopped) {
        return leaveComment(plan,result?.issue || 'Phrase could not verify the comment correction.');
      }
      run.commentEdits.add(key);
      run.written++;
      setQuestion(null);
      return next(await collectPhraseQA());
    };
    if (run.commentEdits.has(key)) {
      return ask('The discussion still calls for a change. How should segment '+row.id+' read?');
    }
    if (run.mode==='automatic') return apply();
    return ask('Apply “'+edit.target+'” to address this comment?',[{label:'Apply & recheck',primary:true,run:apply}]);
  }
  const q=decision?.question;
  return ask(q?.prompt || 'What should CB do about this comment on segment '+row.id+'?',
    (q?.choices || []).map(label=>({label,run:()=>clarify(label)})));
}
