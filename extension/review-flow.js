/* The side panel owns one review of one editor view. Only Phrase readbacks can
   advance a write, a confirmation, or a QA handoff. */
function newReview(mode) {
  return {mode, tab, revision, view:snap.viewSignature, stage:'review', status:'Reviewing segments',
    detail:'', pending:[], candidates:[], ready:new Map(), held:new Map(), heldEdits:new Map(), questions:new Map(), reviewed:0, written:0,
    qaFixes:0, exceptions:0, baseline:null, total:0, qaSeen:new Map(), qaDrafts:new Map(),
    asked:new Set(), qaHolds:new Set(), commentAnswers:new Map(), commentSkips:new Map(), commentEdits:new Set(), commentsResolved:0,
    selectedScope:selected.size?new Set(selected):null};
}

function reviewCurrent(run) {
  return reviewRun===run && run.tab===tab && run.revision===revision && run.view===snap?.viewSignature;
}

function renderRunSummary() {
  const box=$('runSummary');
  if (!box) return;
  const run=reviewRun;
  const draftOnly=run?.stage==='awaitingSave' && [...run.held.values()].every(reason=>reason.startsWith('Waiting for the draft'));
  box.hidden=!run || !workspaceOpen || draftOnly || (proposals.length && !run.held.size && ['review','qa'].includes(run.stage)) || Boolean(question);
  if (box.hidden) return;
  checkHandoff(run,snap);
  const wasOpen=box.querySelector('details')?.open;
  box.replaceChildren(node('h2',run.status));
  box.classList.toggle('needs-review',run.status==='Needs review');
  if (run.detail) box.append(node('p',run.detail,'sub'));
  if (run.resume && !question) box.append(button('Confirm and run QA',async()=>{
    const resume=run.resume;
    run.resume=null;
    return resume();
  },'primary'));
  if (run.stage==='handoff') {
    if (run.finalTargets) box.append(button('Finish review',()=>finishReview(run),'primary'));
    const history=$('changeHistory');
    if (history) box.append(button('View changes',openChanges));
  }
  if (!run.held.size) return;
  const details=node('details');
  details.open=Boolean(wasOpen);
  details.append(node('summary','Items to review ('+run.held.size+')'));
  const list=node('ul');
  for (const [id,reason] of run.held) {
    const item=node('li');
    if (/^\d+$/.test(id)) item.append(button('Segment '+id,()=>rpc('reveal',{id})));
    item.append(document.createTextNode(' '+reason));
    if (run.heldEdits.has(id)) item.append(button('Review suggestion',async()=>{
      const edit=run.heldEdits.get(id);
      const current=await rpc('reveal',{id,position:edit.before.position});
      if (!reviewCurrent(run) || !C.same(current,edit.before)) throw Error('This segment has changed. Review it again in Phrase.');
      proposals=[edit,...proposals.filter(other=>other.id!==id)];
      proposalIndex=0;
      viewAllProposals=false;
      setQuestion(null);
      showProposals();
      toggle('chat');
    }));
    if (run.questions.has(id) && ['handoff','awaitingQA'].includes(run.stage)) {
      item.append(button('Resolve',()=>resolveReviewItem(run,id)));
    }
    list.append(item);
  }
  details.append(list);
  box.append(details);
}

async function resolveReviewItem(run,id) {
  if (!reviewCurrent(run)) return;
  const saved=snap.segments.find(r=>r.id===id);
  if (!saved) throw Error('This segment is outside the current Phrase view.');
  const row=await rpc(saved.nativeId?'row':'reveal',{id,position:saved.position});
  if (!reviewCurrent(run)) return;
  const q=run.questions.get(id);
  const title=q?.prompt||'What should CAT Bridge use for segment '+id+'?';
  const reply=async answer=>{
    const current=await rpc('reveal',{id,position:row.position});
    if (!reviewCurrent(run) || !C.same(row,current)) throw Error('This segment changed. Open it again before answering.');
    run.questions.delete(id);run.held.delete(id);run.asked.delete(id);
    run.heldEdits.delete(id);
    const qa=run.baseline?.baseline.issues.some(entry=>entry.id===id && substantiveQA(entry))?run.baseline:null;
    run.instructionScope=new Set([id]);
    return startJobReview('Review this segment using the translator’s decision. Question: '+title+' Answer: '+answer,[row],qa,run);
  };
  const actions=(q?.choices||[]).map(label=>({label,run:()=>reply(label)}));
  if (sourcePanel.canDraft()) actions.push({label:'Draft a query',run:()=>{
    setQuestion(null);toggle('jobSources');sourcePanel.draftQuery('Could you clarify the following for segment '+id+'? '+title);
  }});
  const issue=run.lastQA && openRowWarnings(run.lastQA,row)[0];
  if (issue) {
    const edit={id,before:row,qaIssue:issue,qaReview:{baseline:run.lastQA}};
    setQuestion({qaEdit:edit,title:issue.message+' · segment '+id,detail:run.held.get(id)||'',reply,
      actions:[...warningActions(run,edit),...actions],cancelLabel:'Skip',onCancel:()=>skipFinding(run,edit)});
  } else {
    setQuestion({title,segment:{id,before:row},detail:'Segment '+id+' · '+(run.held.get(id)||'')+' Reply in the conversation.',reply,actions,
      cancelLabel:'Leave open',onCancel:()=>askOutstanding(run)});
  }
}

