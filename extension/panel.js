const $=id=>document.getElementById(id),C=globalThis.CATCore;
const phraseConnection=globalThis.CATPhraseConnection;
const backend='http://127.0.0.1:8765';
const account=globalThis.CATAccount;
const managed=Boolean(account.config);
const aiTermsKey='catbridge.openaiTermsVersion';
const aiTermsVersion='4';
const aiTermsText='CAT Bridge sends relevant job text, references, QA findings and chat to the AI provider configured for it (OpenAI or Anthropic). You must have permission to use AI with the job materials you include. Full Discovery can look up public names and terms on the web. You can revoke this acceptance in Settings.';
const workingModes={each:'One at a time',batch:'Semi-automatic',automatic:'Fully automatic'};
const defaultWorkKey='catbridge.defaultWorkingMode';
let workChosen=false, reviewRun=null;
let tab=null, snap=null, selected=new Set(), proposals=[], report=null, history=[], revision=0, busy=false, abort=null;
let workspaceOpen=!managed, basicOnly=false, autoAttachPending=false;
let draft=null, pageIndex=0;
let question=null, backendConnection=null, verifiedManagedToken=null;
let discovery=null, discoveryRunning=false, previewPending=false;
let pendingQAIssue=null;
let activeTool='chat', referencePrompt=false, qaRunning=false, discoveryTicket=0;
let awaitingThreadChoice=false, referenceSignInJob=null;
let jobList=null, listVisible=false, listGeneration=0, listRetry=0;
const reviewedJobs=new Set(), savedProposalDrafts=new Map();
const jobListKeys=new Map();
const selectedProposals=new Set();
const appliedTargets=new Map();
let proposalIndex=0, viewAllProposals=false;
let lastRevealedSuggestion=null, verifiedSuggestion=null, suggestionNavigation=null, navigationTarget=null;
const updateProposalControls=new WeakMap();
let activityTone='idle', activityMessage='Ready.', locatingSegment=null;
let applying=false, historyExpanded=false;
const pageSize=50;
const previewTasks=new Map([
  ['Translation',{
    label: 'Preview translations',
    instruction: 'Propose translations for unfinished targets in the assigned translation job. Follow the supplied job instructions and terminology. Preserve text that the instructions say to leave in the source language. Flag uncertainty.',
  }],
  ['MTPE',{
    label: 'Preview post-edits',
    instruction: 'Post-edit the provided targets for accuracy, terminology and naturalness under the job instructions. Propose justified corrections and flag uncertainty.',
  }],
  ['Revision',{
    label: 'Preview revision edits',
    instruction: 'Review the provided translations for errors in meaning, terminology, style and consistency. Propose justified corrections and flag uncertainty.',
  }],
]);
const mixedPreview={label:'Preview suggestions',instruction:'Translate eligible empty targets and review filled targets. Preserve correct wording and approved content.'};
let pendingDiscoveryPreview=null;
let preparingTicket=null, refreshedDecisions=null;
const decisionCache=new Map();
function queueDiscoveryPreview() {
  if (!snap?.nativePhrase || basicOnly || referencePrompt || question ||
      !currentDiscovery() || (managed && !workChosen) || !acceptedAiTerms() || !backendConnection || activeTool!=='chat') return;
  if (preparingTicket === discoveryTicket) return;
  pendingDiscoveryPreview={tab,ticket:discoveryTicket};
  if (!busy) Promise.resolve().then(flushDiscoveryPreview);
}
function flushDiscoveryPreview() {
  if (busy || !pendingDiscoveryPreview) return;
  const next=pendingDiscoveryPreview;
  pendingDiscoveryPreview=null;
  if (next.tab!==tab || next.ticket!==discoveryTicket || question || referencePrompt || activeTool!=='chat') return;
  preparingTicket=next.ticket;
  return guard(startPreview);
}
const demoPreview={label: 'Preview demo edits', instruction: 'Process remaining demo segments.'};
const liveDemoPreview={label: 'Preview demo with AI', instruction: 'Post-edit the provided synthetic practice segments and propose justified corrections.'};
const defaultMap=Object.fromEntries(C.fields.map(k=>[k,'']));$('mapping').value=JSON.stringify(defaultMap,null,2);
const text=(el,v)=>el.textContent=String(v??'');
function node(tag,v,cls){const e=document.createElement(tag);if(v!==undefined)text(e,v);if(cls)e.className=cls;return e;}
function button(label,fn,cls){const b=node('button',label,cls);b.onclick=()=>guard(fn);return b;}
function renderActivity() {
  const state=(busy || locatingSegment) && workspaceOpen ? 'working'
    : question || referencePrompt ? 'waiting'
    : activityTone==='idle' && proposals.length ? 'ready' : activityTone;
  $('activity').dataset.state=state;
  const message=locatingSegment && !busy ? 'Finding segment '+locatingSegment.id+' in Phrase…' : activityMessage;
  if ($('event').textContent!==message) text($('event'),message);
}
function event(s,tone='idle') {
  activityMessage=String(s??'');
  activityTone=tone;
  renderActivity();
}
function bubble(role,s) {
  const log=$('messages');
  log.append(node('div',s,'bubble '+role));
  $('chatHistory').hidden=false;
  if (role==='user' || $('composer').contains(document.activeElement)) $('chatHistory').open=true;
  log.scrollTop=log.scrollHeight;
}
function toggle(name) {
  if (name!=='chat') closeInlineSources();
  if (name==='chat' && activeTool!=='chat') clearSuggestionHighlight();
  activeTool=name;
  if (name!=='chat') $('linguistIntro').hidden=true;
  $('moreTools').open=false;
  $('toolTray').hidden=name==='chat';
  $('toolTray').scrollTop=0;
  document.querySelectorAll('.tab').forEach(pane=>pane.hidden=pane.id!==name);
  document.querySelectorAll('.nav').forEach(control=>control.setAttribute('aria-expanded',String(control.dataset.tab===name)));
  $('jobReferences').setAttribute('aria-expanded',String(name==='jobSources'));
  $('closeTool').hidden=name==='jobSources';
  updateWorkSurface();
  if (name==='chat' && !busy) queueMicrotask(revealCurrentSuggestion);
}
function renderDraftNotice() {
  const box=$('draftNotice');
  const pending=Boolean(snap?.nativePhrase && snap.unsaved>0 && currentDiscovery() && !referencePrompt && !discoveryRunning);
  box.hidden=!pending;
  const key=pending?JSON.stringify([snap.jobId,snap.pendingIds,snap.activeId,busy,reviewRun?.reviewed,reviewRun?.total]):'';
  if (box.dataset.view===key) return;
  box.dataset.view=key;
  box.replaceChildren();
  if (!pending) return;
  const progress=reviewRun?.waitingForSave ? reviewRun.reviewed+' of '+reviewRun.total+' reviewed. ' : '';
  box.append(node('p',progress+draftStatus(snap)));
  if (snap.pendingIds?.length===1 && snap.pendingIds[0]===snap.activeId && snap.readOnly===false && canWritePhrase()) {
    const id=snap.pendingIds[0];
    const save=button('Save draft & review',async()=>{
      const live=await rpc('snapshot');
      const before=live.segments.find(r=>r.id===id);
      if (before && live.pendingIds?.includes(id)) await rpc('saveDraft',{before});
      return refreshSuggestions(true);
    });
    save.disabled=busy;
    box.append(save);
  }
}
function updateWorkSurface() {
  const overview=listVisible && activeTool==='chat';
  $('jobPicker').hidden=!overview;
  $('conversation').hidden=activeTool!=='chat' || overview;
  $('chat').classList.toggle('composer-only',$('conversation').hidden);
  $('referencePrompt').hidden=!referencePrompt || Boolean(question) || !$('inlineSources').hidden;
  $('stageTrack').hidden=!snap?.nativePhrase;
  const phase=discoveryRunning || referencePrompt || activeTool==='discovery' ? 0
    : qaRunning || ['qa','awaitingQA','handoff'].includes(reviewRun?.stage) ? 2 : 1;
  Array.from($('stageTrack').children).forEach((el,i)=>{
    if (i===phase) el.setAttribute('aria-current','step'); else el.removeAttribute('aria-current');
  });
  const external=Boolean(snap?.nativePhrase && !(managed && (basicOnly || !backendConnection)));
  $('jobReferences').hidden=!external;
  if (external) {
    const count=sourcePanel.selectionCount();
    text($('continueReview'),count.included ? 'Continue to review' : 'Not now');
    text($('jobReferences'),count.total?'References · '+count.included:'References');
    $('jobReferences').title=sourcePanel.hasIssues()?'Some reference sources need attention.':'References for this job';
  }
  $('jobReferences').disabled=busy;
  $('backToJobs').hidden=!snap?.nativePhrase;
  $('refreshJobs').disabled=busy;
  $('refreshReview').hidden=!snap?.nativePhrase || basicOnly;
  $('refreshReview').disabled=busy || !currentDiscovery();
  $('chooseReviewScope').hidden=!snap?.nativePhrase || basicOnly || !mixedReviewScope(snap.segments);
  $('chooseReviewScope').disabled=busy;
  $('continueReview').disabled=$('promptAdd').disabled=$('promptSkip').disabled=busy;
  document.querySelector('[data-tab="discovery"]').hidden=!snap?.nativePhrase;
  document.querySelector('[data-tab="segments"]').hidden=!snap;
  $('openHistory').hidden=!snap?.nativePhrase;
  renderDraftNotice();
  renderActivity();
}
function jobPreferenceKey(name) {
  const owner=managed ? (canWritePhrase() ? backendConnection.consentId : null) : 'local';
  return owner && tab?.jobId && snap?.nativePhrase
    ? 'catbridge.'+name+':'+owner+':'+encodeURIComponent(tab.jobId) : null;
}
function showReferenceGreeting() {
  const key=jobPreferenceKey('referenceGreeting');
  const scan=currentDiscovery();
  if (!key || !scan || basicOnly || activeTool!=='chat' ||
      question || proposals.length || localStorage.getItem(key)) return;
  const message=!sourcePanel.hasReferences() ? "I'm ready to help with this job using the editor and its available matches."
    : sourcePanel.hasIssues() ? "I've read the available reference material. Some sources still need attention."
    : !scan.complete ? "I've read the reference material. Discovery could only check part of the editor."
    : "I've read the reference material, now I'm all set and ready!";
  $('linguistIntro').hidden=false;
  text($('introText'),message);
  localStorage.setItem(key,'1');
}
function continueToReview() {
  if (awaitingThreadChoice) {
    awaitingThreadChoice=false;
    return finishDiscoveryNavigation(true);
  }
  const skipped=referencePrompt && !sourcePanel.hasReferences();
  closeInlineSources();referencePrompt=false;
  toggle('chat');
  renderTasks();
  if (skipped) event('Continuing with the editor references.');
  showReferenceGreeting();
  if (proposals.length) $('proposals').scrollIntoView({block:'start'});
  else queueDiscoveryPreview();
}
function closeInlineSources() {
  const host=$('inlineSources'), panel=$('jobSources');
  if (panel.parentElement===host) {
    $('toolTray').append(panel);panel.hidden=true;
  }
  host.hidden=true;
}
function openReferences() {
  if(referencePrompt && !basicOnly) {
    toggle('chat');
    const host=$('inlineSources');
    host.append($('jobSources'));
    host.hidden=false;$('jobSources').hidden=false;
    sourcePanel.render();updateWorkSurface();$('chooseReferences').focus();return;
  }
  toggle('jobSources');
  sourcePanel.render();
  $('chooseReferences').focus();
}
document.querySelectorAll('.nav').forEach(control=>{
  control.onclick=()=>toggle(activeTool===control.dataset.tab?'chat':control.dataset.tab);
});
$('closeTool').onclick=()=>toggle('chat');
function openChanges() {
  toggle('changes');
  const log=$('changeHistory');
  if (log) log.open=true;
}
$('openHistory').onclick=openChanges;
$('jobReferences').onclick=()=>activeTool==='jobSources' || !$('inlineSources').hidden ? continueToReview() : openReferences();
$('promptAdd').onclick=()=>{
  if (!basicOnly) return openReferences();
  referenceSignInJob={id:tab.id,jobId:tab.jobId};
  invalidate();
  snap=tab=null;
  workspaceOpen=false;
  render();
  event('Sign in to add project references.');
};
$('promptSkip').onclick=$('continueReview').onclick=continueToReview;
document.addEventListener('keydown',key=>{
  if (key.key!=='Escape') return;
  if ($('moreTools').open) { $('moreTools').open=false; $('moreTools').querySelector('summary').focus(); }
  else if (activeTool==='jobSources' || !$('inlineSources').hidden) { if (!busy) continueToReview(); }
  else if (activeTool!=='chat') toggle('chat');
});
function clearProposals(){
  const log=$('changeHistory');
  if (log) historyExpanded=log.open;
  proposals=[];
  proposalIndex=0;
  clearSuggestionHighlight();
  selectedProposals.clear();
  $('proposals').replaceChildren();
}
function invalidate() {
  closeInlineSources();
  revision++;
  discoveryTicket++;
  pendingDiscoveryPreview=null;
  preparingTicket=null;
  refreshedDecisions=null;
  decisionCache.clear();
  referencePrompt=false;
  awaitingThreadChoice=false;
  savedProposalDrafts.clear();
  separateRepetitions.clear();
  abort?.abort();
  abort=null;
  setQuestion(null);
  selected.clear();
  skippedWarnings.clear();
  history=[];
  appliedTargets.clear();
  viewAllProposals=false;
  const saved=localStorage.getItem(defaultWorkKey);
  workChosen=Boolean(workingModes[saved]);
  $('editReviewMode').value=workChosen?saved:'each';
  reviewRun=null;
  $('editOptions').open=false;
  clearProposals();
  $('reviewHistory').replaceChildren();
  historyExpanded=false;
  report=null;
  discovery=null;
  sourcePanel.reset();
  $('discoverySegment').value='';
  $('downloadReport').disabled=true;
  $('diagnostics').hidden=true;
  $('messages').replaceChildren();
  $('message').value='';
  $('linguistIntro').hidden=true;
  $('chatHistory').open=false;
  $('chatHistory').hidden=true;
  $('references').value='';
  $('issues').replaceChildren();
  $('moreQA').hidden=true;
  pendingQAIssue=null;
  text($('qaStatus'),'No QA results loaded.');
  closeDraft();
  pageIndex=0;
  $('segmentLookup').value='';
}
async function guard(fn) {
  if (busy) {
    return;
  }
  busy=true;
  renderEntry();
  renderTasks();
  try {
    if (suggestionNavigation) {
      const owner=tab, version=revision;
      await suggestionNavigation;
      if (tab!==owner || revision!==version) return;
    }
    await fn();
  } catch (error) {
    event(error.message||String(error),'waiting');
  } finally {
    busy=false;
    renderEntry();
    renderTasks();
    if (autoAttachPending) queueAutoAttach();
    else if (pendingDiscoveryPreview) void flushDiscoveryPreview();
    else revealCurrentSuggestion();
  }
}
function set(id,fn){$(id).onclick=()=>guard(fn);}
async function current() {
  const attached=tab;
  if (!attached) throw Error(managed?'Open a Phrase job first.':'Attach a tab first.');
  const live=await chrome.tabs.get(attached.id);
  if (tab!==attached || !phraseConnection.matchesTab(attached,live)) throw Error('Tab changed. Reattach.');
  return live;
}
const editorOps = new Set(['scan','discover','reveal','update','saveDraft','restoreTarget','confirm','runQA','qaMore','qaClick','qaIgnoreVerified','resolveComment']);
let editorActions = 0;
function foregroundHint(active = true) {
  const hint = $('editorForegroundHint');
  hint.hidden = !editorActions || !snap?.nativePhrase;
  if (!hint.hidden) text(hint, active ? 'Keep the Phrase tab visible while CAT Bridge works in the editor.'
    : 'Return to the Phrase tab. Chrome slows work in a hidden editor.');
}

async function rpc(op, params={}) {
  const t=await current();
  const editorAction = editorOps.has(op);
  if (!t.active && editorAction) {
    throw Error('Switch to the attached editor tab before continuing.');
  }
  let r;
  if (editorAction) { editorActions++; foregroundHint(); }
  try {
    r=await chrome.tabs.sendMessage(t.id,{cat:true,...params,op,jobId:tab.jobId},tab.target);
  } catch {
    throw Error('Editor connection lost. Reattach the tab.');
  } finally {
    if (editorAction) { editorActions--; foregroundHint(); }
  }
  if(!r?.ok)throw Error(r?.error||'No adapter response.');
  return r.value;
}

function isPhraseEditor(url) {
  return Boolean(globalThis.CATPhrase.editorIdentity(url) || globalThis.CATPhrase.shellJobId(url));
}

