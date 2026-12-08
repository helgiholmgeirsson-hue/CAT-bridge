/* Each disposition belongs to one native warning on one unchanged target. */
const confirmationWarning=/^(?:(?:not confirmed|unconfirmed)(?:\s+segments?)?|segments?\s+(?:not confirmed|unconfirmed))$/i;
function substantiveQA(issue) {
  return !issue.ignored && !confirmationWarning.test((issue.type || issue.message || '').trim());
}
const skippedWarnings=new Set();
function warningSnapshot(row,issue) {
  return JSON.stringify([row.nativeId||row.id,row.source,row.target,row.sourceTags,row.targetTags,row.context,row.notes,warningKey(issue)]);
}
function openRowWarnings(qa,row) {
  return qa.issues.filter(issue=>issue.id===row.id && substantiveQA(issue) && !skippedWarnings.has(warningSnapshot(row,issue)));
}

function warningActions(run,edit) {
  const qa=edit.qaReview?.baseline, issue=edit.qaIssue, row=edit.before;
  if (!qa || !issue || !row || (!run || !reviewCurrent(run))) return [];
  const matches=[{issue,row}];
  // Comparable copy with the same issue, context and terminology can share a human decision.
  const comparable=peer=>JSON.stringify([peer.source,peer.target,peer.context,peer.notes,peer.sourceTags,peer.targetTags,
    currentDiscovery()?.records.find(r=>r.id===peer.id)?.matches?.filter(m=>m.type==='TB'||m.type==='NT').map(m=>[m.type,m.source,m.target,m.status])]);
  const proof=comparable(row);
  if (snap.coverage==='view' && snap.jobTotal===snap.segments.length) {
    for (const other of qa.issues) {
      if (other.id===issue.id || !substantiveQA(other) || other.canIgnore!==true || other.type!==issue.type || other.message!==issue.message) continue;
      const peer=snap.segments.find(r=>r.id===other.id);
      if (peer && !peer.locked && !peer.readOnly && !peer.unresolvedComments && (!run.selectedScope || run.selectedScope.has(peer.id)) &&
          !skippedWarnings.has(warningSnapshot(peer,other)) && comparable(peer)===proof &&
          qa.issues.filter(x=>warningKey(x)===warningKey(other)).length===1) matches.push({row:peer,issue:other});
    }
  }
  const enabled=canWritePhrase() && !row.locked && !row.readOnly && issue.canIgnore===true &&
    qa.issues.filter(x=>warningKey(x)===warningKey(issue)).length===1;
  const actions=[{label:'Ignore',disabled:!enabled,reason:'Phrase does not expose an available Ignore control for this finding.',
    run:()=>disposeWarnings(run,edit,matches.slice(0,1),false)}];
  if (enabled && matches.length>1) actions.push({label:'Ignore all identical ('+matches.length+')',
    run:()=>disposeWarnings(run,edit,matches,false)});
  return actions;
}

async function disposeWarnings(run,edit,entries,skip) {
  if (!reviewCurrent(run)) return;
  let latest=edit.qaReview.baseline, problem='';
  const ignored=[];
  try {
    for (const {row,issue} of entries) {
      const current=await rpc('row',{id:row.id,position:row.position});
      if (!reviewCurrent(run) || !C.same(row,current) || warningSnapshot(row,issue)!==warningSnapshot(current,issue))
        throw Error('The segment changed. Review the current warning.');
      if (skip) skippedWarnings.add(warningSnapshot(current,issue));
      else {
        const state=await rpc('qa');
        const found=state.issues.filter(item=>warningKey(item)===warningKey(issue) && !item.ignored);
        if (!reviewCurrent(run) || !state.ready || found.length!==1 || !found[0].canIgnore) throw Error('The warning changed or cannot be ignored in Phrase.');
        const observed=await rpc('qaIgnoreVerified',{...found[0],reason:'The translator chose Ignore for this warning.'});
        if (!reviewCurrent(run) || !observed.ready || observed.issues.some(w=>warningKey(w)===warningKey(issue) && !w.ignored)) throw Error('Phrase did not verify Ignore.');
        ignored.push(issue);
      }
      proposals=proposals.filter(p=>!p.qaIssue || warningKey(p.qaIssue)!==warningKey(issue));
      run.held.delete(row.id);run.heldEdits.delete(row.id);run.questions.delete(row.id);
      run.asked.delete(row.id);run.qaHolds.delete(row.id);
    }
  } catch (error) {problem=error.message;}
  if (!reviewCurrent(run)) return;
  setQuestion(null);
  if (!skip) latest=await collectPhraseQA();
  if (!reviewCurrent(run)) return;
  for (const issue of ignored) {
    if (latest.issues.some(w=>warningKey(w)===warningKey(issue) && !w.ignored)) {
      problem='The warning on segment '+issue.id+' is still open after running Phrase QA again.';
    } else run.exceptions++;
  }
  run.pending=run.pending.filter(row=>openRowWarnings(latest,row).length);
  edit.qaReview.baseline=latest;
  if (problem) {
    run.held.set('editor',problem);
    event(run.held.get('editor'));
  }
  showProposals();
  if (!proposals.length) {
    if (run.pending.length) { run.baseline=edit.qaReview;return requestReviewBatch(run,run.instruction); }
    return finishHandoff(run,latest);
  }
  renderRunSummary();
}

function skipFinding(run,edit) {
  return disposeWarnings(run,edit,[{issue:edit.qaIssue,row:edit.before}],true);
}