async function askOutstanding(run) {
  if (!reviewCurrent(run) || question || proposals.length) return;
  for (const [id,edit] of run.heldEdits) {
    if (run.asked.has(id) || !run.held.has(id)) continue;
    run.asked.add(id);
    proposals=[edit];proposalIndex=0;viewAllProposals=false;showProposals();toggle('chat');
    return;
  }
  for (const [id,q] of run.questions) {
    if (!q?.prompt || run.asked.has(id) || !run.held.has(id)) continue;
    run.asked.add(id);
    return resolveReviewItem(run,id);
  }
}

function showStage(run,status,detail='') {
  if (!reviewCurrent(run)) return;
  run.status=status;
  run.detail=detail;
  renderRunSummary();
}

function decisionKey(row,instruction) {
  const record=currentDiscovery()?.records.find(r=>r.id===row.id);
  return JSON.stringify([instruction,snap.workflow,snap.sourceLang,snap.targetLang,row,record,repetitionEvidence(row),
    sourcePanel.referenceText(),sourcePanel.referenceStatus(),sourcePanel.evidence([row])]);
}

async function startJobReview(message,rows,qa=null,existing=null,wholeView=false) {
  const mode=snap.readOnly===false || rows.some(draftable) ? $('editReviewMode').value : 'each';
  const run=existing || newReview(mode);
  if (wholeView) run.selectedScope=null;
  reviewRun=run;
  run.finalTargets=null;
  if (!reviewCurrent(run)) return;
  setQuestion(null);
  clearProposals();
  showProposals();
  if (!existing && !qa && !snap.unsaved && snap.readOnly===false && snap.nativePhrase && snap.segments.some(r=>r.nativeId)) {
    const begin=()=>{
      const ids=new Set(rows.map(r=>r.id));
      const available=snap.segments.filter(r=>ids.has(r.id) && C.phraseReviewable(r,includeConfirmedRows() || selected.has(r.id)) && !run.openCommentRows?.has(r.id));
      return startJobReview(message,available,null,run);
    };
    if (await reviewOpenComments(run,null,snap,begin)) return;
    if (run.openCommentRows?.size) rows=rows.filter(r=>!run.openCommentRows.has(r.id));
    if (run.held.has('comments') && run.mode!=='each') {
      return setQuestion({title:'Retry reading Phrase comments?',detail:run.held.get('comments'),
        actions:[{label:'Retry',primary:true,run:()=>startJobReview(message,rows)}]});
    }
  }
  run.stage=qa?'qa':'review';
  run.baseline=qa;
  if (snap.unsaved>0 && !qa) {
    // All linguistic reads can continue. Defer only identifiable unsaved rows.
    run.waitingForSave=true;
    run.mode='each';
    if (Array.isArray(snap.pendingIds)) {
      const dirty=new Set(snap.pendingIds);
      for (const row of rows.filter(r=>dirty.has(r.id))) run.held.set(row.id,'Waiting for the draft in Phrase to be saved.');
      rows=rows.filter(r=>!dirty.has(r.id));
    }
  }
  run.pending=qa ? [...rows] : [...rows].sort((a,b)=>Number(a.confirmed)-Number(b.confirmed));
  run.scopeIds=new Set(rows.map(row=>row.id));
  run.instruction=message;
  run.candidates=[];
  if (!qa) run.total=rows.length+[...run.held.values()].filter(reason=>reason.startsWith('Waiting for the draft')).length;
  if (!qa && run.mode==='each' && refreshedDecisions) {
    run.pending=rows.filter(row=>{
      const entry=refreshedDecisions.get(row.id);
      if (!entry || entry.key!==decisionKey(row,message)) return true;
      if (entry.edit) run.candidates.push({...entry.edit,before:row});
      else run.ready.set(row.id,row);
      run.reviewed++;
      decisionCache.set(row.id,entry);
      return false;
    });
  }
  refreshedDecisions=null;
  viewAllProposals=false;
  if (!rows.length) return qa?finishHandoff(run,qa.baseline):afterReview(run);
  if (!run.pending.length) {
    if (!run.candidates.length) return afterReview(run);
    proposals=run.candidates;
    run.candidates=[];
    showStage(run,'Review each target');
    showProposals();
    return;
  }
  return requestReviewBatch(run,message);
}