async function showJobList(candidate) {
  const generation=++listGeneration;
  clearTimeout(listRetry);
  if (tab || !listVisible) {
    invalidate();
    tab=null;
    snap=null;
  }
  jobList=candidate;
  listVisible=true;
  $('listedJobs').replaceChildren();
  text($('jobListStatus'),'Reading available jobs on this page…');
  toggle('chat');
  render();
  try {
    const jobs=await CATJobList.load(candidate);
    if (!listVisible || generation!==listGeneration) return;
    text($('jobListStatus'),jobs.length?'Select a job to open its editor.'
      :'No open jobs on this page. Change the page or filter in Phrase, then refresh the list.');
    for (const job of jobs) {
      const row=button(job.name,async()=>{
        event('Opening '+job.name+'…');
        const editor=await CATJobList.open(candidate,job.id);
        const editorId=CATPhrase.shellJobId(editor?.url) || CATPhrase.editorIdentity(editor?.url)?.jobId;
        if (job.native && editorId) jobListKeys.set(editorId,job.id);
        queueAutoAttach();
      },'job-choice');
      if(job.project) row.append(node('span',job.project,'sub'));
      if(reviewedJobs.has(job.id)) row.append(node('small','✓ Reviewed in CAT Bridge'));
      $('listedJobs').append(row);
    }
    event('Phrase job list read.');
  } catch (error) {
    if (generation===listGeneration) {
      text($('jobListStatus'),error.message||'Waiting for the Phrase job table.');
      listRetry=setTimeout(()=>{if (listVisible && generation===listGeneration && !busy) queueAutoAttach();},4000);
    }
  }
}
async function backToJobs(reviewedId) {
  const live=await current();
  const next=await CATJobList.returnToList(jobList,live.windowId);
  if (typeof reviewedId==='string') {
    reviewedJobs.add(reviewedId);
    if (jobListKeys.has(reviewedId)) reviewedJobs.add(jobListKeys.get(reviewedId));
  }
  if (CATJobList.isList(next.url) && next.status!=='loading') await showJobList(next);
  else queueAutoAttach();
}
async function finishReview(run) {
  if (!reviewCurrent(run) || run.stage!=='handoff' || !run.finalTargets) return;
  const live=await rpc('scan');
  if (!reviewCurrent(run)) return;
  if (live.coverage!=='view') throw Error('Could not verify the whole job. Run QA again before finishing.');
  if (checkHandoff(run,live)) {
    snap=live;
    render();
    throw Error('The Phrase view changed. Run QA again before finishing this review.');
  }
  const discussions=await rpc('openComments');
  if (!reviewCurrent(run)) return;
  if (discussions.length) {run.finalTargets=null;return runPhraseQA(undefined,run);}
  const qa=await collectPhraseQA();
  if (!reviewCurrent(run)) return;
  const findings=result=>JSON.stringify(result.issues.map(issue=>[warningKey(issue),issue.ignored]).sort());
  if (qa.view!==run.view || findings(qa)!==findings(run.lastQA)) {
    run.finalTargets=null;
    return finishHandoff(run,qa);
  }
  await backToJobs(run.leftOpen?undefined:tab.jobId);
}
set('backToJobs',backToJobs);
set('refreshJobs',async()=>{
  const [active]=await chrome.tabs.query({active:true,currentWindow:true});
  if (!CATJobList.isList(active?.url)) throw Error('Switch to your Phrase Jobs tab to refresh.');
  return showJobList(active);
});

async function attachActiveEditor() {
  autoAttachPending=false;
  const [active]=await chrome.tabs.query({active:true,currentWindow:true});
  if (!active || (snap && tab && phraseConnection.matchesTab(tab,active))) return;
  if (CATJobList.isList(active.url)) return showJobList(active);
  if (isPhraseEditor(active.url) || (managed && !active.url)) await attach(active,true);
}

function queueAutoAttach() {
  if (!workspaceOpen || (!managed && !jobList)) return;
  autoAttachPending=true;
  if (!busy) void guard(attachActiveEditor);
}

async function attach(candidate, automatic=false) {
  const rev=revision;
  const t=candidate || (await chrome.tabs.query({active:true,currentWindow:true}))[0];
  if (!Number.isInteger(t?.id) || t.id < 0) throw Error('Chrome did not return an active tab. Switch to the Phrase editor tab.');
  if (t.url && !C.allowedURL(t.url)) throw Error('Switch to the Phrase job editor or the local demo, then attach.');
  if (CATJobList.isList(t.url)) return showJobList(t);
  if (t.url || !automatic) event('Connecting to the active editor…');
  let connection;
  try {
    connection=await phraseConnection.connect(t);
  } catch (error) {
    // Chrome may withhold the address of a new tab. An unanswered editor probe
    // must leave the existing job and its conversation intact.
    if (automatic && !t.url && /No Phrase editor responded/.test(error.message)) return;
    throw error;
  }
  const attached={id:t.id,url:t.url,...connection};
  const live=await chrome.tabs.get(t.id);
  if (revision!==rev) return;
  if (!live.active || !phraseConnection.matchesTab(attached,live)) throw Error('Switch to the intended Phrase job and try again.');
  invalidate();
  listVisible=false;
  listGeneration++;
  tab=attached;
  snap=null;
  render();
  if (basicOnly) await sourcePanel.setMode('basic');
  await refresh();
  toggle('chat');
  event('Editor attached.');
  if (snap.nativePhrase) {
    await runDiscovery();
  } else if (!snap.demo) {
    bubble('assistant','Open Settings to use the manual read mapping or generate diagnostics.');
  }
}

async function refresh() {
  const before=snap;
  const next=await rpc('snapshot');
  if (before && ((before.jobId && next.jobId && before.jobId !== next.jobId)
    || (!before.jobId && !next.jobId && before.job && next.job && next.job !== before.job))) {
    invalidate();
    throw Error('Job changed. Reattach before continuing.');
  }
  snap=next;
  render();
  return snap;
}

function scopeLabel(s) {
  if (!s) return 'Open an editor and attach its tab.';
  if (s.demo) return 'Synthetic editor. Counts cover the currently mounted rows.';
  if (!s.nativePhrase) return 'Manual read mapping. Counts cover the currently mounted rows.';
  if (s.coverage === 'mounted') return 'Mounted rows are shown. Scan editor view to read rows outside the viewport.';
  const count = s.expected === null ? '' : ' of ' + s.expected + ' reported';
  return s.coverage === 'view'
    ? 'Read ' + s.segments.length + count + ' rows in the current Phrase view. Phrase filters can limit this view.'
    : 'Partial scan. Read ' + s.segments.length + count + ' rows. ' + s.reason;
}

function formattedText(value, tags, className) {
  const paragraph=node('p',undefined,className);
  let offset=0;
  for (const tag of tags ?? []) {
    paragraph.append(document.createTextNode(value.slice(offset,tag.offset)));
    const mark=node('span',tag.token || '[tag]','inline-tag');
    mark.title=[tag.type,tag.color].filter(Boolean).join(' ');
    paragraph.append(mark);
    offset=tag.offset;
  }
  paragraph.append(document.createTextNode(value.slice(offset) || (!offset && !tags?.length ? '(empty)' : '')));
  return paragraph;
}

function previewTask() {
  if (snap?.demo) return $('mode').value==='api'?liveDemoPreview:demoPreview;
  if (snap?.nativePhrase) return previewTasks.get(snap.workflow) || mixedPreview;
}

function renderEntry() {
  $('workspace').hidden=!workspaceOpen;
  $('welcome').hidden=workspaceOpen;
  $('status').hidden=!workspaceOpen;
  $('stop').hidden=!workspaceOpen||!busy;
  const termsStep=Boolean(backendConnection && !acceptedAiTerms());
  $('startAccount').hidden=termsStep;
  $('startTerms').hidden=!termsStep;
  $('workflowDefault').value=localStorage.getItem(defaultWorkKey)||'';
  for (const id of ['signInAccount','signInEmail','acceptStartTerms','continueBasic']) $(id).disabled=busy;
}

function renderTasks() {
  const task=previewTask();
  const reviewing=Boolean(proposals.length || reviewRun?.needsRefresh);
  updateWorkSurface();
  $('tasks').hidden=reviewing || Boolean(reviewRun?.waitingForSave) || Boolean(question) || referencePrompt || discoveryRunning || (!snap?.nativePhrase && !snap?.demo);
  $('question').hidden=!question;
  $('attach').disabled=busy;
  $('questionChoices').querySelectorAll('button').forEach(control=>control.disabled=busy || control.dataset.unavailable==='true');
  $('message').disabled=!snap;
  $('send').disabled=busy || !snap;
  $('clearChat').disabled=busy || Boolean(question);
  $('previewTask').disabled=$('qaTask').disabled=busy;
  for (const edit of proposals) updateProposalControls.get(edit)?.();
  $('proposals').hidden=Boolean(question) || referencePrompt;
  const choosing=Boolean(managed && !question && task && snap?.nativePhrase && !basicOnly && !workChosen);
  $('modeChoices').hidden=!choosing;
  $('editReviewMode').disabled=busy;
  $('modeChoices').querySelectorAll('button').forEach(control=>control.disabled=busy || control.dataset.unavailable==='true');
  const proofreading=snap?.nativePhrase && snap.segments.some(row=>C.phraseReviewable(row,true)) && snap.segments.every(row=>!C.phraseReviewable(row,true) || row.confirmed);
  text($('taskHeading'),choosing?'How would you like to work?':proofreading?'Proofread confirmed targets':snap?.nativePhrase?'Review':'What would you like to do?');
  $('reviewAgain').hidden=!reviewRun || choosing || reviewing || basicOnly;
  $('reviewAgain').disabled=busy;
  $('previewTask').hidden=!task||choosing||reviewing;
  $('qaTask').hidden=reviewing;
  if ($('refreshSuggestions')) $('refreshSuggestions').disabled=busy;
  const hasReview=Boolean(task&&snap?.nativePhrase);
  $('editOptions').hidden=!hasReview||choosing;
  text($('editOptions').querySelector('summary'),'Working mode · '+workingModes[$('editReviewMode').value]);
  const automatic=hasReview&&$('editReviewMode').value==='automatic';
  $('editReviewHint').hidden=!automatic;
  $('previewTask').setAttribute('aria-busy',String(previewPending));
  text($('previewTask'),previewPending?'Preparing suggestions…':automatic?'Start automatic editing':hasReview&&$('editReviewMode').value==='batch'?'Review and write drafts':task?.label);
  text($('qaTask'),snap?.demo?'Run demo QA':'Run Phrase QA');
  renderRunSummary();
}

function setQuestion(next) {
  question=next;
  const field=$('questionInput');
  const label=$('questionInputLabel');
  field.value='';
  field.hidden=!next?.inputLabel;
  label.hidden=field.hidden;
  text(label,next?.inputLabel);
  const actions=$('questionChoices');
  actions.replaceChildren();
  renderTasks();
  if (!next) return;
  event('Waiting for your choice.','waiting');
  const title=$('questionTitle');
  text(title,next.title);
  text($('questionDetail'),next.detail);
  for (const action of next.actions) {
    const control=button(action.label,action.run,action.primary?'primary':undefined);
    if (action.disabled) {control.dataset.unavailable='true';control.title=action.reason||'';}
    actions.append(control);
  }
  actions.append(button(next.cancelLabel||'Cancel',async()=>{
    setQuestion(null);
    if (next.onCancel) return next.onCancel();
    event('Cancelled.');
  }));
  actions.querySelectorAll('button').forEach(control=>control.disabled=busy || control.dataset.unavailable==='true');
  toggle('chat');
  if (next.inputLabel) field.focus();
  else title.focus();
}
function followQuestion() {
  const edit=question?.qaEdit || question?.segment;
  if (!busy && edit) void followSuggestion(edit);
}
$('question').addEventListener('focusin',followQuestion);
$('question').addEventListener('click',followQuestion,true);

function render() {
  renderEntry();
  text($('status'),listVisible?'Phrase jobs':snap?.demo?'Demo connected':snap?.nativePhrase?'Phrase connected':snap?'Mapped reader':'Not attached');
  text($('job'),snap?.job||(listVisible?'Phrase jobs':managed?'Open a Phrase job':'No job connected'));
  $('job').title=snap?.job||'';
  $('attach').hidden=listVisible || (managed && Boolean(snap));
  document.querySelector('.job').hidden=listVisible;
  text($('workflow'),snap?`${snap.workflowLabel||snap.workflow} · ${snap.sourceLang||'?'} → ${snap.targetLang||'?'}${snap.jobStatus?' · '+snap.jobStatus:''}`
    :managed?'Discovery starts when the editor opens.':'Open Phrase or the practice editor.');
  text($('count'),snap?.segments.length??'—');
  text($('confirmed'),snap?.segments.filter(s=>s.confirmed===true).length??'—');
  text($('eligible'),snap?.segments.filter(s=>snap.nativePhrase?draftable(s):eligible(s)).length??'—');
  text($('scope'),scopeLabel(snap));
  $('scanView').hidden=!snap?.nativePhrase;
  document.querySelector('[data-tab="qa"]').hidden=!snap?.demo;
  if (!snap?.demo && !$('qa').hidden) toggle('chat');
  $('runQA').disabled=!snap?.demo;
  text($('runQA'),'Run demo QA');
  renderConfirmSelection();
  $('demoFilters').hidden=!snap?.demo;
  renderTasks();
  renderSegments();
  showProposals();
  renderDiscovery();
  sourcePanel.render();
}

function renderConfirmSelection() {
  const control=$('confirmSelection');
  control.hidden=!snap?.demo && (!snap?.nativePhrase || !canWritePhrase());
  control.disabled=!snap?.demo && (!selected.size || !chosen().every(row=>C.phraseConfirmable(row,snap?.jobStatus)));
  text(control,snap?.demo?'Confirm selected / mounted':'Confirm selected ('+selected.size+')');
}

