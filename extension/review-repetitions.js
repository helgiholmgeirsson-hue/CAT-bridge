/* Confirming one Phrase segment may write other occurrences. Every target in
   this map comes from a scoped review decision or an explicit group choice. */
function repetitionApprovals(edits) {
  const approvals=new Map();
  for (const edit of edits) {
    approvals.set(edit.id,edit.target);
    for (const row of reviewedRepetitions(edit)) approvals.set(row.id,edit.target);
  }
  return approvals;
}

async function finishRepetitionGroup(run,occurrences,target,reason) {
  const updates=[], confirmed=[];
  const approved=new Map(occurrences.map(row=>[row.id,target]));
  for (const before of occurrences) {
    const row=await rpc('row',{id:before.id,position:before.position});
    if (!reviewCurrent(run)) return false;
    const propagated={...C.expectedTarget(before,target),confirmed:row.confirmed};
    if (!C.same(before,row) && !C.same(row,propagated)) throw Error('A repetition changed during review. Refresh Discovery.');
    if (row.confirmed) {
      if (row.target!==target) throw Error('A confirmed repetition has different wording.');
      continue;
    }
    if (row.target!==target) updates.push({id:row.id,before:row,target,originalTarget:target,reason,decision:'edit',repetitionOf:occurrences[0].id});
    confirmed.push(row.id);
  }
  if (updates.length) {
    const result=await applyProposals(updates,true);
    if (!reviewCurrent(run) || result?.issue || result?.verified!==updates.length) throw Error(result?.issue||'Phrase could not verify the repeated targets.');
    run.written+=updates.length;
  }
  if (confirmed.length) {
    const rows=confirmed.map(id=>snap.segments.find(r=>r.id===id));
    const result=await confirmPhraseSegments(rows,run.tab,run.revision,false,approved);
    if (!reviewCurrent(run) || result?.problem || result?.verified!==rows.length) throw Error(result?.problem||'Phrase could not verify the repeated confirmations.');
  }
  for (const before of occurrences) {
    const row=await rpc('row',{id:before.id,position:before.position});
    if (!reviewCurrent(run) || !C.same(row,{...C.expectedTarget(before,target),confirmed:true}))
      throw Error('Phrase did not preserve the agreed wording and confirmation on segment '+before.id+'.');
    run.held.delete(row.id);run.heldEdits.delete(row.id);run.questions.delete(row.id);run.ready.delete(row.id);
  }
  return true;
}

async function askRepetitionConflict(run,entries,approved,resume) {
  for (const {before,target} of entries) {
    if (!before.nativeId || snap.repetitionSettings?.autoPropagateRepetitions===false) continue;
    const scope=new Set([...approved].filter(([,wording])=>wording===target).map(([id])=>id));
    let reason;
    try {propagationPlan(before,scope,target);continue;} catch(error){reason=error.message;}
    const group=[before,...C.repetitionPeers(before,snap.segments)];
    const ids=new Set(group.map(row=>row.id));
    const names=group.map(row=>'#'+row.id).join(', ');
    const decisions=group.map(row=>{
      const choice=entries.find(e=>e.before.id===row.id) || proposals.find(p=>p.id===row.id && p.decision==='edit' && !p.qaReview);
      if (choice && C.same(row,choice.before)) return choice.target;
      return C.same(row,run.ready.get(row.id))?row.target:null;
    });
    const compatible=group.length>1 && snap.coverage==='view' && snap.segments.length===snap.jobTotal &&
      group.every((row,i)=>decisions[i] && draftable(row) && !run.openCommentRows?.has(row.id) &&
        (!run.selectedScope || run.selectedScope.has(row.id)) && row.source===before.source &&
        row.context===before.context && JSON.stringify(row.notes)===JSON.stringify(before.notes));
    const defer=async()=>{
      for (const id of ids) {
        (run.deferred ||= new Set()).add(id);
        run.ready.delete(id);
        if (group.find(row=>row.id===id).confirmed!==true) run.held.set(id,reason);
      }
      proposals=proposals.filter(edit=>!ids.has(edit.id));
      setQuestion(null);
      return resume(ids);
    };
    if (!compatible && run.mode!=='each') {await defer();return true;}
    const choose=async wording=>{
      for (const row of group) {
        if (!reviewCurrent(run) || !C.same(row,await rpc('row',{id:row.id,position:row.position})))
          throw Error('A repetition changed while you were deciding. Refresh Discovery.');
      }
      setQuestion(null);
      if (await finishRepetitionGroup(run,group,wording,'The translator selected this wording for repetitions '+names+'.'))
        return resume(ids);
    };
    const variants=compatible?[...new Set(decisions)]:[];
    const actions=variants.slice(0,3).map(wording=>({label:'Use “'+wording+'”',run:()=>choose(wording)}));
    if (!compatible && entries[0]?.before===before && target!==before.target && draftable(before)) {
      actions.push({label:'Save this target as a draft',run:async()=>{
        const result=await applyProposals([entries.find(e=>e.before.id===before.id)],true);
        if (result?.verified) return defer();
      }});
    }
    setQuestion({title:compatible?'Which wording should Phrase use for repetitions '+names+'?':'Leave these repetitions open?',
      detail:compatible?'Confirming can copy the chosen target across these occurrences.':reason,actions,
      cancelLabel:'Leave open and continue',onCancel:defer});
    return true;
  }
  return false;
}