async function requestReviewBatch(run,message) {
  if (!reviewCurrent(run)) return;
  const boundary=run.baseline ? -1 : run.pending.findIndex(row=>row.confirmed!==run.pending[0].confirmed);
  const rows=run.pending.splice(0,boundary<0?20:Math.min(boundary,20));
  showStage(run,run.stage==='qa'?'Reviewing QA fixes':'Reviewing segments',
    run.stage==='qa'?'Reading the findings in Phrase.':run.reviewed+' of '+run.total+' reviewed');
  const findings=run.baseline ? rows.flatMap(row=>openRowWarnings(run.baseline.baseline,row).slice(0,1)) : [];
  const proofreading=!run.baseline && rows.some(row=>row.confirmed);
  const reviewInstructions=message+' Check for mistyped or accidentally split words. Follow the project’s number and symbol conventions. Keep existing typography when evidence only supports a stylistic preference.'+
    (proofreading?' Proofread confirmed targets in scope using the same linguistic checks as post-editing. Respect instructions to keep previously approved copy unchanged. Give a suggestion only for a substantiated issue.':'');
  const plan=makeRequest(reviewInstructions,rows,'api',findings);
  if (proofreading) {
    // This model request is a read-only proofreading pass. Only the extension's
    // separately verified editorial action can apply an accepted suggestion.
    plan.data.jobContext.editorWritable=plan.data.jobContext.writable;
    plan.data.jobContext.writable=false;
    plan.data.jobContext.reviewScope='proofreading';
  }
  plan.findings=findings;
  plan.reviewRun=run;
  plan.qaReview=run.baseline;
  plan.data.reviewSegments=true;
  plan.data.interactive=true;
  plan.data.automatic=run.mode!=='each';
  return authorizeAI(plan);
}

function preferenceOnlyPercentChange(row,proposal) {
  if (!proposal || typeof proposal.target!=='string' || row.target===proposal.target) return false;
  const compact=s=>s.replace(/(\d)[\u0020\u00a0\u202f]*(?=%)/gu,'$1');
  if (compact(row.target)!==compact(proposal.target)) return false;
  const forms=s=>s.match(/\d([\u0020\u00a0\u202f]*)%/gu)?.map(v=>v.slice(1)) || [];
  const wanted=forms(proposal.target);
  return !(proposal.evidence||[]).some(e=>{
    if (!(e.kind==='reference' || e.kind==='cat' && ['TB','note'].includes(e.resource))) return false;
    const excerpt=String(e.excerpt || '');
    if (forms(excerpt).some(form=>wanted.includes(form))) return true;
    const noSpace=/(?:no|without|uden|ingen) (?:a )?(?:space|mellemrum)/i.test(excerpt);
    const space=/(?:insert|use|add|with|med|brug) (?:a |et )?(?:non.breaking )?(?:space|mellemrum)/i.test(excerpt);
    return /%|percent|procent/i.test(excerpt) && (wanted.every(v=>v==='%') ? noSpace : space && !noSpace);
  });
}

function readReviewedBatch(plan,response) {
  const run=plan.reviewRun;
  const decisions=new Map((response.reviews||[]).map(item=>[item.id,item]));
  const edits=new Map((response.proposals||[]).map(item=>[item.id,item]));
  for (const row of plan.rows) {
    const decision=decisions.get(row.id);
    const proposal=edits.get(row.id);
    if (!plan.qaReview) run.reviewed++;
    if (plan.qaReview && decision?.decision==='exception' && decision.evidence?.length) {
      const match=plan.findings.filter(issue=>issue.id===row.id && issue.message===decision.warning);
      if (match.length===1) {
        run.candidates.push({id:row.id,before:row,target:row.target,decision:'exception',qaIssue:match[0],
          qaReview:plan.qaReview,reason:decision.reason,evidence:decision.evidence,supported:decision.automatic===true});
        continue;
      }
    }
    const noChange = decision?.decision === 'keep' && !proposal ||
      decision?.decision === 'edit' && (proposal?.target === row.target || preferenceOnlyPercentChange(row,proposal));
    if (noChange && row.target.trim() && !plan.qaReview) {
      run.ready.set(row.id,row);
      if (run.mode==='each') decisionCache.set(row.id,{key:decisionKey(row,run.instruction)});
      continue;
    }
    if (decision?.decision!=='edit' || !proposal || typeof proposal.reason!=='string') {
      if (plan.qaReview) run.qaHolds.add(row.id);
      run.held.set(row.id,decision?.reason||response.question?.prompt||'The AI did not return a verified decision for this segment.');
      run.questions.set(row.id,decision?.question || response.question || (plan.qaReview ? {
        prompt:'What should we do about “'+(plan.findings.find(w=>w.id===row.id)?.message || 'this warning')+'” on segment '+row.id+'?',choices:[]
      } : null));
      continue;
    }
    const edit={id:row.id,before:row,target:proposal.target,originalTarget:proposal.target,
      reason:proposal.reason,evidence:proposal.evidence||[],supported:proposal.automatic===true,decision:'edit',proofread:!plan.qaReview && row.confirmed===true};
    if (plan.qaReview) {
      edit.qaReview=plan.qaReview;
      edit.qaIssue=plan.findings.find(issue=>issue.id===row.id);
      if (!edit.qaIssue) {run.held.set(row.id,'Check the current warning in Phrase.');continue;}
    }
    const issue=proposalIssue(edit,true);
    if (issue) {run.held.set(row.id,issue);continue;}
    run.candidates.push(edit);
    if (!plan.qaReview && run.mode==='each') decisionCache.set(row.id,{key:decisionKey(row,run.instruction),edit});
  }
}