function renderSegments() {
  const root=$('rows');
  root.replaceChildren();
  const search=$('segmentLookup').value.trim().replace(/^#/, '');
  const all=snap?.segments??[];
  const matches=search?all.filter(row=>row.id===search):all;
  const pages=Math.max(1,Math.ceil(matches.length/pageSize));
  pageIndex=Math.min(pageIndex,pages-1);
  $('rowNavigation').hidden=pages===1;
  $('previousRows').disabled=pageIndex===0;
  $('nextRows').disabled=pageIndex>=pages-1;
  text($('pageNumber'),(pageIndex+1)+' / '+pages);
  if(!matches.length){
    root.append(node('p',search?'Segment is outside the current results.':'No segment results yet.','sub'));
    return;
  }
  for(const s of matches.slice(pageIndex*pageSize,(pageIndex+1)*pageSize)){
    const card=node('div',undefined,'segcard');
    const line=node('div',undefined,'line');
    const checkbox=document.createElement('input');
    checkbox.type='checkbox';
    checkbox.setAttribute('aria-label','Select segment '+s.id);
    checkbox.checked=selected.has(s.id);
    checkbox.onchange=()=>{
      if (checkbox.checked) selected.add(s.id);
      else selected.delete(s.id);
      renderConfirmSelection();
    };
    const state=s.locked===true?'Locked':s.locked===null?'Lock unknown':s.confirmed===null?'Status unknown'
      :s.confirmed?'Confirmed':s.readOnly?'Read-only':'Unconfirmed';
    line.append(checkbox,node('strong','#'+s.id),node('span',state, 'muted'));
    if(s.tagged)line.append(node('span','Tagged','muted'));
    if(snap.nativePhrase){
      line.append(button('Reveal',async()=>{await rpc('reveal',{id:s.id,position:s.position});event('Revealed segment #'+s.id+'.');}));
      const key=changeKey(s.id);
      if (key && localStorage.getItem(key)) line.append(button('Restore original',()=>restoreOriginal(key)));
      if(draftable(s) && canWritePhrase()){
        line.append(button('Draft target',()=>openDraft(s)));
        const saved=savedProposalDrafts.get(s.id);
        if(saved && C.same(saved.before,s)) line.append(button('Open my earlier draft',()=>openDraft(s,saved.target)));
      }
    }
    card.append(line,formattedText(s.source,s.sourceTags),formattedText(s.target,s.targetTags,'muted'));
    root.append(card);
  }
}

const draftable=s=>Boolean(snap?.nativePhrase&&C.phraseDraftable(s,snap.jobStatus));

function closeDraft() {
  draft=null;
  $('draft').hidden=true;
  $('draftText').value='';
}

function openDraft(row, replacement=row.target) {
  if (!draftable(row)) throw Error('Choose an editable, unconfirmed Phrase row with plain text.');
  draft={row};
  text($('draftSegment'),'Draft target for #'+row.id);
  text($('draftOriginal'),row.target || '(empty target)');
  $('draftText').value=replacement;
  $('draft').hidden=false;
  toggle('segments');
  $('draftText').focus();
}

function previewDraft() {
  if (!draft) throw Error('Open a segment draft first.');
  const before=draft.row;
  const target=$('draftText').value;
  C.checkUpdate(before,before,target);
  if (!draftable(before)) throw Error('This segment is outside the editable scope.');
  if (target===before.target) throw Error('Enter a change to the original target.');
  if (reviewRun?.stage==='handoff') reviewRun=null;
  const proposal={id:before.id,before,target,originalTarget:target,reason:'Your draft'};
  proposals=[...proposals.filter(edit=>edit.id!==before.id),proposal];
  proposalIndex=proposals.length-1;
  selectedProposals.delete(before.id);
  closeDraft();
  showProposals();
  toggle('chat');
  event('Segment #'+before.id+' added to the preview.');
}

async function scanView(showSegments=true) {
  const attached=tab;
  event('Scanning rows in the current Phrase view…');
  const result=await rpc('scan');
  if (tab!==attached) return;
  snap=result;
  pageIndex=0;
  render();
  if (showSegments) toggle('segments');
  event(scopeLabel(result));
}

const matchLabels = {TM: 'Translation memory', TB: 'Termbase', NT: 'Non-translatable', note: 'Context note'};

function currentDiscovery() {
  return discovery && discovery.snapshot.jobId === snap?.jobId && discovery.snapshot.viewSignature === snap?.viewSignature
    ? discovery : null;
}

function renderDiscovery() {
  $('runDiscovery').disabled = discoveryRunning || !snap?.nativePhrase;
  if (discoveryRunning) return;
  $('discoveryProgress').hidden = true;
  $('discoveryFacts').replaceChildren();
  const result = currentDiscovery();
  $('discoveryFacts').hidden = !result;
  $('discoveryDetails').hidden = !result?.records.length;
  if (!result) {
    $('discoveryDetails').open = false;
    text($('discoveryStatus'), snap?.nativePhrase ? 'Ready to check the editor’s TM, termbase and context notes.' : 'Attach a Phrase job to get started.');
    return;
  }
  text($('discoveryStatus'), result.complete ? 'Discovery complete.' : result.reason || 'Discovery covered part of this job.');
  const facts = [
    ['Segments read', result.read + (result.total === null ? '' : ' / ' + result.total)],
    ['TM and termbase checks', `${result.checked} / ${result.read}`],
    ['Segments with TM matches', result.records.filter(row => row.matches.some(match => match.type === 'TM')).length],
    ['Segments with termbase matches', result.records.filter(row => row.matches.some(match => match.type === 'TB')).length],
  ];
  for (const [label, value] of facts) {
    const item = node('div');
    item.append(node('b', value), node('p', label, 'sub'));
    $('discoveryFacts').append(item);
  }
  renderDiscoverySegment();
}

function renderDiscoverySegment() {
  const list = $('discoveryMatches');
  list.replaceChildren();
  const id = $('discoverySegment').value.trim().replace(/^#/, '');
  if (!id) return;
  const record = currentDiscovery()?.records.find(row => row.id === id);
  if (!record) {
    list.append(node('p', 'This segment’s references were outside the completed scan.', 'sub'));
    return;
  }
  if (record.note) {
    const note = node('div', undefined, 'segcard');
    note.append(node('strong', 'Context note'), node('p', record.note));
    list.append(note);
  }
  if (!record.checked || !record.matches.length) {
    list.append(node('p', record.checked ? 'Phrase showed no TM or termbase matches.' : 'The CAT results could not be verified.', 'sub'));
  }
  for (const match of record.matches) {
    const card = node('div', undefined, 'segcard');
    card.append(node('strong', [matchLabels[match.type], match.score].filter(Boolean).join(' · ')),
      node('p', match.source, 'muted'), node('p', match.target));
    list.append(card);
  }
}

function rememberProposalDrafts() {
  for (const edit of proposals) {
    if (typeof edit.target==='string' && edit.target!==edit.originalTarget) {
      savedProposalDrafts.set(edit.id,{before:edit.before,target:edit.target});
    }
  }
}

async function refreshSuggestions(checkScope=false,wholeView=false) {
  if (!snap?.nativePhrase) return;
  const attached=tab, version=revision, previous=reviewRun;
  const current=()=>tab===attached && revision===version;
  const recheck=proposals.find(edit=>edit.needsReferenceCheck)?.recheck;
  const scope=wholeView?null:previous?.instructionScope || previous?.selectedScope || (selected.size ? new Set(selected) : null);
  const previousQA=Boolean(previous?.baseline || proposals.some(edit=>edit.qaReview));
  let qa=previousQA && !checkScope && !wholeView;
  const instruction=previousQA && !qa ? previewTask().instruction : previous?.instruction || recheck?.instruction || previewTask().instruction;
  rememberProposalDrafts();
  clearProposals();setQuestion(null);
  event('Refreshing review from Phrase…');
  const live=await rpc('snapshot');
  if (!current()) return;
  if (live.jobId!==attached.jobId) throw Error('The attached job changed. Reopen the job to review it.');
  const result=await rpc('discover',{visitSegments:$('visitMatches').checked});
  if (!current()) return;
  if (result.snapshot.jobId!==attached.jobId || result.snapshot.viewSignature!==live.viewSignature || !result.snapshot.segments.length) {
    throw Error('Could not reread the same Phrase view. Refresh Discovery before continuing.');
  }

  const baseline=qa && !result.snapshot.unsaved ? await collectPhraseQA() : null;
  if (!current()) return;
  qa=Boolean(baseline);
  if (baseline && baseline.view!==live.viewSignature) throw Error('The Phrase QA view changed. Run QA again.');
  discovery=result;
  snap=result.snapshot;
  decisionCache.clear();
  refreshedDecisions=null;
  if (checkScope && !qa && !scope && mixedReviewScope(snap.segments) && !storedScope()) {
    return chooseJobScope(()=>refreshSuggestions(true,wholeView));
  }
  setQuestion(null); referencePrompt=false; closeInlineSources(); toggle('chat');
  const run=newReview('each');
  run.selectedScope=scope;

  const eligibleRows=qa?snap.segments.filter(row=>draftable({...row,confirmed:false}) && openRowWarnings(baseline,row).length):reviewableTargets();
  const rows=eligibleRows.filter(row=>!scope || scope.has(row.id));
  // Keep the command a preview even in automatic mode. A refresh never authorizes a write or confirmation.
  run.refreshingSuggestions=true;
  reviewRun=run;
  try {
    const available=rows.filter(row=>{
      if (!row.unresolvedComments && !previous?.openCommentRows?.has(row.id)) return true;
      run.held.set(row.id,'Review the open Phrase discussion for this segment.');
      return false;
    });
    if (qa && !available.length) {
      clearProposals();
      pendingQAIssue=null;
      run.stage='awaitingQA';
      showStage(run,'QA suggestions refreshed',run.held.size?'Open discussions need review.':'No eligible open QA findings in this scope.');
      render();
      event(run.detail,'ready');
    } else await startJobReview(instruction,available,qa?{baseline}:null,run);
  } finally { run.refreshingSuggestions=false; }
}

async function runDiscovery() {
  const attached = tab;
  const ticket = ++discoveryTicket;
  refreshedDecisions=currentDiscovery() && $('editReviewMode').value==='each' ? new Map(decisionCache) : null;
  decisionCache.clear();
  rememberProposalDrafts();
  reviewRun=null;
  setQuestion(null);
  clearProposals();
  pendingDiscoveryPreview=null;
  if (!snap?.nativePhrase) throw Error('Attach a Phrase editor tab first.');
  discoveryRunning = true;
  referencePrompt=false;
  awaitingThreadChoice=false;
  toggle('discovery');
  renderTasks();
  $('runDiscovery').disabled = true;
  $('discoveryFacts').hidden = true;
  $('discoveryDetails').hidden = true;
  $('discoveryProgress').hidden = false;
  $('discoveryProgress').removeAttribute('value');
  text($('discoveryStatus'), 'Reading the Phrase job…');
  event('Discovery is reading the editor…');
  let running = true;
  async function poll() {
    try {
      const progress = await rpc('discoveryProgress');
      if (!running || tab !== attached || progress?.phase !== 'matches') return;
      text($('discoveryStatus'), progress.method === 'state'
        ? `Looking up TM and termbase · ${progress.visited} of ${progress.read} segments`
        : `Checking CAT matches · ${progress.visited} of ${progress.read} segments visited`);
      $('discoveryProgress').max = progress.read;
      $('discoveryProgress').value = progress.visited;
    } catch { /* The main request reports connection failures. */ }
  }
  const timer = setInterval(poll, 750);
  try {
    const result = await rpc('discover',{visitSegments:$('visitMatches').checked});
    if (tab !== attached || discoveryTicket!==ticket) return;
    discovery = result;
    snap = result.snapshot;
    pageIndex = 0;
    event(result.complete ? 'Discovery complete.' : result.reason || 'Partial Discovery results available.');
  } finally {
    running = discoveryRunning = false;
    clearInterval(timer);
    render();
  }
  if (tab!==attached || discoveryTicket!==ticket) return;
  const restored=await sourcePanel.restore();
  if (tab!==attached || discoveryTicket!==ticket) return;
  if (!restored) {
    if (sourcePanel.mode()==='full') toggle('jobSources');
    await sourcePanel.full();
  }
  if (tab!==attached || discoveryTicket!==ticket) return;
  finishDiscoveryNavigation();
}
function finishDiscoveryNavigation(skipThreadChoice=false) {
  const scan=currentDiscovery();
  if (!scan?.read) {
    toggle('discovery');
    event(scan?.reason || 'No segments were read. Check the Phrase view and run Discovery again.','waiting');
    return;
  }
  awaitingThreadChoice=!skipThreadChoice && sourcePanel.needsSelection();
  if (awaitingThreadChoice) {
    toggle('jobSources');
    event('Select the assignment thread or continue to review.','waiting');
    return;
  }
  referencePrompt=sourcePanel.selectionCount().total===0 || sourcePanel.chooseDefaults();
  const requestedSources=referenceSignInJob?.id===tab.id && referenceSignInJob.jobId===tab.jobId;
  referenceSignInJob=null;
  if (requestedSources && referencePrompt && !basicOnly) return openReferences();
  const editor=scan.complete?'Editor reviewed.':'Available segments reviewed.';
  text($('promptDetail'),sourcePanel.chooseDefaults()?'Choose which saved client references to include.':
    editor+(sourcePanel.hasIssues()?' Some reference sources need attention.':' No external references loaded.'));
  text($('referencePromptTitle'),sourcePanel.chooseDefaults()?'Choose client references':'Add reference material?');
  text($('promptAdd'),basicOnly?'Sign in to add material':sourcePanel.chooseDefaults()?'Choose references':'Add references');
  toggle('chat');
  renderTasks();
  if (referencePrompt) {
    $('referencePromptTitle').focus();
    event('Waiting for your choice.','waiting');
  }
  else { showReferenceGreeting(); queueDiscoveryPreview(); }
}
function eligible(s){return s.locked===false&&s.confirmed===false&&!s.tagged;}
function chosen(){return snap?.segments.filter(s=>selected.has(s.id))||[];}

async function request(path, data, signal) {
  const token=managed ? (await account.resume())?.token : $('token').value.trim();
  if (!token) {
    const error=Error(managed ? 'Sign in to CAT Bridge to continue.' : 'Connect the local CAT Bridge service in Settings to read web links and PDFs or use AI.');
    if (managed) error.code='account_required';
    throw error;
  }
  if (managed && path!=='/pair' && verifiedManagedToken!==token) {
    const owner=backendConnection?.consentId;
    const refreshed=await request('/pair',{},signal);
    if (!owner || refreshed.consentId!==owner) {
      await account.signOut();await closeManagedWorkspace();
      throw Error('The active CAT Bridge account changed. Sign in to open its projects.');
    }
  }
  let response;
  try {
    response=await fetch((managed ? account.config.api : backend)+path,{
      method:'POST',
      headers:{'Authorization':'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify(data),
      credentials:'omit',
      redirect:'error',
      signal,
    });
  } catch (error) {
    if (error.name==='AbortError') throw error;
    throw Error(managed ? 'Could not reach CAT Bridge. Try again shortly.' : 'Could not reach the local backend. Start CAT Bridge and keep its terminal open.');
  }
  if (!managed && path!=='/chat' && response.status===404) {
    throw Error('Restart the backend from the updated CAT Bridge folder and paste its new token.');
  }
  const result=await response.json().catch(()=>{
    throw Error(managed?'The hosted service returned an unexpected response. Try again shortly.':'Unexpected response from the local backend. Restart CAT Bridge and try again.');
  });
  if (!response.ok) {
    if (path==='/pair' && response.status===403 && !result?.code) {
      throw Error(managed?'This extension could not connect to the hosted service. Check the installed release.':'Pairing rejected. Restart the backend from the updated folder and copy its new token.');
    }
    const error=Error(managed && ['api_key_invalid','api_key_missing'].includes(result?.code)
      ? 'The managed AI service needs attention. Your account settings are already configured.' : result?.error||'Backend request failed.');
    error.code=result?.code;
    throw error;
  }
  if (managed && path==='/pair') verifiedManagedToken=token;
  return result;
}

async function renderAccount() {
  $('managedAccount').hidden=!managed;
  $('localAISetup').hidden=managed;
  $('openDemo').hidden=managed;
  if (!managed) return;
  const signed=Boolean(await account.session());
  $('signOutAccount').hidden=!signed;
  text($('accountState'),signed?'Signed in':'Basic Discovery');
}

async function connectManagedService() {
  const login=await account.session();
  if (!login) throw Error('Sign in to CAT Bridge first.');
  const rev=revision;
  const deadline=Date.now()+90000;
  // A free hosting instance can serve a loading page while the service starts.
  // Wake it with a public health request before sending the account token.
  event('Connecting to the hosted service…');
  while (revision===rev && Date.now()<deadline) {
    const response=await fetch(new URL('/health',account.config.api),{
      credentials:'omit',redirect:'error',signal:AbortSignal.timeout(8000),
    }).catch(()=>null);
    const health=response?.ok ? await response.json().catch(()=>null) : null;
    if (health?.mode==='setup') throw Error('CAT Bridge hosting is still being configured.');
    if (health?.ok===true) {
      if (revision!==rev) break;
      const connection=await request('/pair',{},AbortSignal.timeout(12000));
      if ((await account.session())?.token!==login.token) return;
      backendConnection=connection;
      account.setOwner(connection.consentId);
      globalThis.CATWorkspace.setOwner(connection.consentId || '');
      renderAiTerms();
      render();
      return;
    }
    await new Promise(resolve=>setTimeout(resolve,1500));
  }
  throw Error(revision===rev?'The hosted service did not finish starting. Try connecting again.':'Connection stopped.');
}

async function signIn(provider) {
  if (!await account.session()) await account.signIn(provider);
  try { await connectManagedService(); }
  catch (error) {
    if (error.code==='account_required') await account.signOut();
    throw error;
  }
  await renderAccount();
  renderAiTerms();
  render();
  event('CAT Bridge account connected.');
  if (acceptedAiTerms()) basicOnly=false;
}

async function openWorkspace(basic=false) {
  workspaceOpen=true;
  basicOnly=basic;
  if (basic) referenceSignInJob=null;
  if (managed) globalThis.CATWorkspace.setOwner(basic ? '' : backendConnection?.consentId || '');
  render();
  event('Open a Phrase job to start Discovery.');
  await attachActiveEditor();
}

async function startManaged(provider) {
  event('Signing in to CAT Bridge…');
  await signIn(provider);
  if (acceptedAiTerms()) return openWorkspace();
  $('startTermsHeading').focus();
}

function forgetBackend() {
  backendConnection=null;
  text($('backendState'),'Not connected');
  text($('aiState'),'');
}

async function connectBackend() {
  const tokenField=$('token');
  const state=$('backendState');
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),5000);
  tokenField.disabled=true;
  backendConnection=null;
  text($('aiState'),'');
  text(state,'Connecting…');
  try {
    const result=await request('/pair',{},controller.signal);
    if (result?.ok!==true || typeof result.apiConfigured!=='boolean') {
      throw Error('Unexpected pairing response. Restart the backend from the updated folder.');
    }
    backendConnection=result;
    text(state,'Connected · '+(result.apiConfigured?'API key set':'AI key unset'));
    event('Local backend connected.');
    return result;
  } catch (error) {
    text(state,'Not connected');
    if (controller.signal.aborted) throw Error('The local backend took too long to respond. Restart it and try again.');
    throw error;
  } finally {
    clearTimeout(timer);
    tokenField.disabled=false;
  }
}

function providerName(model) {
  return /^claude/i.test(model||'') ? 'Claude' : 'OpenAI';
}

async function probeOpenAI(path,data={}) {
  const state=$('aiState');
  const tokenField=$('token');
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),60000);
  tokenField.disabled=true;
  text(state,'Testing…');
  event('Testing the AI provider with sample text…');
  try {
    const result=await request(path,data,controller.signal);
    if (result?.ok!==true || (path==='/configure-ai' && result.apiConfigured!==true)) {
      throw Error('The AI provider test did not return a confirmation.');
    }
    text(state,'AI ready · '+result.model);
    event(providerName(result.model)+' answered the synthetic test prompt.');
    return result;
  } catch (error) {
    if (error.code==='pairing_token_mismatch') forgetBackend();
    text(state,'AI test failed');
    if (controller.signal.aborted) throw Error('The AI provider test timed out.');
    throw error;
  } finally {
    clearTimeout(timer);
    tokenField.disabled=false;
  }
}

async function configureAI(field) {
  const apiKey=field.value.trim();
  if (!apiKey) throw Error('Paste your OpenAI or Anthropic API secret key.');
  field.value='';
  if (!backendConnection) await connectBackend();
  const result=await probeOpenAI('/configure-ai',{apiKey});
  backendConnection=result;
  text($('backendState'),'Connected · API key set');
}