async function receiveReviewBatch(plan,response) {
  const run=plan.reviewRun;
  if (!reviewCurrent(run)) return;
  if (response.question) {
    const q=response.question;
    history.push({user:plan.data.message,assistant:q.prompt});
    const reply=choice=>{
      history.push({user:String(choice),assistant:'Decision for this job: '+q.prompt});
      return executeRequest({...plan,data:{...plan.data,message:choice,history:history.slice(-6)}});
    };
    const issue=plan.findings?.[0];
    if (plan.qaReview && issue) {
      const row=plan.rows.find(r=>r.id===issue.id);
      const edit={id:row.id,before:row,qaIssue:issue,qaReview:plan.qaReview};
      const dispose=async action=>{
        run.pending.unshift(...plan.rows.filter(r=>r.id!==row.id));
        return action();
      };
      setQuestion({qaEdit:edit,title:q.prompt,detail:'Segment '+row.id+' · '+issue.message+(response.answer?' · '+response.answer:''),reply,
        actions:[...q.choices.map(label=>({label,run:()=>reply(label)})),...warningActions(run,edit).map(action=>({...action,run:()=>dispose(action.run)}))],
        cancelLabel:'Skip',onCancel:()=>dispose(()=>skipFinding(run,edit))});
      return event('Waiting for your decision on segment '+row.id+'.');
    }
    const single=plan.rows.length===1 ? plan.rows[0] : null;
    setQuestion({title:q.prompt,segment:single ? {id:single.id,before:single} : null,detail:response.answer||'',reply,
      actions:q.choices.map(label=>({label,run:()=>reply(label)})),cancelLabel:'Leave open',
      onCancel:()=>receiveReviewBatch(plan,{answer:q.prompt,reviews:plan.rows.map(row=>({id:row.id,decision:'open',reason:q.prompt}))})});
    return event('Waiting for your answer.');
  }
  readReviewedBatch(plan,response);
  const guided=run.mode==='each' || (run.stage==='qa' && run.mode==='batch');
  const pendingIds=new Set(run.pending.map(row=>row.id));
  const pendingRepetition=run.candidates.some(edit=>C.repetitionPeers(edit.before,snap.segments).some(peer=>pendingIds.has(peer.id)));
  if (run.pending.length && (!guided || !run.candidates.length || pendingRepetition)) return requestReviewBatch(run,run.instruction);
  if (guided) {
    proposals=run.candidates;
    proposalIndex=0;
    run.candidates=[];
    if (proposals.length) {
      showStage(run,run.stage==='qa'?'Review QA fixes':'Review each target',
        run.stage==='qa'?'Apply a fix to check it in Phrase.':'Accept an edit, keep the target or leave the segment open.');
      showProposals();
      event(proposals.length+' target'+(proposals.length===1?'':'s')+' ready to review.');
      return;
    }
    if (run.stage==='qa' && run.refreshingSuggestions) {
      run.stage='awaitingQA';
      showStage(run,'QA suggestions refreshed','The remaining findings are available in Phrase.');
      return askOutstanding(run);
    }
    return run.stage==='qa'?finishHandoff(run,run.baseline.baseline):afterReview(run);
  }
  const eligible=[];
  for (const edit of run.candidates) {
    if (edit.supported && edit.evidence.length) {
      if (edit.decision==='exception') await applyException(run,edit);
      else eligible.push(edit);
      if (!reviewCurrent(run)) return;
    }
    else {
      run.held.set(edit.id,edit.reason+' Review the suggestion before confirming.');
      run.heldEdits.set(edit.id,edit);
    }
  }
  run.candidates=[];
  if (eligible.length) {
    proposals=eligible;
    const qa=Boolean(run.baseline);
    const result=await applyProposals(eligible,!qa);
    if (!reviewCurrent(run) || !result) return;
    for (const edit of eligible) {
      const row=snap.segments.find(item=>item.id===edit.id);
      if (result.ids?.includes(edit.id) && row?.target===edit.target) {
        if (qa) {run.qaFixes++;if(row.confirmed)run.held.delete(row.id);}
        else {run.written++;run.ready.set(row.id,row);}
      } else run.held.set(edit.id,'The editor could not verify this change.');
    }
    if (result.issue || result.stopped) {
      if (result.issue) run.held.set('editor',result.issue);
      showStage(run,'Needs review',result.issue||'Editing was stopped.');
      return;
    }
  }
  if (run.stage==='qa') return finishHandoff(run,await collectPhraseQA());
  return afterReview(run);
}