async function testAI() {
  if (!backendConnection) await connectBackend();
  if (!backendConnection.apiConfigured) throw Error('Enter your OpenAI or Anthropic API key and choose Test and use key.');
  await probeOpenAI('/test-ai');
}

function proposalIssue(edit,previewOnly=false) {
  if (edit.needsReferenceCheck) return 'Recheck this suggestion with the updated references.';
  if (edit.error) return edit.error;
  if (!previewOnly && snap?.unsaved>0) return draftStatus(snap);
  if (!previewOnly && edit.before.nativeId && snap.unsaved===null) return 'Phrase has not verified the save state. Refresh review to check again.';
  if (edit.decision==='exception') return 'Review the project exception.';
  const original=edit.qaReview || edit.proofread ? {...edit.before,confirmed:false} : edit.before;
  if (snap?.nativePhrase && !previewOnly && original.readOnly !== false) {
    return original.readOnly === true ? 'Preview only · Phrase reports this target is read-only.'
      : 'Preview only · CB could not verify write access. Open More → Refresh review to check again.';
  }
  if (!(snap?.demo ? eligible(original) : previewOnly ? C.phraseReviewable(original) : draftable(original))) return 'The segment is outside the editable scope.';
  try {
    C.validateReplacement(edit.target,original);
    C.expectedTarget(original,edit.target);
  } catch (error) {
    return error.message;
  }
  if (edit.target===edit.before.target) return 'Enter a change to the current target.';
  return '';
}

function scopeCandidates(rows) {
  const writable=snap?.readOnly===false || (snap?.readOnly===undefined && rows.some(draftable));
  return rows.filter(row=>C.phraseReviewable(row,true) && (!writable || row.readOnly!==true || selected.has(row.id)));
}
function mixedReviewScope(rows) {
  const available=scopeCandidates(rows);
  return available.some(row=>row.confirmed) && available.some(row=>!row.confirmed);
}
function storedScope() {
  const key=jobPreferenceKey('reviewScope');
  return key ? localStorage.getItem(key) : null;
}
function includeConfirmedRows() {
  return storedScope()==='all' || !scopeCandidates(snap.segments).some(row=>!row.confirmed);
}
function chooseJobScope(run,force=false) {
  const available=scopeCandidates(snap.segments);
  if (!mixedReviewScope(available) || (!force && storedScope())) return run();
  const pick=async scope=>{
    const key=jobPreferenceKey('reviewScope');
    if (key) localStorage.setItem(key,scope);
    setQuestion(null);
    return run();
  };
  setQuestion({title:'Which segments should I review?',detail:'This job has both confirmed and unconfirmed targets.',
    actions:[{label:'Review unconfirmed ('+available.filter(r=>!r.confirmed).length+')',primary:true,run:()=>pick('open')},
      {label:'Review all ('+available.length+')',run:()=>pick('all')}]});
}
function draftStatus(view) {
  const ids=view.pendingIds;
  return ids?.length ? 'Waiting for Phrase to save '+ids.map(id=>'#'+id).join(', ')+'.' :
    'Waiting for Phrase to identify or save the active draft.';
}
function reviewableTargets() {
  const confirmed=includeConfirmedRows();
  return scopeCandidates(snap.segments).filter(row=>!row.confirmed || confirmed || row.readOnly===true || selected.has(row.id));
}

const canApplyProposal=edit=>!proposalIssue(edit);

function canWritePhrase() {
  return !managed || account.deadline()>Date.now() && /^[a-f0-9]{32}$/.test(backendConnection?.consentId || '');
}

function changeKey(id='') {
  if (!canWritePhrase() || !snap?.nativePhrase || !snap.jobId) return null;
  const accountId=managed?backendConnection.consentId:'local';
  return `catbridge.changes:${accountId}:${encodeURIComponent(snap.jobId)}:${id}`;
}

function readChange(key) {
  const raw=localStorage.getItem(key);
  if (!raw) return null;
  const entry=JSON.parse(raw);
  if (typeof entry?.original?.target!=='string' || !entry.last || !key.endsWith(':'+entry.original.id)) {
    throw Error('The saved original could not be read.');
  }
  const live=snap?.segments.find(r=>r.id===entry.original.id);
  if (!entry.original.nativeId && live?.nativeId && !live.tagged && !entry.original.tagged &&
      live.source===entry.original.source && live.position===entry.original.position) {
    for (const field of ['original','last']) entry[field]={...live,...entry[field],nativeId:live.nativeId};
  }
  return entry;
}

function rememberOriginal(row,target,confirmed=row.confirmed,related=null,explanation=null) {
  const key=changeKey(row.id);
  if (!key) throw Error('Sign in to CAT Bridge before applying a Phrase edit.');
  const previous=readChange(key);
  if (previous && (previous.original.source!==row.source || previous.original.position!==row.position)) {
    throw Error('The saved original belongs to a different segment.');
  }
  // Keep the original available even if the browser closes after a write and before readback.
  const original=previous?.original??row;
  const record={original,last:row,pending:target,pendingConfirmed:confirmed,related:related||previous?.related,
    explanation:explanation||previous?.explanation};
  localStorage.setItem(key,JSON.stringify(record));
  return {key,record,previous};
}

function commitHistory(saved,row) {
  localStorage.setItem(saved.key,JSON.stringify({original:saved.record.original,last:row,related:saved.record.related,explanation:saved.record.explanation}));
}

function withJobLock(action) {
  const name=changeKey();
  if (!name) throw Error('Sign in before editing this job.');
  if (!navigator.locks) return action();
  return navigator.locks.request(name,{ifAvailable:true},lock=>{
    if (!lock) throw Error('This job is being edited in another CAT Bridge panel.');
    return action();
  });
}

function phraseMutation(before,target,confirmed,perform,explanation=null,repetitionOf=null) {
  return withJobLock(()=>writeAndObserve(before,target,confirmed,perform,explanation,repetitionOf));
}

async function writeAndObserve(before,target,confirmed,perform,explanation,repetitionOf) {
  const attached=tab, rev=revision;
  const ensureCurrent=()=>{if(tab!==attached||revision!==rev)throw Error('The review was stopped or the job changed.');};
  const current=await rpc(before.nativeId?'row':'reveal',{id:before.id,position:before.position});
  ensureCurrent();
  if (!C.same(current,before)) {
    const expected={...C.expectedTarget(before,target),confirmed};
    const recorded=readChange(changeKey(before.id));
    if (recorded && C.same(current,expected) && C.same(current,recorded.last)) return current;
    throw Error('The Phrase segment changed since it was reviewed.');
  }
  const group=readChange(changeKey(before.id))?.related || repetitionOf || before.id;
  const matches=before.nativeId ? C.repetitionPeers(before,snap.segments) : snap.segments.filter(row=>row.id!==before.id && row.source===before.source
    && JSON.stringify(row.sourceTags)===JSON.stringify(before.sourceTags));
  const repeatRows=[];
  for (const match of matches) {
    ensureCurrent();
    const row=await rpc(match.nativeId?'row':'reveal',{id:match.id,position:match.position});
    ensureCurrent();
    if (!C.same(match,row)) throw Error('A repeated segment changed. Refresh the editor before continuing.');
    repeatRows.push(row);
  }
  ensureCurrent();
  const visible=await rpc('reveal',{id:before.id,position:before.position,highlight:true,viewSignature:snap.viewSignature});
  ensureCurrent();
  if (!C.same(before,visible)) throw Error('The visible target changed. Refresh review before applying.');
  const repeats=repeatRows.map(row=>({row,saved:rememberOriginal(row,target,confirmed,row.id===group?null:group,explanation)}));
  const saved=rememberOriginal(before,target,confirmed,before.id===group?null:group,explanation);
  try {
    const after=await perform();
    ensureCurrent();
    commitHistory(saved,after);
    return after;
  } finally {
    for (const item of repeats) {
      ensureCurrent();
      const observed=await rpc(item.row.nativeId?'row':'reveal',{id:item.row.id,position:item.row.position});
      ensureCurrent();
      if (C.same(observed,item.row)) {
        if (item.saved.previous) localStorage.setItem(item.saved.key,JSON.stringify(item.saved.previous));
        else localStorage.removeItem(item.saved.key);
      } else {
        const expected={...C.expectedTarget(item.row,target),confirmed:observed.confirmed};
        if (!C.same(expected,observed)) throw Error('A repetition changed independently. Review segment #'+observed.id+' in Phrase.');
        commitHistory(item.saved,observed);
        if (observed.confirmed && observed.target===target) {
          reviewRun?.ready.delete(observed.id);
          proposals=proposals.filter(edit=>edit.id!==observed.id || edit.target!==target);
          selectedProposals.delete(observed.id);
          appliedTargets.delete(observed.id);
        } else if (observed.target===target) {
          const index=proposals.findIndex(edit=>edit.id===observed.id && edit.target===observed.target);
          if (index>=0) proposals.splice(index,1);
          reviewRun?.ready.set(observed.id,observed);
          appliedTargets.set(observed.id,observed);
        }
        snap.segments=snap.segments.map(row=>row.id===observed.id?observed:row);
      }
    }
  }
}

async function restoreOriginal(key) {
  const entry=readChange(key);
  if (!entry) throw Error('This saved original has already been removed.');
  const attached=tab;
  const rev=revision;
  const group=entry.related||entry.original.id;
  const prefix=changeKey();
  const records=Object.keys(localStorage).filter(name=>name.startsWith(prefix)).map(name=>({key:name,record:readChange(name)}))
    .filter(({record})=>record && (record.original.id===group || record.related===group))
    // Restore the propagating row first so each repetition can recover its own original afterwards.
    .sort((a,b)=>Number(a.record.original.id!==group)-Number(b.record.original.id!==group)
      || a.record.original.position-b.record.original.position);
  const liveJob=()=>attached===tab && rev===revision && changeKey()===prefix;
  const get=async original=>{
    if (!liveJob()) throw Error('The attached job changed.');
    const row=await rpc(original.nativeId?'row':'reveal',{id:original.id,position:original.position});
    if (!liveJob() || row.source!==original.source || row.position!==original.position
        || JSON.stringify(row.sourceTags)!==JSON.stringify(original.sourceTags)) throw Error('The saved original no longer matches this row.');
    return row;
  };
  const changed=[];
  for (const item of records) {
    const {original,last,pending,pendingConfirmed}=item.record;
    item.current=await get(original);
    const matchesPending=pending!==undefined && C.same(item.current,{...C.expectedTarget(last,pending),confirmed:pendingConfirmed});
    if (!C.same(item.current,original) && !C.same(item.current,last) && !matchesPending) changed.push(item);
  }
  const restore=()=>withJobLock(async()=>{
    for (const item of records) {
      if (!C.same(await get(item.record.original),item.current)) throw Error('The target changed after the restore preview.');
    }
    setQuestion(null);
    const restoredTargets=new Set();
    for (const {record,current} of records) {
      const row=await get(record.original);
      if (C.same(row,record.original)) continue;
      if (!C.same(row,current)) {
        const propagated=restoredTargets.has(row.target) && typeof row.confirmed==='boolean' &&
          C.same(row,{...C.expectedTarget(current,row.target),confirmed:row.confirmed});
        if (!propagated) throw Error('A repeated target changed during restore.');
      }
      const peers=[];
      for (const other of records) {
        if (row.nativeId && other.record.original.id!==row.id) peers.push(await get(other.record.original));
      }
      await rpc('restoreTarget',{before:row,text:record.original.target,confirmed:record.original.confirmed,peers});
      restoredTargets.add(record.original.target);
    }
    for (const item of records) {
      if (!C.same(await get(item.record.original),item.record.original)) {
        throw Error('Phrase did not preserve every original. The history is available for inspection.');
      }
    }
    for (const item of records) {
      const original=item.record.original;
      localStorage.removeItem(item.key);
      decisionCache.delete(original.id);
      appliedTargets.delete(original.id);
      selectedProposals.delete(original.id);
      proposals=proposals.filter(edit=>edit.id!==original.id);
      snap.segments=snap.segments.map(row=>row.id===original.id?original:row);
    }
    reviewRun=null;
    setQuestion(null);
    render();
    toggle('chat');event('Restored the original target and confirmation state for '+records.map(item=>'#'+item.record.original.id).join(', ')+'.');
  });
  if (!changed.length) return restore();
  setQuestion({
    title:'Restore over later changes?',
    detail:changed.map(({current,record})=>'Segment #'+current.id+' · '+(current.confirmed?'confirmed':'open')+'\nCurrent in Phrase\n'+current.target+'\nOriginal\n'+record.original.target).join('\n\n'),
    actions:[{label:'Restore original',primary:true,run:restore}],
  });
}

function renderChangeHistory() {
  const prefix=changeKey();
  if (!prefix) return null;
  const keys=Object.keys(localStorage).filter(key=>key.startsWith(prefix));
  if (!keys.length) return null;
  const details=node('details',undefined,'segcard');
  details.id='changeHistory';
  details.open=$('changeHistory')?.open??historyExpanded;
  details.ontoggle=()=>{if(details.isConnected)historyExpanded=details.open;};
  details.append(node('summary','Changes in this job'), node('p','Restore recovers the target and its confirmation state in this job. An entry already saved to a writable Phrase TM may remain there.','sub'));
  for (const key of keys) {
    let entry;
    try { entry=readChange(key); } catch { continue; }
    if (!entry) continue;
    const line=node('div',undefined,'jobline');
    line.append(button('Segment #'+entry.original.id+(entry.related?' · repetition of #'+entry.related:''),()=>rpc('reveal',{id:entry.original.id,highlight:true})),
      button('Restore original',()=>restoreOriginal(key)));
    details.append(line);
    const diff=node('details');
    diff.append(node('summary','Compare targets'),node('p','Original · '+(entry.original.confirmed?'confirmed':'unconfirmed')+' · '+(entry.original.target||'(empty)')),
      node('p','Last recorded · '+(entry.last.confirmed?'confirmed':'unconfirmed')+' · '+(entry.last.target||'(empty)')));
    diff.append(button('Show in Phrase',()=>rpc('reveal',{id:entry.original.id,position:entry.original.position})));
    if (entry.explanation) {
      const why=renderProposalReason({id:entry.original.id,...entry.explanation});
      why.querySelector('.original-suggestion').hidden=entry.explanation.originalTarget===entry.last.target;
      diff.append(why);
    }
    details.append(diff);
  }
  details.append(button('Clear history',()=>setQuestion({
    title:'Clear the saved originals for this job?',
    detail:'This removes the copies used by Restore original.',
    actions:[{label:'Clear history',primary:true,run:()=>{
      if (changeKey()!==prefix) return;
      for (const key of Object.keys(localStorage)) if (key.startsWith(prefix)) localStorage.removeItem(key);
      setQuestion(null);
      showProposals();
      event('Change history cleared for this job.');
    }}],
  })));
  return details;
}

const separateRepetitions=new Set();
function reviewedRepetitions(edit) {
  if (!edit.before?.nativeId || edit.qaReview || edit.decision!=='edit' || separateRepetitions.has(edit.id) ||
      $('repetitionMode').value==='individual' || typeof snap?.repetitionSettings?.autoPropagateRepetitions!=='boolean') return [];
  const records=currentDiscovery()?.records || [];
  const evidenceShape=row=>{
    const record=records.find(r=>r.id===row.id);
    return JSON.stringify([row.context,row.notes,record?.checked,record?.note,
      record?.matches?.filter(m=>['TB','NT'].includes(m.type))]);
  };
  return C.repetitionPeers(edit.before,snap.segments).filter(peer=>{
    if (peer.readOnly!==false || peer.locked!==false || peer.confirmed || reviewRun?.openCommentRows?.has(peer.id) || separateRepetitions.has(peer.id) ||
        peer.source!==edit.before.source || evidenceShape(peer)!==evidenceShape(edit.before)) return false;
    const proposal=proposals.find(p=>p.id===peer.id);
    if (proposal) return proposal.decision==='edit' && !proposal.qaReview && !proposalIssue(proposal) &&
      C.same(peer,proposal.before) && proposal.target===edit.target;
    return peer.target===edit.target && C.same(peer,reviewRun?.ready.get(peer.id));
  });
}
function proposalCards() {
  const hidden=new Set();
  return proposals.filter(edit=>{
    if (hidden.has(edit.id)) return false;
    for (const other of reviewedRepetitions(edit)) hidden.add(other.id);
    return true;
  });
}
function propagationPlan(before,scope,target=before.target) {
  if (!before.nativeId || snap.repetitionSettings?.autoPropagateRepetitions===false) return [];
  const peers=C.repetitionPeers(before,snap.segments);
  if ((before.repetition || before.firstRepetition || before.repetitionGroup!=null) &&
      (snap.coverage!=='view' || snap.segments.length!==snap.jobTotal))
    throw Error('Show the whole job before confirming a Phrase repetition.');
  for (const row of peers) {
    const alreadyAgrees=row.confirmed===true && row.target===target;
    if ((!alreadyAgrees && (!scope.has(row.id) || !C.phraseReviewable(row) || reviewRun?.openCommentRows?.has(row.id) || row.unresolvedComments>0)) ||
        row.locked!==false || row.readOnly!==false || row.source!==before.source ||
        row.context!==before.context || JSON.stringify(row.notes)!==JSON.stringify(before.notes))
      throw Error('Phrase may also change segment '+row.id+'. Review the repetitions together, or apply as draft.');
  }
  return peers.map(row=>({id:row.id,nativeId:row.nativeId,source:row.source,target:row.target,confirmed:row.confirmed,locked:row.locked}));
}
$('repetitionMode').value=localStorage.getItem('catbridge.repetitionMode')==='individual'?'individual':'group';
$('repetitionMode').onchange=()=>{
  localStorage.setItem('catbridge.repetitionMode',$('repetitionMode').value);
  proposalIndex=0;
  showProposals();
};
function showProposals() {
  const root=$('proposals');
  const changes=renderChangeHistory();
  $('reviewHistory').replaceChildren(...(changes ? [changes] : [node('h2','Changes in this job'),node('p','No changes recorded for this job.','sub')]));
  root.replaceChildren();
  renderTasks();
  if (snap?.nativePhrase && (proposals.length || reviewRun?.needsRefresh)) {
    const heading=node('div',undefined,'proposal-heading');
    const refresh=button('Refresh review',()=>refreshSuggestions(true));
    refresh.id='refreshSuggestions';
    refresh.title='Reread the saved Phrase targets and prepare fresh suggestions';
    refresh.disabled=busy;
    heading.append(node('h2','Proposed edits'),refresh);
    root.append(heading);
  }
  const extra=node('div');
  if (snap?.nativePhrase && canWritePhrase() && appliedTargets.size && !applying && !reviewRun?.baseline && reviewRun?.mode!=='batch') {
    const confirmApplied=button('Confirm applied edits ('+appliedTargets.size+')',()=>reviewPhraseConfirmation([...appliedTargets.values()]));
    confirmApplied.id='confirmAppliedEdits';
    extra.append(confirmApplied);
  }
  if (pendingQAIssue && !proposals.length) {
    const warning=pendingQAIssue;
    extra.append(button('Go to warning in Phrase',()=>goToWarning(warning)));
  }
  if (!proposals.length) {
    if (!question?.segment && !question?.qaEdit) clearSuggestionHighlight();
    root.append(extra);
    return;
  }
  $('linguistIntro').hidden=true;

  const cards=proposalCards();
  if (proposalIndex>=cards.length) proposalIndex=0;
  const actions=node('div',undefined,'toolbar');
  const views=node('div',undefined,'proposal-views');
  if (cards.length>1 || viewAllProposals) {
    const changeView=button(viewAllProposals?'View one at a time':'View all ('+cards.length+')',()=>{
      viewAllProposals=!viewAllProposals;
      showProposals();
      $('conversation').scrollTop=0;
    });
    changeView.id='proposalView';
    views.append(changeView);
  }
  let updateBatch=()=>{};
  if (viewAllProposals) {
    const available=()=>cards.filter(canApplyProposal);
    const selectedEdits=()=>available().filter(edit=>selectedProposals.has(edit.id));
    const applyAll=button('',()=>applyReviewEdits(available()),'primary');
    applyAll.id='applyAll';
    const applySelected=button('',()=>applyReviewEdits(selectedEdits()));
    applySelected.id='applySelected';
    updateBatch=()=>{
      const count=available().length;
      const checked=selectedEdits().length;
      const suffix=snap.nativePhrase?' & confirm':'';
      text(applyAll,`Apply all${suffix} (${count})`);
      text(applySelected,`Apply selected${suffix} (${checked})`);
      applyAll.disabled=applying||!count;
      applySelected.disabled=applying||!checked;
    };
    actions.append(applyAll,applySelected);
  }
  if (!snap.nativePhrase) root.append(node('h2','Proposed edits'));
  if (viewAllProposals) root.append(actions);
  const visible=viewAllProposals?cards:[cards[proposalIndex]];
  for (const edit of visible) root.append(renderProposal(edit,updateBatch,cards.length));
  root.append(views,extra);
  updateBatch();
  if (!busy) queueMicrotask(revealCurrentSuggestion);
}

function appendWarningControls(parent,edit) {
  const run=reviewRun;
  for (const action of warningActions(run,edit)) {
    const control=button(action.label,action.run,edit.decision==='exception' && action.label==='Ignore'?'primary':undefined);
    control.disabled=Boolean(action.disabled);
    if (control.disabled) control.title=action.reason;
    parent.append(control);
  }
  parent.append(button('Skip',()=>skipFinding(run,edit)));
}

function renderProposal(edit,updateBatch,count) {
  const card=node('div',undefined,'proposal');
  card.dataset.segment=edit.id;
  if (snap.nativePhrase) {
    const follow=()=>{
      if (busy || applying || !proposals.includes(edit)) return;
      if (viewAllProposals) proposalIndex=proposalCards().indexOf(edit);
      void followSuggestion(edit);
    };
    card.addEventListener('focusin',follow);
    card.addEventListener('click',follow,true);
  }
  if (edit.needsReferenceCheck) {
    card.append(node('strong','Segment '+edit.id),node('p',edit.target,'new'),
      node('p','References changed. Recheck before applying this suggestion.','sub'),
      button('Recheck with references',async()=>{
        await validateChatContext();
        const run=newReview('each');
        if (!previewTask()) throw Error('This job is no longer available for review.');
        if (edit.qaReview) return runPhraseQA(undefined,run);
        const first=snap.segments.find(row=>row.id===edit.id);
        if (snap.viewSignature!==edit.recheck.view) throw Error('The Phrase view changed. Start a new preview.');
        const remaining=snap.segments.filter(row=>edit.recheck.ids.has(row.id) && row.id!==edit.id && draftable(row));
        if (first && draftable(first)) remaining.unshift(first);
        return startJobReview(edit.recheck.instruction || previewTask().instruction,remaining,null,run);
      },'primary'));
    return card;
  }
  if (edit.decision==='exception') {
    card.append(node('strong','Project exception · segment '+edit.id),renderProposalReason(edit));
    appendWarningControls(card,edit);
    card.append(button('Show in Phrase',()=>goToWarning(edit.qaIssue)));
    return card;
  }
  let checkbox;
  const meta=node('div',undefined,'proposal-meta');
  if (viewAllProposals) {
    const pick=document.createElement('label');
    pick.className='check';
    checkbox=document.createElement('input');
    checkbox.type='checkbox';
    checkbox.checked=selectedProposals.has(edit.id);
    checkbox.onchange=()=>{
      if (checkbox.checked) selectedProposals.add(edit.id);
      else selectedProposals.delete(edit.id);
      updateBatch();
    };
    pick.append(checkbox,node('strong','Segment '+edit.id));
    meta.append(pick);
  } else {
    if (snap.nativePhrase) {
      const link=node('button','Segment '+edit.id+' ↗','segment-link');
      link.title='Show segment '+edit.id+' in Phrase';
      meta.append(link);
    } else meta.append(node('strong','Segment '+edit.id));
    if (edit.before.confirmed===true) meta.append(node('span','Confirmed','sub'));
    meta.append(node('span',(proposalIndex+1)+' of '+count,'sub'));
  }
  card.append(meta);
  const others=reviewedRepetitions(edit);
  if (others.length) {
    const group=node('details');
    group.append(node('summary','Also appears in segments '+others.map(p=>p.id).join(', ')),
      node('p',snap.repetitionSettings?.autoPropagateRepetitions?'Phrase can copy this target when you confirm. CAT Bridge checks each occurrence.':'Automatic propagation is off. CAT Bridge will apply and verify the agreed text in each listed segment.','sub'),
      button('Review separately',()=>{ for (const item of [edit,...others]) separateRepetitions.add(item.id);showProposals(); }));
    card.append(group);
  }
  const input=node('textarea',undefined,'new');
  input.id='proposalTarget'+edit.id;
  input.rows=2;
  input.maxLength=20000;
  input.lang=snap.targetLang??'';
  input.value=edit.target;
  input.disabled=applying;
  const label=node('label','Proposed target');
  label.htmlFor=input.id;
  const issue=node('p',undefined,'edit-error');
  issue.setAttribute('role','status');
  const apply=button(edit.qaReview?'Apply fix & confirm':others.length?'Apply & confirm · '+(others.length+1)+' occurrences':snap.nativePhrase?'Apply & confirm':viewAllProposals||proposals.length===1?'Apply':'Apply & next',
    ()=>applyReviewEdits([edit]),'primary');
  if (!viewAllProposals) apply.id='applySuggestion';
  const actions=node('div',undefined,'toolbar proposal-actions');
  actions.append(apply);
  let draftButton,options;
  if (snap.nativePhrase) {
    if (edit.qaIssue && reviewRun) appendWarningControls(actions,edit);
    options=node('details',undefined,'edit-options');
    draftButton=button('Apply as draft',()=>applyReviewDraft(edit));
    options.append(node('summary','More'),draftButton);
    const originalKey=changeKey(edit.id);
    if (originalKey && localStorage.getItem(originalKey)) options.append(button('Restore original',()=>restoreOriginal(originalKey)));
    if (!edit.qaReview && C.phraseConfirmable(edit.before,snap.jobStatus)) {
      options.append(button('Keep & confirm',()=>keepReviewTarget(edit)));
    }
    if (!edit.qaIssue) options.append(button('Leave open',()=>leaveReviewOpen(edit)));
    if (edit.qaIssue) actions.append(button('Show in Phrase',()=>goToWarning(edit.qaIssue)));
  }
  if (!edit.qaIssue && !viewAllProposals && (snap.nativePhrase || count>1)) {
    const skip=button('Skip',()=>{
      if (count===1) return leaveReviewOpen(edit);
      proposalIndex=(proposalIndex+1)%proposalCards().length;
      showProposals();
    });
    skip.id='skipSuggestion';
    actions.append(skip);
  }
  if (options && !edit.qaIssue) actions.append(options);
  function update() {
    const keep=edit.decision==='keep' && edit.target===edit.before.target;
    const problem=(keep?'':proposalIssue(edit)) || edit.navigationProblem;
    text(issue,problem);
    issue.hidden=!problem || (snap?.unsaved>0 && problem===draftStatus(snap));
    why.querySelector('.original-suggestion').hidden=edit.target===edit.originalTarget;
    if (snap?.nativePhrase && !edit.qaReview) {
      const count=reviewedRepetitions(edit).length+1;
      text(apply,count>1?'Apply & confirm · '+count+' occurrences':'Apply & confirm');
    }
    apply.hidden=keep;
    apply.disabled=busy||applying||Boolean(problem)||keep||
      Boolean(snap?.nativePhrase && !viewAllProposals && verifiedSuggestion!==edit);
    if (draftButton) draftButton.disabled=apply.disabled;
    if (checkbox) checkbox.disabled=apply.disabled;
    updateBatch();
  }
  input.oninput=()=>{
    edit.target=input.value;
    update();
  };
  const context=node('details',undefined,'segment-context');
  if (!edit.qaReview) {
    const container=snap.nativePhrase?context:card;
    if (container===context) context.append(node('summary','Source and current target'));
    container.append(node('span','Source','sub'),formattedText(edit.before.source,edit.before.sourceTags),
      node('span','Current target','sub'),formattedText(edit.before.target,edit.before.targetTags,'old'));
  }
  card.append(label,input);
  const why=renderProposalReason(edit);
  const saved=savedProposalDrafts.get(edit.id);
  if (saved && saved.target!==edit.target && C.same(edit.before,saved.before)) {
    const restore=button('Use my earlier draft',()=>{
      input.value=saved.target;
      input.oninput();
      savedProposalDrafts.delete(edit.id);
      restore.remove();
    });
    card.append(restore);
  }
  card.append(why);
  card.append(issue,actions);
  if (!edit.qaReview && snap.nativePhrase) card.append(context);
  updateProposalControls.set(edit,update);
  update();
  return card;
}

function revealCurrentSuggestion() {
  if (busy || applying || !snap?.nativePhrase || activeTool!=='chat' || referencePrompt) return;
  const edit=question ? question.qaEdit || question.segment : proposalCards()[proposalIndex];
  if (!edit || edit===lastRevealedSuggestion) return;
  if (!question && !viewAllProposals) $('conversation').scrollTop=0;
  void followSuggestion(edit);
}

function clearSuggestionHighlight() {
  const last=lastRevealedSuggestion;
  lastRevealedSuggestion=verifiedSuggestion=null;
  if (last && tab) {
    chrome.tabs.sendMessage(tab.id,{cat:true,op:'clearReveal',jobId:tab.jobId,id:last.id},tab.target).catch(()=>{});
  }
}
window.addEventListener('pagehide',clearSuggestionHighlight);

function followSuggestion(edit) {
  if (!edit?.before || !snap?.nativePhrase || activeTool!=='chat') return;
  if (suggestionNavigation && navigationTarget===edit && lastRevealedSuggestion===edit) return suggestionNavigation;
  const owner=tab, version=revision, view=snap.viewSignature, previous=suggestionNavigation;
  lastRevealedSuggestion=navigationTarget=edit;
  const relevant=()=>owner===tab && version===revision && lastRevealedSuggestion===edit && activeTool==='chat' &&
    (question ? question.qaEdit===edit || question.segment===edit : proposals.includes(edit));
  const next=async()=>{
    let timer;
    try {
      if (previous) await previous;
      if (!relevant()) return;
      timer=setTimeout(()=>{if (relevant()) {locatingSegment=edit;renderActivity();}},180);
      const row=await rpc('reveal',{id:edit.id,position:edit.before.position,highlight:true,viewSignature:view,qaIssue:edit.qaIssue});
      if (!relevant()) return;
      if (!C.same(edit.before,row)) throw Error('This segment changed in Phrase. Refresh review before applying.');
      verifiedSuggestion=edit;
      if (edit.navigationProblem) event('Segment '+edit.id+' is visible in Phrase.','ready');
      delete edit.navigationProblem;
    } catch (error) {
      if (!relevant()) return;
      verifiedSuggestion=null;
      edit.navigationProblem='Could not show segment '+edit.id+'. '+error.message;
      event(edit.navigationProblem,'waiting');
    } finally {
      clearTimeout(timer);
      if (locatingSegment===edit) {locatingSegment=null;renderActivity();}
      if (relevant()) updateProposalControls.get(edit)?.();
    }
  };
  const navigation=next();
  suggestionNavigation=navigation;
  navigation.finally(()=>{
    if (suggestionNavigation===navigation) { suggestionNavigation=null;navigationTarget=null; }
  });
  return navigation;
}

function renderProposalReason(edit) {
  const why=node('details',undefined,'proposal-reason');
  why.open=Boolean(edit.reasonOpen);
  why.ontoggle=()=>{edit.reasonOpen=why.open;};
  const original=node('p','Original suggestion · '+edit.originalTarget,'sub original-suggestion');
  original.hidden=edit.decision==='exception';
  why.append(node('summary','Why'),original,node('p',edit.reason));
  const labels={source:'Source',target:'Current target',reference:'Submitted reference',
    qa:'Phrase QA',workflow:'Workflow guide',cat:'CAT pane',comment:'Phrase comment'};
  for (const citation of edit.evidence??[]) {
    const resource=citation?.kind==='cat' && matchLabels[citation.resource];
    const label=resource ? 'Phrase '+resource.toLowerCase()
      : citation?.kind==='reference' && typeof citation.title==='string' ? citation.title : labels[citation?.kind];
    if (!label || typeof citation.excerpt!=='string') continue;
    const provenance=[citation.name,citation.status,citation.resource==='TM' && citation.score ? citation.score+'%' : ''].filter(Boolean).join(' · ');
    const location=resource ? (provenance?' · '+provenance:'')+' · segment #'+edit.id : citation.kind==='reference'&&citation.line?' · line '+citation.line:'';
    const url=globalThis.CATReferences.sourceUrl(citation.url||sourcePanel.sourceUrl(citation.sourceId)||'');
    if (url) {
      const link=node('a',label+location,'evidence-link');
      link.href=url.href;link.target='_blank';link.rel='noopener noreferrer';
      why.append(link);
    } else why.append(node('p',label+location,'sub'));
    why.append(node('blockquote',citation.excerpt));
  }
  return why;
}