async function confirmReviewed(run,rows) {
  if (!reviewCurrent(run)) return false;
  const pending=[];
  for (const expected of rows) {
    const candidate=snap.segments.find(row=>row.id===expected.id);
    if (C.same(candidate,{...expected,confirmed:true})) continue;
    if (C.same(candidate,expected) && C.phraseConfirmable(candidate,snap.jobStatus)) pending.push(expected);
    else run.held.set(expected.id,'The target changed after review.');
  }
  const entries=pending.map(before=>({id:before.id,before,target:before.target}));
  const approved=new Map(pending.map(row=>[row.id,row.target]));
  if (await askRepetitionConflict(run,entries,approved,async ids=>{
    if (await confirmReviewed(run,rows.filter(row=>!ids.has(row.id)))) return runPhraseQA(undefined,run);
  })) return false;
  const result=await confirmPhraseSegments(pending,run.tab,run.revision,false);
  if (!reviewCurrent(run)) return false;
  if (!result || result.problem || result.verified!==pending.length) {
    showStage(run,'Needs review',result?.problem||'Phrase could not verify every confirmation.');
    return false;
  }
  return true;
}

async function afterReview(run) {
  if (!reviewCurrent(run)) return;
  if (run.waitingForSave) {
    run.stage='awaitingSave';
    renderDraftNotice();
    showStage(run,'Items to review');
    event('Review resumes when Phrase saves the draft.','waiting');
    return;
  }
  if (run.mode==='each') {
    const unchanged=[...run.ready.values()].filter(row=>C.phraseConfirmable(row,snap.jobStatus) && snap.segments.some(s=>s.id===row.id && C.same(s,row)));
    if (unchanged.length) {
      run.stage='awaitingQA';
      const confirm=async()=>{ if (await confirmReviewed(run,unchanged)) return runPhraseQA(undefined,run); };
      setQuestion({title:unchanged.length+' '+(unchanged.length===1?'target needs':'targets need')+' no edits. Confirm and run QA?',
        detail:(run.held.size?run.held.size+' item(s) still need attention. ':'')+'Phrase will save confirmed translations to writable project memories.',
        actions:[{label:'Confirm and run QA',primary:true,run:confirm},{label:'Run QA only',run:()=>runPhraseQA(undefined,run)}],
        cancelLabel:'Later',onCancel:()=>{run.resume=confirm;renderRunSummary();}});
      return;
    }
    const open=run.held.size || snap.segments.some(row=>row.confirmed!==true);
    if (!run.written && !run.held.size) {
      run.stage='awaitingQA';
      showStage(run,run.total?'No changes needed':'No targets to review',run.total ? 'The reviewed targets can stay as they are.' : 'No unconfirmed, unlocked targets in this view.');
      return;
    }
    showStage(run,open?'Needs review':'Segment review finished',
      open?'Some targets are still open. You can inspect them or run Phrase QA.':'The reviewed targets have been checked in Phrase.');
    run.stage='awaitingQA';
    if (open) { await askOutstanding(run); return; }
    setQuestion({title:'Run Phrase QA?',detail:'Phrase will open its QA pane and check the job.',
      actions:[{label:'Run Phrase QA',primary:true,run:()=>runPhraseQA(undefined,run)}],cancelLabel:'Later'});
    return;
  }
  let rows=[...run.ready.values()];
  if (run.mode==='batch') {
    rows=rows.filter(row=>row.confirmed===false && !run.held.has(row.id));
    run.stage='approval';
    const detail=run.written+' draft edits saved. '+rows.length+' reviewed targets are ready to confirm.'+(run.held.size?' Still to review: '+[...run.held.keys()].map(id=>/^\\d+$/.test(id)?'#'+id:id).join(', ')+'.':'');
    showStage(run,'Drafts ready for review',detail);
    if (rows.length) {
      const confirm=async()=>{
        if (await confirmReviewed(run,rows)) return runPhraseQA(undefined,run);
      };
      setQuestion({title:'Confirm '+rows.length+' reviewed '+(rows.length===1?'target':'targets')+'?',
        detail, actions:[{label:'Confirm and run QA',primary:true,run:confirm},
          {label:'Inspect changes',run:()=>{setQuestion(null);showProposals();run.resume=confirm;renderRunSummary();openChanges();}}],
        onCancel:()=>{run.resume=confirm;renderRunSummary();},cancelLabel:'Later'});
      return;
    }
  } else if (!(await confirmReviewed(run,rows))) return;
  return runPhraseQA(undefined,run);
}