async function applyProposals(batch,asDraft=false) {
  if (!batch.length) throw Error('Choose a proposed edit to apply.');
  if (snap?.nativePhrase && !canWritePhrase()) throw Error('Sign in before applying Phrase edits.');
  const attached=tab;
  const rev=revision;
  const written=[];
  const qaReview=batch.find(edit=>edit.qaReview)?.qaReview;
  const approvedByTarget=repetitionApprovals(batch);
  if (qaReview && (await rpc('snapshot')).viewSignature!==qaReview.baseline.view) {
    throw Error('The Phrase view changed. Run QA again before applying this fix.');
  }
  let confirmed=0;
  let issue='';
  applying=true;
  showProposals();
  try {
    for (const edit of batch) {
      if (revision!==rev || tab!==attached) break;
      event('Applying and checking segment #'+edit.id+'…');
      try {
        if (!asDraft && edit.before.nativeId) {
          propagationPlan(edit.before,new Set([...approvedByTarget].filter(([,target])=>target===edit.target).map(([id])=>id)),edit.target);
        }
        const update=()=>(edit.qaReview || edit.proofread) && edit.before.confirmed
          ? rpc('restoreTarget',{before:edit.before,text:edit.target,confirmed:false})
          : rpc('update',{before:edit.before,text:edit.target});
        const explanation={reason:edit.reason,originalTarget:edit.originalTarget,
          evidence:(edit.evidence||[]).map(item=>({...item,url:item.url||sourcePanel.sourceUrl(item.sourceId)}))};
        const row=snap.nativePhrase?await phraseMutation(edit.before,edit.target,false,update,explanation,edit.repetitionOf):await update();
        if (tab!==attached) return;
        const expected={...C.expectedTarget(edit.before,snap.demo?edit.target.trim():edit.target),confirmed:false};
        if (!C.same(expected,row)) {
          throw Error('The editor response did not confirm the requested target. Inspect the row before retrying.');
        }
        snap.segments=snap.segments.map(item=>item.id===row.id?row:item);
        if (snap.nativePhrase) {
          if (qaReview) appliedTargets.delete(row.id);
          else appliedTargets.set(row.id,row);
        }
        proposals=proposals.filter(p=>p!==edit);
        selectedProposals.delete(edit.id);
        written.push(row);
      } catch (error) {
        if (tab!==attached) return;
        if (revision!==rev && error.message==='Stopped before applying this target.') break;
        edit.error=error.message||String(error);
        selectedProposals.delete(edit.id);
        issue='Stopped at segment #'+edit.id+'. '+edit.error;
        break;
      }
    }
    if (snap?.nativePhrase && written.length && tab===attached && rev===revision) {
      let ready=written;
      if (qaReview) {
        try {
          const check=await verifyQAFixes(qaReview,written);
          ready=check.safe;
          if (reviewRun && reviewCurrent(reviewRun) && !asDraft) {
            for (const row of written) if (!ready.some(s=>s.id===row.id)) reviewRun.qaDrafts.set(row.id,row);
          }
          if (check.reason) event(check.reason);
        } catch (error) {
          ready=[];
          issue=[issue,error.message].filter(Boolean).join(' ');
        }
        if (tab===attached && rev===revision) {
          for (const row of ready) appliedTargets.set(row.id,row);
        }
      }
      if (!asDraft && ready.length && tab===attached && rev===revision) {
        const result=await confirmPhraseSegments(ready,attached,rev,false,approvedByTarget);
        confirmed=result?.verified??0;
        if (result?.problem) issue=[issue,result.problem].filter(Boolean).join(' ');
      }
    }
  } finally {
    applying=false;
    if (tab===attached) render();
  }
  if (tab!==attached) return;
  const result='Verified '+written.length+' of '+batch.length+' requested edits in the editor.'
    +(snap.nativePhrase&&!asDraft?` Confirmed ${confirmed} of ${written.length} written targets.`:'');
  const message=issue && !written.length ? issue : result+(issue?' '+issue:revision!==rev?' Batch stopped.':'');
  event(message,issue || revision!==rev?'waiting':'ready');
  return {verified:written.length,ids:written.map(row=>row.id),confirmed,issue,stopped:revision!==rev};
}
async function confirmDemo() {
  if (!snap?.demo) throw Error('Select segments in the Phrase job to confirm them.');
  await refresh();
  const rows=(selected.size?chosen():snap.segments).filter(row=>eligible(row)&&row.target.trim());
  if (!rows.length) {
    event('No eligible mounted segments.');
    return;
  }
  if (!window.confirm(`Confirm ${rows.length} synthetic segments? This clears demo filters for verification.`)) return;
  const rev=revision;
  await rpc('filter',{clear:true});
  let confirmed=0;
  for (const before of rows) {
    if (rev!==revision) break;
    await rpc('confirm',{before});
    confirmed++;
  }
  await refresh();
  event(`Verified ${confirmed} demo segment confirmations.`);
  bubble('assistant',`Confirmed ${confirmed} eligible demo segments.`);
}

function reviewSelected() {
  if (snap?.demo) return confirmDemo();
  const rows=chosen();
  if (rows.length!==selected.size) throw Error('Some selected segments are outside the current results. Scan or adjust the selection.');
  return reviewPhraseConfirmation(rows);
}

function reviewPhraseConfirmation(rows,onVerified) {
  if (!snap?.nativePhrase || !rows.every(row=>C.phraseConfirmable(row,snap.jobStatus))) throw Error('Confirming requires writable, unlocked targets in this Phrase job.');
  if (!canWritePhrase()) throw Error('Sign in before confirming Phrase segments.');
  if (!rows.length) throw Error('Choose segments under More → Segment list, or apply an edit first.');
  const unavailable=rows.find(row=>!C.phraseConfirmable(row,snap.jobStatus));
  if (unavailable) throw Error('Choose an unlocked, unconfirmed target for segment #'+unavailable.id+'.');
  const attached=tab;
  const rev=revision;
  const names=rows.slice(0,8).map(row=>'#'+row.id).join(', ');
  const extra=rows.length>8?' and '+(rows.length-8)+' more':'';
  setQuestion({
    title:`Confirm ${rows.length} Phrase ${rows.length===1?'segment':'segments'}?`,
    detail:`Segments ${names}${extra}. Phrase applies the project’s translation memory and repetition settings.`,
    actions:[{label:'Confirm segments',primary:true,run:async()=>{
      const result=await confirmPhraseSegments(rows,attached,rev);
      if (result) onVerified?.(result.report);
    }}],
  });
}

async function confirmPhraseSegments(rows,attached,rev,announce=true,authorized=new Map(rows.map(row=>[row.id,row.target]))) {
  if (tab!==attached || revision!==rev) return;
  setQuestion(null);
  let verified=0;
  let problem='';
  for (const before of rows) {
    if (tab!==attached || revision!==rev) break;
    event('Confirming segment #'+before.id+'…');
    try {
      const live=snap.segments.find(row=>row.id===before.id);
      if (live?.confirmed && C.same({...before,confirmed:true},live)) {verified++;continue;}
      const scope=new Set([...authorized].filter(([,target])=>target===before.target).map(([id])=>id));
      const peers=propagationPlan(before,scope);
      const after=await phraseMutation(before,before.target,true,()=>rpc('confirm',{before,peers}));
      if (tab!==attached) return;
      if (!C.same({...before,confirmed:true},after) || after.position!==before.position) {
        throw Error('The editor response did not verify the confirmation. Inspect the segment in Phrase.');
      }
      snap.segments=snap.segments.map(item=>item.id===after.id?after:item);
      selected.delete(after.id);
      appliedTargets.delete(after.id);
      selectedProposals.delete(after.id);
      proposals=proposals.filter(edit=>edit.id!==after.id);
      verified++;
    } catch (error) {
      if (tab!==attached) return;
      if (revision!==rev && error.message==='Stopped before confirming this segment.') break;
      problem=' Stopped at segment #'+before.id+'. '+error.message;
      break;
    }
  }
  if (tab!==attached) return;
  const report=`Verified ${verified} of ${rows.length} segment confirmations.`
    +(problem || (revision!==rev?' Batch stopped.':''));
  if (announce) {
    render();
    event(report);
  }
  return {verified,problem:problem.trim(),report};
}
async function loadDemoQA(run) {
  if (run) event('Running QA in the editor…');
  const q=await rpc(run?'runQA':'qa');
  renderQA(q);
  toggle('qa');
  event(q.ready===false?'Run Phrase QA to load results.':'QA list loaded.');
  return q;
}
function renderQA(q) {
  const root=$('issues');
  root.replaceChildren();
  $('moreQA').hidden=!q.more;
  if(q.ready===false){text($('qaStatus'),'Run QA to load results.');return;}
  const count=q.listed>q.issues.length?`${q.issues.length} of ${q.listed}`:q.issues.length;
  text($('qaStatus'),`${count} listed issue(s)${q.more?' · More warnings available':q.done?' · All demo warnings loaded':''}`);
  for(const issue of q.issues){
    const card=node('div',undefined,'issuecard');
    card.append(node('strong',issue.id?'Segment '+issue.id:'Job'),node('p',issue.message));
    if(issue.ignored)card.append(node('p','Ignored in Phrase','muted'));
    if(snap?.demo){
      const nav=button('Go to issue',async()=>{const r=await rpc('qaClick',issue);renderQA(r);await refresh();selected=new Set([issue.id]);render();event('Navigated to demo issue.');});
      const ignore=button('Ignore…',async()=>{const reason=window.prompt('Why is this warning a false positive?');if(!reason)return;const r=await rpc('qaClick',{...issue,ignore:true,reason});renderQA(r);bubble('assistant',`Ignored demo warning on #${issue.id}. Justification: ${reason}`);event('QA ignore action applied.');});
      card.append(nav,ignore);
    }
    root.append(card);
  }
}

const warningKey=issue=>JSON.stringify([issue.id,issue.type??'',issue.message]);

async function goToWarning(expected,announce=true) {
  if ((await rpc('snapshot')).unsaved>0) throw Error('Finish your active edit in Phrase before opening the QA warning.');
  const current=(await rpc('qa')).issues.find(issue=>warningKey(issue)===warningKey(expected) && issue.ignored===expected.ignored);
  if (!current) throw Error('Phrase has refreshed the warnings. Run QA again to review the current results.');
  await rpc('qaClick',current);
  if (announce) event('Opened segment #'+current.id+' in Phrase.');
}

async function collectPhraseQA() {
  const attached=tab;
  const rev=revision;
  const start=await rpc('snapshot');
  if (attached!==tab || rev!==revision) throw Error('QA review stopped.');
  event('Running QA in Phrase…');
  let results=await rpc('runQA');
  while (results.more) {
    if (attached!==tab || rev!==revision) throw Error('QA review stopped.');
    const next=await rpc('qaMore');
    if (next.issues.length<=results.issues.length) throw Error('Phrase did not load the remaining warnings.');
    results=next;
  }
  const live=await rpc('snapshot');
  if (attached!==tab || rev!==revision) throw Error('QA review stopped.');
  if (!results.ready || results.issues.length!==results.listed || live.viewSignature!==start.viewSignature) {
    throw Error('Phrase did not return a complete QA scan for this view.');
  }
  return {...results,view:live.viewSignature};
}

async function verifyQAFixes(review,written) {
  const verified=await collectPhraseQA();
  if (review.baseline.view!==verified.view) throw Error('The Phrase view changed. Review the saved targets before confirming.');
  const previous=new Map();
  for (const warning of review.baseline.issues.filter(substantiveQA)) {
    const key=warningKey(warning);
    previous.set(key,(previous.get(key)??0)+1);
  }
  const open=verified.issues.filter(substantiveQA);
  const introduced=open.find(warning=>{
    const key=warningKey(warning);
    const count=previous.get(key)??0;
    previous.set(key,count-1);
    return !count;
  });
  const affected=new Set(written.map(row=>row.id));
  const blocking=open;
  const unresolved=blocking.find(warning=>affected.has(warning.id));
  pendingQAIssue=[introduced,unresolved].find(warning=>warning?.id)??null;
  review.baseline=verified;
  if (introduced) return {safe:[],reason:'Phrase found a new issue. Checking it before confirmation.'};
  const blocked=new Set(blocking.map(warning=>warning.id));
  return {safe:written.filter(row=>!blocked.has(row.id)),reason:unresolved?'Review the remaining warning in Phrase.':''};
}

async function runPhraseQA(onRead,existing) {
  qaRunning=true;
  if (existing && reviewCurrent(existing)) showStage(existing,'Checking Phrase QA…');
  updateWorkSurface();
  try { return await runAndReviewQA(onRead,existing); }
  finally { qaRunning=false; updateWorkSurface(); }
}
async function runAndReviewQA(onRead,existing) {
  if (snap?.demo) return loadDemoQA(true);
  if (!snap?.nativePhrase) throw Error('Attach the Phrase job before running QA.');
  const rev=revision;
  const qa=await collectPhraseQA();
  if(typeof onRead==='function')onRead('Ran native QA in Phrase.');
  if (revision!==rev) return;
  await validateChatContext();
  if (revision!==rev) return;
  if (snap.coverage==='mounted' && qa.issues.some(w=>w.id && !snap.segments.some(row=>row.id===w.id))) await scanView(false);
  if (revision!==rev) return;
  toggle('chat');
  if (!previewTask()) {
    event('Phrase QA finished. The findings are available in the editor.');
    return;
  }
  const run=existing || newReview($('editReviewMode').value);
  reviewRun=run;
  run.held.delete('editor');
  return finishHandoff(run,qa);
}

async function validateChatContext() {
  const captured=snap;
  if (!captured?.nativePhrase || captured.coverage === 'mounted') {
    await refresh();
    return;
  }
  const live=await rpc('snapshot');
  if (live.jobId !== captured.jobId || live.viewSignature !== captured.viewSignature) {
    selected.clear();
    snap=live;
    render();
    throw Error('The Phrase view changed. Review the current rows or scan again.');
  }
  const liveRows=new Map(live.segments.map(row=>[row.id,row]));
  if (live.coverage==='view') { snap=live; return; }
  snap={...captured, readOnly:live.readOnly, workflow:live.workflow, jobStatus:live.jobStatus,
    mounted:live.mounted, segments:captured.segments.map(row=>liveRows.get(row.id)??row)};
}

function repetitionEvidence(row) {
  const peers=C.repetitionPeers(row,snap.segments);
  if (!peers.length) return null;
  return {id:row.id,count:peers.length,peers:peers.slice(0,6).map(peer=>({
    id:peer.id,target:peer.target.slice(0,180),confirmed:peer.confirmed,locked:peer.locked,
    sameContext:row.context===peer.context && JSON.stringify(row.notes)===JSON.stringify(peer.notes),
  }))};
}

function makeRequest(message,rows,mode,warnings=[]) {
  const segments=rows.map(row=>({id:row.id,source:row.source,target:row.target,locked:row.locked,
    confirmed:row.confirmed,tagged:row.tagged,...(row.tagged && !C.protectedText(row) && {editableText:true})}));
  const ids=new Set(segments.map(segment=>segment.id));
  const qaWarnings=warnings.filter(issue=>ids.has(issue.id)&&substantiveQA(issue)).slice(0,100).map(({id,message})=>({id,message}));
  const found = currentDiscovery();
  const repetitions=[];
  let repetitionBudget=24000;
  if (snap.nativePhrase) for (const row of rows) {
    const group=repetitionEvidence(row);
    if (!group) continue;
    const size=JSON.stringify(group).length;
    if (size>repetitionBudget) break;
    repetitions.push(group);
    repetitionBudget-=size;
  }
  const catEvidence = mode === 'api' && found ? discoveryEvidence(rows, found.records) : [];
  const referenceEvidence = mode === 'api' ? sourcePanel.evidence(rows) : [];
  return {
    revision, rows, jobStatus:snap.jobStatus,
    data:{
      message, mode, interactive:mode==='api', demo:snap.demo, workflow:snap.workflow,
      sourceLang:snap.sourceLang, targetLang:snap.targetLang, segments,
      jobContext:{
        editor:snap.nativePhrase?'Phrase':snap.demo?'Demo':'Mapped reader',
        status:snap.jobStatus??null, writable:snap.readOnly===false || (snap.readOnly===undefined && snap.segments.some(draftable)), coverage:snap.coverage??'mounted',
        ...(repetitions.length && {repetitions}),
        rowsRead:snap.segments.length, rowsInView:snap.expected??null, totalRows:snap.jobTotal??null,
        ...(snap.nativePhrase && {discovery:{
          mode:sourcePanel.mode(),
          editorScan:found ? {read:found.read, checked:found.checked, complete:found.complete} : null,
          references:sourcePanel.referenceStatus(),
        }}),
      },
      qaWarnings,
      catEvidence,
      referenceEvidence,
      references:mode==='api' ? sourcePanel.referenceText() : '', history:history.slice(-6),
      cat:mode==='api' && $('includeCat').checked?snap.cat:'',
    },
  };
}

function discoveryEvidence(rows, records) {
  const recordsById = new Map(records.map(record => [record.id, record]));
  const perSegment = Math.floor(40000 / Math.max(1, rows.length));
  const evidence = [];
  for (const row of rows) {
    const record = recordsById.get(row.id);
    if (!record || record.source !== row.source) continue;
    const note = record.note.slice(0, 400);
    const matches = [];
    let omitted=false;
    let remaining = perSegment - JSON.stringify({id: row.id, note, matches}).length - 4;
    // Keep terminology and intentional source-wording evidence ahead of lower-scoring TM matches.
    const ordered = ['TB', 'NT', 'TM'].flatMap(type => record.matches.filter(match => match.type === type));
    for (const match of ordered) {
      const excerpt = {...match, matchId:row.id+'-'+matches.length, score: match.score.slice(0, 80), source: match.source.slice(0, 170), target: match.target.slice(0, 170),
        ...(match.name && {name:match.name.slice(0,120)}), ...(match.note && {note:match.note.slice(0,300)}),
        ...(match.status && {status:match.status.slice(0,80)})};
      const size = JSON.stringify(excerpt).length + 1;
      if (size > remaining) { omitted=true;continue; }
      matches.push(excerpt);
      remaining -= size;
    }
    evidence.push({id:row.id,note,matches,lookup:record.checked?'checked':'partial',...(omitted && {truncated:true})});
  }
  return evidence;
}

function askForPairing(plan,reason) {
  setQuestion({
    title:'What is the backend pairing token?',
    detail:reason||'Run START-WINDOWS.bat, then paste the pairing token printed in that window.',
    inputLabel:'Pairing token',
    actions:[{label:'Connect',primary:true,run:async()=>{
      const token=$('questionInput').value.trim();
      if (!token) throw Error('Paste the pairing token from the backend terminal.');
      $('token').value=token;
      await connectBackend();
      return authorizeAI(plan);
    }}],
  });
}

function askForApiKey(plan,reason) {
  setQuestion({
    title:'What is your AI provider key?',
    detail:reason||'Paste the full OpenAI or Anthropic secret key shown when you created it. This tests the key with a sample request to that provider.',
    inputLabel:'OpenAI or Anthropic API key',
    actions:[{label:'Test and use key',primary:true,run:async()=>{
      try { await configureAI($('questionInput')); }
      catch (error) {
        if (error.code==='pairing_token_mismatch' && plan.revision===revision) askForPairing(plan,error.message);
        throw error;
      }
      return authorizeAI(plan);
    }}],
  });
}

function termsStorageKey() {
  if (!managed) return aiTermsKey;
  const id=backendConnection?.consentId;
  return /^[a-f0-9]{32}$/.test(id||'') ? `${aiTermsKey}:${id}` : null;
}

function acceptedAiTerms() {
  const key=termsStorageKey();
  return Boolean(key&&localStorage.getItem(key)===aiTermsVersion);
}

function recordAiTerms() {
  const key=termsStorageKey();
  if (!key) throw Error('Reconnect your CAT Bridge account first.');
  localStorage.setItem(key, aiTermsVersion);
  basicOnly=false;
  if (managed) globalThis.CATWorkspace.setOwner(backendConnection.consentId);
  renderAiTerms();
}

function renderAiTerms() {
  const accepted = acceptedAiTerms();
  text($('aiTermsState'), accepted ? 'AI processing terms accepted' : 'AI processing terms are shown on first use');
  $('revokeAiTerms').hidden = !accepted;
}

function authorizeAI(plan) {
  if (plan.revision!==revision) return;
  if (!backendConnection) {
    if (managed) {
      const continueWith=async provider=>{await signIn(provider);return authorizeAI(plan);};
      setQuestion({title:'Sign in to CAT Bridge',detail:'Sign in to use AI on this job.',
        actions:[{label:'Continue with Google',primary:true,run:()=>continueWith('google')},
          {label:'Use email',run:()=>continueWith('email')}]});
      return;
    }
    askForPairing(plan);
    return;
  }
  if (!backendConnection.apiConfigured) {
    if (managed) throw Error('The CAT Bridge service has not enabled AI for this build.');
    askForApiKey(plan);
    return;
  }
  if (acceptedAiTerms()) return executeRequest(plan);
  setQuestion({
    title:'Accept AI processing terms',
    detail:aiTermsText,
    actions:[{label:'Accept and continue',primary:true,run:()=>{
      recordAiTerms();
      return executeRequest(plan);
    }}],
  });
}

function captureEditorScope() {
  const rows=snap.segments;
  const applied=rows.map(row=>appliedTargets.get(row.id)).filter(Boolean);
  return {tab, view:snap.viewSignature, rows, selected:chosen(), applied};
}

async function resolveSegmentComment(row,markResolved=false) {
  if (!row?.nativeId || row.readOnly!==false || row.locked!==false) throw Error('Choose a writable segment with a Phrase comment.');
  const threads=await rpc('comments',{id:row.id});
  if (!threads.length) return event('No open Phrase comments on segment '+row.id+'.');
  const resolve=async thread=>{
    if (markResolved) {
      await rpc('resolveComment',{before:row,threadId:thread.threadId,expectedThread:thread});
      setQuestion(null);
      return event('Comment resolved on segment '+row.id+'.');
    }
    const previous=reviewRun;
    const run=newReview($('editReviewMode').value);
    run.selectedScope=new Set([row.id]);
    reviewRun=run;
    const finish=async()=>{
      if (!reviewCurrent(run)) return;
      const currentThreads=await rpc('comments',{id:row.id});
      if (!reviewCurrent(run)) return;
      const open=currentThreads.some(t=>t.threadId===thread.threadId);
      reviewRun=previous;
      if (previous && reviewCurrent(previous)) checkHandoff(previous,snap);
      proposals=proposals.filter(edit=>C.same(edit.before,snap.segments.find(r=>r.id===edit.id)));
      setQuestion(null);render();
      event(open?'The discussion on segment '+row.id+' is still open.':'Verified comment resolution on segment '+row.id+'.');
    };
    if (!(await reviewOpenComments(run,null,snap,finish,thread.threadId))) return finish();
  };
  if (threads.length===1) return resolve(threads[0]);
  setQuestion({title:'Which comment should I resolve?',actions:threads.map(thread=>({
    label:String(thread.comments?.[0]?.text || thread.threadId).slice(0,100),run:()=>resolve(thread),
  }))});
}

async function executeEditorAction(action,plan) {
  const scope=plan.editorScope;
  if (!scope || !snap?.nativePhrase || scope.tab!==tab) throw Error('The Phrase action has no attached job.');
  await validateChatContext();
  const current=()=>scope.tab===tab && plan.revision===revision;
  if (!current()) return;
  if (scope.view!==snap.viewSignature || plan.jobStatus!==snap.jobStatus) {
    throw Error('The Phrase job status or view changed. Send the instruction again.');
  }
  const remember=assistant=>history.push({user:plan.data.message,assistant});
  let report;
  switch (action.name) {
    case 'refresh_phrase_discovery': return runDiscovery();
    case 'resolve_phrase_comment': {
      const row=scope.rows.find(r=>r.id===action.id);
      if (!row || !C.same(row,snap.segments.find(r=>r.id===action.id))) throw Error('The requested segment changed. Refresh Discovery.');
      return resolveSegmentComment(row);
    }
    case 'open_phrase_segment': {
      const row=scope.rows.find(item=>item.id===action.id);
      if (!row) throw Error('That segment is outside the current editor results. Scan the Phrase view first.');
      event('Revealing segment #'+row.id+' in Phrase…');
      const revealed=await rpc('reveal',{id:row.id,position:row.position});
      if (revealed.id!==row.id || revealed.position!==row.position) throw Error('Phrase did not verify the requested segment.');
      report='Revealed segment #'+row.id+' in Phrase.';
      break;
    }
    case 'confirm_phrase_segments': {
      let rows;
      if (action.scope==='selected') rows=scope.selected;
      else if (action.scope==='applied') rows=scope.applied;
      else if (action.scope==='numbered' && Array.isArray(action.ids) && action.ids.length
        && action.ids.length<=30 && new Set(action.ids).size===action.ids.length) {
        rows=action.ids.map(id=>scope.rows.find(row=>row.id===id));
      }
      if (!rows?.length || rows.some(row=>!row)) throw Error('Choose the intended segments in the current Phrase view.');
      const visible=new Map(snap.segments.map(row=>[row.id,row]));
      if (rows.some(row=>!C.same(row,visible.get(row.id)) || row.position!==visible.get(row.id).position)) {
        throw Error('The intended targets changed. Review the current segments before confirming.');
      }
      return reviewPhraseConfirmation(rows,result=>{if (current()) remember(result);});
    }
    case 'run_phrase_qa':
      return runPhraseQA(result=>{if (current()) remember(result);});
    default:
      throw Error('CAT Bridge does not support that editor action.');
  }
  if (!current()) return;
  remember(report);
  event(report);
  bubble('assistant',report);
}

async function beginRequest(message,rows,mode,{warnings,qaReview,automatic,chat=false,reviewLimitExceeded=false}={}) {
  const plan=makeRequest(message,rows,mode,warnings);
  plan.qaReview=qaReview;
  if (automatic) {
    plan.automatic=automatic;
    plan.data.automatic=true;
  }
  if (chat && snap.nativePhrase) {
    plan.chat=true;
    plan.returnQuestion=question;
    const scope=plan.editorScope=captureEditorScope();
    plan.data.editorControls={
      capabilities:['refresh_phrase_discovery',...(snap.segments.some(row=>row.nativeId && row.readOnly===false)?['resolve_phrase_comment']:[])],
      selected:scope.selected.slice(0,30).map(row=>row.id), selectedCount:scope.selected.length,
      applied:scope.applied.slice(0,30).map(row=>row.id), appliedCount:scope.applied.length,
      reviewLimitExceeded,
    };
  }
  if (mode==='mock') return executeRequest(plan);
  if (!backendConnection && $('token').value.trim()) {
    try { await connectBackend(); }
    catch (error) {
      if (plan.revision===revision) askForPairing(plan,error.message);
      return;
    }
  }
  return authorizeAI(plan);
}

function choosePreviewScope(message,rows,mode,warnings,qaReview) {
  const picked=warnings?[]:rows.filter(row=>selected.has(row.id));
  const request=list=>beginRequest(message,list,mode,{warnings,qaReview});
  const toProcess=picked.length?picked:rows;
  if (!warnings && selected.size && !picked.length) throw Error('The selection has no editable segments. Change the selection in Segments.');
  if (snap.nativePhrase) {
    if (!warnings && picked.length && picked.length<rows.length) {
      const label=rows.some(row=>row.readOnly!==false)?'All reviewable in view':'All editable in view';
      return setQuestion({title:'Which segments should I use?',detail:'Choose the review scope.',
        actions:[{label:'Selected segments ('+picked.length+')',primary:true,run:()=>startJobReview(message,picked)},
          {label:label+' ('+rows.length+')',run:()=>startJobReview(message,rows,null,null,true)}]});
    }
    return startJobReview(message,toProcess,qaReview);
  }
  if (!toProcess.length) throw Error('No editable segments in the current results. Scan the editor view or open More → Segment list.');
  if (mode==='mock' || (!picked.length && rows.length<=30) || (picked.length===rows.length && rows.length<=30)) {
    return request(toProcess);
  }

  const choices=[];
  if (picked.length && picked.length<rows.length) choices.push({
    label:picked.length<=30?`Selected segments (${picked.length})`:'First 30 selected segments',
    primary:true,
    run:()=>request(picked.slice(0,30)),
  });
  choices.push({
    label:rows.length<=30?`All editable in view (${rows.length})`:'First 30 editable segments',
    primary:!choices.length,
    run:()=>request(rows.slice(0,30)),
  });
  choices.push({label:'Choose in Segments',run:()=>{setQuestion(null);toggle('segments');}});
  setQuestion({
    title:'Which segments should I use?',
    detail:'Use the current editor results or choose a selection in Segments.',
    actions:choices,
  });
}

async function startPreview() {
  previewPending=true;
  event('Preparing edit suggestions…');
  renderTasks();
  try { return await send(true); }
  finally { previewPending=false; renderTasks(); }
}