async function applyException(run,edit) {
  try {
    if (!canWritePhrase() || !reviewCurrent(run)) throw Error('The job or session changed.');
    const before=await collectPhraseQA();
    const matches=before.issues.filter(issue=>!issue.ignored && warningKey(issue)===warningKey(edit.qaIssue));
    if (before.view!==run.view || matches.length!==1) throw Error('The warning changed. Review it in Phrase.');
    const row=await rpc('reveal',{id:edit.id,position:edit.before.position});
    if (!C.same(row,edit.before) || !reviewCurrent(run)) throw Error('The target changed after review.');
    await rpc('qaIgnoreVerified',{...matches[0],reason:edit.reason});
    if (!reviewCurrent(run)) return false;
    const after=await collectPhraseQA();
    const counts=new Map();
    for (const warning of before.issues.filter(substantiveQA)) counts.set(warningKey(warning),(counts.get(warningKey(warning))||0)+1);
    for (const warning of after.issues.filter(substantiveQA)) {
      const key=warningKey(warning);
      if (key===warningKey(edit.qaIssue) || !counts.get(key)) throw Error('The warning is still open or a new warning appeared. Inspect Phrase QA.');
      counts.set(key,counts.get(key)-1);
    }
    const observed=await rpc('reveal',{id:edit.id,position:row.position});
    if (!reviewCurrent(run) || !C.same(row,observed)) throw Error('The target changed during QA.');
    if (!row.confirmed && !after.issues.some(issue=>issue.id===row.id && substantiveQA(issue))) {
      const result=await confirmPhraseSegments([row],run.tab,run.revision,false);
      if (result?.verified!==1) throw Error(result?.problem||'Phrase could not verify the confirmation.');
    }
    run.held.delete(edit.id);
    run.heldEdits.delete(edit.id);run.questions.delete(edit.id);
    run.exceptions++;
    return true;
  } catch(error) {
    if (reviewCurrent(run)) run.held.set(edit.id,error.message);
    return false;
  }
}

async function acceptReviewException(edit) {
  const run=reviewRun;
  if (!run || !reviewCurrent(run)) return;
  await applyException(run,edit);
  proposals=proposals.filter(item=>item!==edit);
  return finishManualReview(run);
}

async function applyReviewEdits(edits) {
  const run=reviewRun;
  const groups=[];
  if (run && reviewCurrent(run) && !edits.some(edit=>edit.qaReview)) {
    if (await askRepetitionConflict(run,edits,repetitionApprovals(edits),async ids=>{
      const remaining=edits.filter(edit=>!ids.has(edit.id));
      return remaining.length?applyReviewEdits(remaining):finishManualReview(run);
    })) return;
    for (const edit of edits) {
      const peers=reviewedRepetitions(edit);
      if (peers.length && !groups.some(g=>g.rows.some(row=>row.id===edit.id)))
        groups.push({rows:[edit.before,...peers],target:edit.target,reason:edit.reason});
    }
  }
  const result=await applyProposals(edits);
  if (!run || !reviewCurrent(run) || !result) return result;
  if (result.issue || result.stopped) {
    if (result.issue) run.held.set('editor',result.issue);
    showStage(run,'Needs review',result.issue||'Editing was stopped.');
    return result;
  }
  for (const group of groups) await finishRepetitionGroup(run,group.rows,group.target,group.reason);
  for(const id of result.ids) {run.held.delete(id);run.heldEdits.delete(id);}
  if(run.stage==='qa')run.qaFixes+=result.verified;
  else run.written+=result.verified;
  return finishManualReview(run);
}

async function applyReviewDraft(edit) {
  const run=reviewRun;
  const result=await applyProposals([edit],true);
  if (!run || !reviewCurrent(run) || !result?.verified) return;
  run.ready.delete(edit.id);
  run.held.set(edit.id,'Saved as a draft for the translator.');
  run.written+=result.verified;
  return finishManualReview(run);
}