async function send(preview=false) {
  const message=$('message').value.trim();
  if (!preview && !message) return;
  if (!preview && reviewRun) {
    const command=message.toLowerCase().replace(/^please /,'').replace(/[.!]$/,'');
    const edit=question?.qaEdit || (!question && !viewAllProposals && proposalCards()[proposalIndex]);
    if (edit?.qaIssue && /^(?:ignore(?: this(?: warning)?| all identical(?: warnings)?)?|skip(?: this(?: warning)?)?)$/.test(command)) {
      $('message').value='';
      const skip=command.startsWith('skip');
      if (skip) return question?.qaEdit ? question.onCancel() : skipFinding(reviewRun,edit);
      const group=command.includes('all identical');
      const actions=question?.qaEdit ? question.actions : warningActions(reviewRun,edit);
      const action=actions.find(a=>group ? a.label.startsWith('Ignore all identical (') : a.label==='Ignore');
      if (!action || action.disabled) return event(group?'No eligible group of identical findings.':'Phrase does not offer Ignore for this warning.');
      return action.run();
    }
  }
  if (!preview && question?.reply) {
    $('message').value='';
    return question.reply(message);
  }
  await validateChatContext();
  const mode=snap.demo?$('mode').value:'api';
  if (preview) {
    const rev=revision;
    if (snap.nativePhrase && !selected.size && snap.coverage==='mounted' && snap.mounted<snap.expected) await scanView(false);
    if (revision!==rev) return;
    const task=previewTask();
    if (!task) throw Error('The current job has no supported editable workflow.');
    viewAllProposals=false;
    const begin=()=>choosePreviewScope(task.instruction,snap.demo?snap.segments.filter(eligible):reviewableTargets(),mode);
    return snap.nativePhrase && !selected.size ? chooseJobScope(begin) : begin();
  }
  $('message').value='';

  const lower=message.toLowerCase();
  const command=lower.replace(/^(?:(?:can|could|would) you |please )/, '').replace(/[.!?]+$/, '').replace(/ please$/, '');
  const working=command.match(/^(?:(?:use|switch to|set)(?: the)? |start )(one at a time|semi[- ]automatic|fully automatic)(?: mode)?(?: for this job)?$/);
  if(working && snap.nativePhrase) {
    const mode=working[1]==='one at a time'?'each':working[1].startsWith('semi')?'batch':'automatic';
    chooseWorkMode(mode);
    if(command.startsWith('start '))return send(true);
    return event('Working mode set to '+workingModes[mode]+'.');
  }
  if (/^(start|review|process|edit) (?:this |the |my )?(?:job|assignment|document|remaining segments)$/.test(command) && snap.nativePhrase) return send(true);
  const requestedMode=command.match(/^(?:use|run|start|switch to) (basic|enhanced|full)(?: discovery)?(?: for this job)?$/)?.[1];
  if (requestedMode) {
    if (!snap?.nativePhrase) throw Error('Attach a Phrase editor tab first.');
    toggle(requestedMode==='basic'?'discovery':'jobSources');
    return sourcePanel.setMode(requestedMode);
  }
  if (/^(?:refresh|rescan|repeat|rerun)(?: the)? (?:discovery|editor|document|job)$/.test(command)) return runDiscovery();
  if (/^(?:(?:run|start) )?(?:(?:basic )?discovery|discover)$/.test(command)) return runDiscovery();
  if (/^(run|start) (?:(?:native|phrase) )?(qa|quality assurance)$/.test(command) ||
      /^(?:resolve|fix|review|handle) (?:all |the )?(?:phrase )?(?:qa (?:issues|findings|warnings)(?: and (?:open )?comments)?|(?:open )?comments and qa (?:issues|findings|warnings))$/.test(command)) {
    return runPhraseQA();
  }
  if (snap.demo && /^confirm all( segments)?$/.test(command)) return confirmDemo();
  if (/^confirm (?:the )?selected(?: segments)?$/.test(command)) {
    if (!selected.size) throw Error('Choose segments under Segments first.');
    return reviewSelected();
  }
  if (/^confirm (?:the )?(?:applied edits|segments you edited)$/.test(command)) {
    return reviewPhraseConfirmation([...appliedTargets.values()]);
  }
  const numbered=command.match(/^confirm (?:only )?segments? (?:numbers? )?((?:#?\d+(?:\s*(?:,\s*(?:and\s+)?|and\s+|&)\s*)?)+)$/);
  if (numbered && snap.nativePhrase) {
    const ids=[...new Set(numbered[1].match(/\d+/g))];
    const rows=ids.map(id=>snap.segments.find(row=>row.id===id));
    if (rows.some(row=>!row)) throw Error('A requested segment is outside this view. Refresh Discovery.');
    return reviewPhraseConfirmation(rows);
  }
  const markResolved=command.match(/^mark (?:the )?(?:comment|thread) (?:on |in |for )?segment #?(\d+) (?:as )?resolved$/);
  if (markResolved && snap.nativePhrase) return resolveSegmentComment(snap.segments.find(r=>r.id===markResolved[1]),true);
  const resolve=command.match(/^resolve (?:the )?(?:(comment|thread|warning|qa issue) (?:on |in |for )?)?segment #?(\d+)$/);
  if (resolve && snap.nativePhrase) {
    const row=snap.segments.find(r=>r.id===resolve[2]);
    if (!row) throw Error('That segment is outside this view.');
    const showComments=()=>resolveSegmentComment(row);
    const checkQA=()=>{
      const run=newReview($('editReviewMode').value);
      run.selectedScope=new Set([row.id]);
      return runPhraseQA(undefined,run);
    };
    if (['comment','thread'].includes(resolve[1])) return showComments();
    if (resolve[1]) return checkQA();
    return setQuestion({title:'What should I resolve on segment '+row.id+'?',actions:[
      {label:'Phrase comment',run:showComments},{label:'QA finding',run:checkQA}]});
  }
  if (/^(clear filters?|show all)[.!]?$/.test(lower)) {
    snap=await rpc('filter',{clear:true});
    render();
    bubble('assistant','Demo filters cleared.');
    return;
  }
  if (/^(show unconfirmed|filter unconfirmed)[.!]?$/.test(lower)) {
    snap=await rpc('filter',{unconfirmed:true});
    render();
    bubble('assistant','Showing unconfirmed demo segments.');
    return;
  }
  if (/^(apply all|apply all suggestions)[.!]?$/.test(lower)) {
    await applyReviewEdits(proposals.filter(canApplyProposal));
    return;
  }

  let rows=chosen();
  const idMatch=message.match(/\bsegment\s+#?(\d+)\b/i);
  if (idMatch) {
    rows=snap.segments.filter(row=>row.id===idMatch[1]);
    if (!rows.length) throw Error('Requested segment is outside the current results. Scan or reveal it in Phrase.');
  } else if (selected.size && rows.length!==selected.size) {
    throw Error('Some selected segments are outside the current results. Scan again or reset the selection.');
  } else if (!rows.length) {
    rows=snap.segments.filter(eligible);
  }
  const reviewLimitExceeded=rows.length>30;
  if (reviewLimitExceeded && !snap.nativePhrase) throw Error('Select at most 30 segments for this request.');
  await beginRequest(message,reviewLimitExceeded?[]:rows,mode,{chat:true,reviewLimitExceeded});
}

async function executeRequest(plan) {
  if (plan.revision!==revision) return;
  const {rows,data}=plan;
  const api=data.mode==='api';
  if (api) {
    if (!acceptedAiTerms()) return authorizeAI(plan);
    await validateChatContext();
    if (plan.revision!==revision) return;
    if (data.workflow!==snap.workflow || plan.jobStatus!==snap.jobStatus
      || (plan.automatic && plan.automatic.scope!==snap.viewSignature)) {
      setQuestion(null);
      throw Error('The job workflow or status changed. Choose the task again.');
    }
  }
  setQuestion(null);
  if (!plan.reviewRun && !plan.qaReview && !plan.commentCheck) bubble('user',data.message);
  abort=new AbortController();
  event(plan.commentCheck?'Reviewing a Phrase comment…':plan.qaReview?'Reviewing Phrase QA findings…':
    plan.data.jobContext?.reviewScope==='proofreading'?'Proofreading confirmed targets…':
    plan.reviewRun?'Preparing edit suggestions…':'Processing '+rows.length+' segment(s)…');
  let response;
  try {
    response=await request('/chat',{...data,authorized:api},abort.signal);
  } catch (error) {
    if (plan.revision!==revision) return;
    if (api && managed && error.code==='account_required') {
      try {await account.signOut();} finally {await closeManagedWorkspace();}
      event('Sign in again to reopen this job.');
      return;
    }
    if (api && error.code==='pairing_token_mismatch') {
      forgetBackend();
      askForPairing(plan,error.message);
      event(error.message);
      return;
    }
    if (api && !managed && ['api_key_missing','api_key_invalid'].includes(error.code)) {
      if (backendConnection) backendConnection={...backendConnection,apiConfigured:false};
      text($('backendState'),'Connected · check API key');
      askForApiKey(plan,error.message);
      event(error.message);
      return;
    }
    if (plan.commentCheck && reviewCurrent(plan.commentCheck.run)) {
      return commentServiceFailure(plan,error);
    }
    if (plan.reviewRun && reviewCurrent(plan.reviewRun)) {
      const run=plan.reviewRun;
      showStage(run,'Needs review','The AI service could not finish this batch. Your verified changes are saved.');
      event('AI review paused. Retry this batch or continue with the other segments.');
      setQuestion({title:'Retry this review?',detail:error.message,
        actions:[{label:'Retry review',primary:true,run:()=>executeRequest(plan)},
          {label:'Leave these open and continue',run:()=>{setQuestion(null);return receiveReviewBatch(plan,{answer:'',reviews:[],proposals:[]});}}]});
      return;
    }
    if (plan.chat) {
      setQuestion({title:'Try your message again?',detail:error.message,
        actions:[{label:'Retry message',primary:true,run:()=>executeRequest(plan)}]});
      return;
    }
    throw error;
  } finally {
    abort=null;
  }
  if (plan.revision!==revision) return;
  if (plan.commentCheck) return handleCommentDecision(plan,response.commentDecision);
  if (plan.reviewRun) {
    await validateChatContext();
    if (!reviewCurrent(plan.reviewRun)) return;
    const stale=plan.rows.filter(old=>!C.same(old,snap.segments.find(row=>row.id===old.id)));
    if (stale.length) {
      const ids=new Set(stale.map(row=>row.id));
      for (const row of stale) plan.reviewRun.held.set(row.id,'Edited in Phrase while suggestions were being prepared. Refresh review to read the saved target.');
      plan={...plan,rows:plan.rows.filter(row=>!ids.has(row.id))};
    }
    return receiveReviewBatch(plan,response);
  }
  if (response.editorAction) return executeEditorAction(response.editorAction,plan);
  const assistant=[response.answer,response.question?.prompt].filter(Boolean).join('\n');
  history.push({user:data.message,assistant});
  if (response.answer) bubble('assistant',response.answer);
  if (api && response.question) {
    const reply=choice=>executeRequest({...plan,data:{...data,message:choice,history:history.slice(-6)}});
    setQuestion({
      title:response.question.prompt,
      detail:'Choose an answer or reply in the conversation.',reply,
      actions:response.question.choices.map(label=>({label,run:()=>reply(label)})),
      onCancel:()=>{if(plan.returnQuestion)setQuestion(plan.returnQuestion);},
    });
    event('Waiting for your answer.');
    return;
  }
  if (plan.chat && !response.proposals?.length) {
    if (plan.returnQuestion) setQuestion(plan.returnQuestion);
    showProposals();
    return event('Response received.');
  }
  if (!plan.chat) clearProposals();
  const seen=new Set();
  for (const proposal of response.proposals||[]) {
    const before=rows.find(row=>row.id===proposal.id);
    if (!before || seen.has(proposal.id) || proposal.target===before.target) continue;
    try {
      C.checkUpdate(before,before,proposal.target);
      if (typeof proposal.reason!=='string' || !proposal.reason.trim()) continue;
      const candidate={id:proposal.id,before,target:proposal.target,originalTarget:proposal.target,
        reason:proposal.reason,evidence:Array.isArray(proposal.evidence)?proposal.evidence:[],
        supported:proposal.automatic===true};
      if (plan.qaReview) {
        candidate.qaReview=plan.qaReview;
        candidate.qaIssue=plan.qaReview.baseline.issues.find(warning=>warning.id===proposal.id && substantiveQA(warning));
        if (!candidate.qaIssue) continue;
      }
      if (!canApplyProposal(candidate)) continue;
      // A chat refinement replaces only its own card and preserves the rest of the review.
      proposals=proposals.filter(edit=>edit.id!==candidate.id);
      proposals.push(candidate);
      seen.add(proposal.id);
    } catch {}
  }
  showProposals();
  if (plan.chat && plan.returnQuestion) setQuestion(plan.returnQuestion);
  if (proposals.length && !question) $('proposals').scrollIntoView({block:'start'});
  event('Response received · '+proposals.length+' proposed edit(s) ready to preview.');
}

set('attach',()=>attach());
set('scan',async()=>{await refresh();event('Mounted rows refreshed.');});
set('scanView',scanView);
set('runDiscovery',runDiscovery);
set('refreshReview',()=>refreshSuggestions(true));
set('reviewAgain',()=>refreshSuggestions(true));
set('chooseReviewScope',async()=>{await validateChatContext();return chooseJobScope(()=>{selected.clear();return refreshSuggestions(true,true);},true);});
$('discoverySegment').oninput=renderDiscoverySegment;
$('stop').onclick=async()=>{
  if(reviewRun)showStage(reviewRun,'Stopped','Verified changes are available under View changes.');
  revision++;
  discoveryTicket++;
  autoAttachPending=false;
  abort?.abort();
  sourcePanel.stop();
  setQuestion(null);
  event('Stop requested.');
  if(snap?.nativePhrase)try{await rpc('stopScan');}catch{}
};
$('segmentLookup').oninput=()=>{pageIndex=0;renderSegments();};
$('previousRows').onclick=()=>{pageIndex--;renderSegments();};
$('nextRows').onclick=()=>{pageIndex++;renderSegments();};
$('closeDraft').onclick=closeDraft;
set('previewDraft',previewDraft);
set('openDemo',async()=>{await chrome.tabs.create({url:backend+'/demo'});event('Open the extension on the demo tab and attach.');});
$('token').oninput=forgetBackend;
$('mode').onchange=renderTasks;
function chooseWorkMode(value) {
  if (!workingModes[value]) return;
  workChosen=true;
  $('editReviewMode').value=value;
  reviewRun=null;
  setQuestion(null);
  clearProposals();
  render();
}
$('dismissIntro').onclick=()=>{ $('linguistIntro').hidden=true; $('message').focus(); };
$('workspace').addEventListener('click',e=>{
  if (!$('linguistIntro').contains(e.target)) $('linguistIntro').hidden=true;
},true);
$('message').onfocus=()=>{
  $('linguistIntro').hidden=true;
  if (!$('chatHistory').hidden) $('chatHistory').open=true;
};
$('message').onkeydown=key=>{
  if (key.key!=='Enter' || key.shiftKey || key.isComposing) return;
  key.preventDefault();
  if (!$('send').disabled && $('message').value.trim()) $('send').click();
};
$('composer').addEventListener('focusout',e=>{
  if (!$('composer').contains(e.relatedTarget)) $('chatHistory').open=false;
});
$('editReviewMode').onchange=()=>{if(!busy)chooseWorkMode($('editReviewMode').value);};
$('modeChoices').querySelectorAll('button').forEach(button=>button.onclick=()=>guard(async()=>{
  chooseWorkMode(button.dataset.mode);
  return startPreview();
}));
$('workflowDefault').onchange=()=>{
  localStorage.setItem(defaultWorkKey,$('workflowDefault').value);
  event('Default working mode saved for new jobs.');
};
$('questionInput').onkeydown=key=>{
  if (key.key==='Enter') $('questionChoices').querySelector('.primary')?.click();
};
set('connect',connectBackend);
set('configureAI',()=>configureAI($('apiKey')));
set('testAI',testAI);
set('signInAccount',()=>startManaged('google'));
set('signInEmail',()=>startManaged('email'));
set('continueBasic',()=>openWorkspace(true));
set('acceptStartTerms',()=>{
  sourcePanel.setDefault($('startDiscovery').value);
  recordAiTerms();
  return openWorkspace();
});
async function closeManagedWorkspace() {
  verifiedManagedToken=null;
  jobList=null; listVisible=false; listGeneration++;
  reviewedJobs.clear();
  globalThis.CATWorkspace.setOwner('');
  backendConnection=null;
  workspaceOpen=false;
  basicOnly=false;
  autoAttachPending=false;
  invalidate();
  tab=null;
  snap=null;
  toggle('chat');
  render();
  renderAiTerms();
  await renderAccount();
  event('Signed out of CAT Bridge.');
}
set('signOutAccount',async()=>{
  await sourcePanel.flush();
  try {await account.signOut();} finally {await closeManagedWorkspace();}
});
window.addEventListener('storage',change=>{
  if (managed && change.key==='catbridge.signInUntil' && !change.newValue && backendConnection) void closeManagedWorkspace();
});
if (managed) setInterval(async()=>{
  if (backendConnection && account.deadline()<=Date.now()) {
    try {await account.signOut();} finally {await closeManagedWorkspace();}
  }
},30000);
set('revokeAiTerms',()=>{
  const key=termsStorageKey();
  if (key) localStorage.removeItem(key);
  if (managed) { basicOnly=true; globalThis.CATWorkspace.setOwner(''); sourcePanel.reset(); sourcePanel.setMode('basic'); }
  renderAiTerms();
  event('AI permission revoked.');
});
set('previewTask',startPreview);
set('qaTask',()=>runPhraseQA());
set('send',send);
set('clearChat',async()=>{history=[];$('messages').replaceChildren();$('chatHistory').open=false;$('chatHistory').hidden=true;event('Chat cleared.');});
set('selectEligible',async()=>{selected=new Set(snap?.segments.filter(snap.nativePhrase?draftable:eligible).map(s=>s.id)||[]);render();});
set('selectNone',async()=>{selected.clear();render();});
set('filter',async()=>{snap=await rpc('filter',{source:$('sourceFilter').value,target:$('targetFilter').value});render();event('Demo filters applied.');});
set('clearFilter',async()=>{snap=await rpc('filter',{clear:true});render();event('Filters cleared.');});
set('confirmSelection',reviewSelected);
set('runQA',()=>loadDemoQA(true));
set('readQA',()=>loadDemoQA(false));
set('moreQA',async()=>{renderQA(await rpc('qaMore'));event('More QA warnings loaded.');});
set('diagnose',async()=>{report=await rpc('diagnostic');$('diagnostics').hidden=false;text($('diagnostics'),JSON.stringify(report,null,2));$('downloadReport').disabled=false;event('Diagnostic generated. Review before sharing.');});
set('downloadReport',async()=>{if(!report)return;const u=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=u;a.download='catbridge-diagnostics.json';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);});
set('pick',async()=>{event('Click an element in the editor within 25 seconds; Esc cancels.');const r=await rpc('pick');$('diagnostics').hidden=false;text($('diagnostics'),JSON.stringify(r,null,2));event('Element inspection returned.');});
set('applyMap',async()=>{const map=JSON.parse($('mapping').value);await rpc('map',{map});closeDraft();await refresh();event('Read mapping applied.');});
set('resetMap',async()=>{$('mapping').value=JSON.stringify(defaultMap,null,2);await rpc('map',{map:{}});closeDraft();await refresh();event('Mapping reset.');});
chrome.tabs.onActivated.addListener(info=>{
  if (tab && info?.tabId !== undefined) foregroundHint(info.tabId === tab.id);
  queueAutoAttach();
});
chrome.tabs.onUpdated.addListener((id,change,updated)=>{
  if (tab?.id===id && (change.url || change.status==='loading')) {
    invalidate();
    tab=null;
    snap=null;
    render();
    event(managed?'Waiting for Phrase to load…':'Tab navigated. Reattach to continue.');
  }
  if (listVisible && jobList?.id===id && change.url && !CATJobList.isList(change.url)) {
    listVisible=false; listGeneration++; render();
  }
  if (updated?.active && change.status==='complete') queueAutoAttach();
});
chrome.tabs.onRemoved.addListener(id=>{
  if (jobList?.id===id) { jobList=null; listVisible=false; listGeneration++; render(); }
  if (tab?.id!==id) return;
  invalidate();
  tab=null;
  snap=null;
  render();
  event('Editor tab closed.');
  queueAutoAttach();
});
const sourcePanel=globalThis.CATSourcePanel.create({
  current:()=>snap?.nativePhrase&&tab?{...snap,attachment:tab,
    editorLinks:(discovery?.records||[]).flatMap(row=>globalThis.CATReferences.textLinks(row.note||''))}:null,
  request, guard, event, jobPreferenceKey,
  referenceScope:()=>snap?.jobId && canWritePhrase() ? {owner:managed?backendConnection.consentId:'local',job:snap.jobId,
    project:snap.projectId || snap.jobId,client:snap.client || null,expires:managed?account.deadline():0} : null,
  showSources:openReferences,
  afterThreadSelection:()=>{if (activeTool==='jobSources' && currentDiscovery()) finishDiscoveryNavigation();},
  editorOnly:()=>managed && (basicOnly || !backendConnection),
  onContextChange:discardConnectedContent=>{
    if (sourcePanel.selectionCount().total && $('inlineSources').hidden) referencePrompt=false;
    const recheck={view:snap?.viewSignature, ids:reviewRun?.scopeIds || new Set(proposals.map(edit=>edit.id)),
      instruction:reviewRun?.instruction};
    revision++;
    reviewRun=null;
    history=[];
    setQuestion(null);
    if (discardConnectedContent===true) {
      clearProposals();
      savedProposalDrafts.clear();
  separateRepetitions.clear();
      $('messages').replaceChildren(); $('chatHistory').hidden=true; $('chatHistory').open=false;
    } else {
      for (const edit of proposals) {
        edit.needsReferenceCheck=true;
        edit.recheck ??= recheck;
        if (typeof edit.target==='string' && edit.target!==edit.originalTarget) {
          savedProposalDrafts.set(edit.id,{before:edit.before,target:edit.target});
        }
      }
    }
    renderSegments();
    showProposals();
  },
});
render();
renderAiTerms();
text($('startTermsDetail'), aiTermsText);
$('startDiscovery').value=sourcePanel.defaultMode();
function renderStartSources() {
  const mode=$('startDiscovery').value;
  text($('startScopeHelp'),{basic:'Read segments, translation memory, termbase and context in the editor.',
    enhanced:'Include files, a folder or links you select for the job.',
    full:'Find assignment references and research public names and terms. You can change this per job.'}[mode]);
  sourcePanel.render();
}
$('startDiscovery').onchange=renderStartSources;
const matchPreference = 'catbridge.visitEditorMatches';
for (const id of ['startVisitMatches','visitMatches']) {
  $(id).checked = localStorage.getItem(matchPreference) !== 'false';
  $(id).onchange = () => {
    const checked = $(id).checked;
    localStorage.setItem(matchPreference, String(checked));
    $('startVisitMatches').checked = $('visitMatches').checked = checked;
  };
}
renderStartSources();
void guard(async()=>{
  await renderAccount();
  if (!managed) return attachActiveEditor();
  if (await account.resume()) await startManaged();
});