async function keepReviewTarget(edit) {
  const run=reviewRun;
  const result=await confirmPhraseSegments([edit.before],tab,revision);
  if (!result || result.problem || result.verified!==1 || !run || !reviewCurrent(run)) return;
  run.held.delete(edit.id);
  run.heldEdits.delete(edit.id);
  return finishManualReview(run);
}

function leaveReviewOpen(edit) {
  proposals=proposals.filter(item=>item!==edit);
  selectedProposals.delete(edit.id);
  const run=reviewRun;
  if (run && reviewCurrent(run)) {
    (run.deferred ||= new Set()).add(edit.id);
    run.held.set(edit.id,'Left open for the translator.');
    run.ready.delete(edit.id);
    return finishManualReview(run);
  }
  showProposals();
}

async function finishManualReview(run) {
  showProposals();
  renderRunSummary();
  if (proposals.length) return;
  if (run.pending.length) return requestReviewBatch(run,run.instruction);
  if (run.stage==='qa' || run.stage==='handoff') return finishHandoff(run,await collectPhraseQA());
  if (run.stage==='review') return afterReview(run);
}

async function finishHandoff(run,qa) {
  if (!reviewCurrent(run)) return;
  const final=await rpc('scan');
  if (!reviewCurrent(run)) return;
  if (final.viewSignature!==run.view || qa.view!==run.view) throw Error('The Phrase view changed. Run QA again.');
  snap=final;
  run.lastQA=qa;
  const complete=final.coverage==='view' && final.jobTotal===final.segments.length && final.expected===final.jobTotal;
  const open=final.segments.filter(row=>row.confirmed!==true);
  const warnings=qa.issues.filter(issue=>!issue.ignored);
  // Continue with new or changed findings. The same warning on unchanged text gets
  // one assessment per run; changing targets cannot cause an endless rewrite loop.
  for (const id of run.qaHolds) {
    if (!final.segments.some(row=>row.id===id && openRowWarnings(qa,row).length)) {
      run.qaHolds.delete(id);run.held.delete(id);run.questions.delete(id);run.heldEdits.delete(id);
    }
  }
  const rows=[];
  for (const row of final.segments) {
    const findings=openRowWarnings(qa,row);
    if (!findings.length || run.leftCommentRows?.has(row.id) || !draftable({...row,confirmed:false}) ||
        (run.selectedScope && !run.selectedScope.has(row.id)) || run.deferred?.has(row.id)) continue;
    const key=JSON.stringify([row.target,findings.map(warningKey).sort()]);
    const seen=run.qaSeen.get(row.id)||new Set();
    if (seen.has(key) || seen.size>=3) {
      if (!run.questions.has(row.id) && !run.heldEdits.has(row.id)) {
        run.qaHolds.add(row.id);run.held.set(row.id,run.held.get(row.id)||findings[0].message);
        run.questions.set(row.id,{prompt:'How should we handle “'+findings[0].message+'” on segment '+row.id+'?',choices:[]});
      }
      continue;
    }
    run.held.delete(row.id);run.questions.delete(row.id);run.asked.delete(row.id);
    seen.add(key);run.qaSeen.set(row.id,seen);rows.push(row);
  }
  if (rows.length) {
    pendingQAIssue=warnings.find(w=>w.id===rows[0].id && substantiveQA(w));
    return startJobReview('Resolve the current native Phrase QA findings. Correct supported errors, justify exact project exceptions, or ask one concrete question when a human decision is needed.',rows,{baseline:qa},run);
  }
  pendingQAIssue=warnings.find(substantiveQA)||null;
  const cleared=[];
  for (const [id,expected] of run.qaDrafts) {
    const current=final.segments.find(row=>row.id===id);
    if (!C.same(current,expected)) {run.qaDrafts.delete(id);continue;}
    if (!warnings.some(w=>w.id===id && substantiveQA(w)) && !run.held.has(id)) cleared.push(current);
  }
  if (cleared.length && !warnings.some(substantiveQA)) {
    for (const row of cleared) run.qaDrafts.delete(row.id);
    if (await confirmReviewed(run,cleared)) return finishHandoff(run,await collectPhraseQA());
    return;
  }
  if (await reviewOpenComments(run,qa,final,latest=>finishHandoff(run,latest))) return;
  run.stage='handoff';
  run.resume=null;
  const ready=complete && !open.length && !warnings.length && !run.held.size;
  const skipped=warnings.filter(issue=>{
    const row=final.segments.find(r=>r.id===issue.id);
    return row && skippedWarnings.has(warningSnapshot(row,issue));
  });
  const onlySkipped=complete && skipped.length && warnings.every(w=>skipped.includes(w) ||
    !substantiveQA(w) && skipped.some(s=>s.id===w.id)) && open.every(row=>skipped.some(s=>s.id===row.id)) && !run.held.size;
  run.leftOpen=Boolean(onlySkipped);
  run.finalTargets=(ready||onlySkipped)?new Map(final.segments.map(row=>[row.id,row])):null;
  const details=[];
  if (run.written || run.qaFixes) details.push(run.written+' segment '+(run.written===1?'edit':'edits')+' and '+run.qaFixes+' QA '+(run.qaFixes===1?'fix.':'fixes.'));
  if (run.commentsResolved) details.push(run.commentsResolved+' verified comment resolution'+(run.commentsResolved===1?'.':'s.'));
  if (run.exceptions) details.push(run.exceptions+' verified QA '+(run.exceptions===1?'exception.':'exceptions.'));
  if (!complete) details.push('The current view covers only part of the job.');
  if (open.length) details.push(open.length+' unconfirmed '+(open.length===1?'segment.':'segments.'));
  if (skipped.length) details.push(skipped.length+' QA '+(skipped.length===1?'warning left':'warnings left')+' open by you.');
  else if (warnings.some(substantiveQA)) details.push('Review the remaining warnings in Phrase.');
  if (run.held.size) details.push('Open the items below.');
  if (ready) details.push('Review the changes in Phrase and mark the job Completed when you are ready.');
  showStage(run,ready?'Ready for your review':onlySkipped?'QA checked · warnings left open':'Needs review',details.join(' '));
  render();
  if (run.detail) event(run.detail);
  await askOutstanding(run);
}

function checkHandoff(run,view) {
  if (!run.finalTargets || !view) return false;
  if (view.viewSignature===run.view
    && view.jobTotal===run.finalTargets.size && view.expected===run.finalTargets.size
    && (view.coverage!=='view' || view.segments.length===run.finalTargets.size)
    && view.segments.every(row=>C.same(row,run.finalTargets.get(row.id)) &&
      row.unresolvedComments===run.finalTargets.get(row.id)?.unresolvedComments)) return false;
  run.finalTargets=null;
  run.status='Needs review';
  run.detail='The editor changed after the last check. Run Phrase QA again.';
  return true;
}

let checkingHandoff=false;
setInterval(async()=>{
  const run=reviewRun;
  if (busy || checkingHandoff || !run?.finalTargets || !reviewCurrent(run)) return;
  checkingHandoff=true;
  try {
    const view=await rpc('snapshot');
    if (!busy && reviewCurrent(run) && checkHandoff(run,view)) renderRunSummary();
  } catch { /* The next visible editor snapshot can refresh the handoff. */ }
  finally { checkingHandoff=false; }
},5000);

let checkingSuggestions=false;
async function checkOpenSuggestions() {
  const owner=tab, run=reviewRun;
  if (checkingSuggestions || busy || !run || (!run.waitingForSave && !proposals.some(p=>p.before?.nativeId)) || !reviewCurrent(run)) return;
  checkingSuggestions=true;
  try {
    const view=await rpc('snapshot');
    if (busy || tab!==owner || !reviewCurrent(run) || view.viewSignature!==run.view) return;
    if (view.unsaved>0) {
      snap.unsaved=view.unsaved; snap.pendingIds=view.pendingIds;snap.activeId=view.activeId;
      if (!run.waitingForSave) {run.waitingForSave=true;showProposals();}
      renderDraftNotice();
      return;
    }
    if (run.waitingForSave && view.unsaved===0) return await guard(()=>refreshSuggestions(false));
    const visible=new Map(view.segments.map(row=>[row.id,row]));
    const obsolete=proposals.filter(edit=>visible.has(edit.id) && !C.same(edit.before,visible.get(edit.id)));
    if (!obsolete.length) return;
    const ids=new Set(obsolete.map(edit=>edit.id));
    proposals=proposals.filter(edit=>!ids.has(edit.id));
    for (const id of ids) {
      run.held.set(id,'Edited in Phrase. Use Refresh review to check the saved target.');
      decisionCache.delete(id);run.ready.delete(id);selectedProposals.delete(id);
    }
    snap.segments=snap.segments.map(row=>visible.get(row.id)||row);
    run.needsRefresh=true;
    showProposals();renderRunSummary();
    event('A target changed in Phrase. Use Refresh review to read the saved text.','waiting');
  } catch { /* Transient tab changes are handled by attachment and the next snapshot. */ }
  finally { checkingSuggestions=false; }
}
setInterval(checkOpenSuggestions,5000);
