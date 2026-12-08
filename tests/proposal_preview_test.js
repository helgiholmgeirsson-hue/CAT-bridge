// Simulates the editor and provider while exercising the real side panel.
function mockProposalWorkflow() {
  const rows = Array.from({length: 5}, (_, position) => ({
    id: String(position + 1), position, source: 'Example source ' + position,
    target: 'Original ' + position, sourceTags: [], targetTags: [],
    locked: false, confirmed: false, tagged: false, readOnly: position === 4,
  }));
  // Chrome exposes the tab ID while withholding its address from the panel.
  const tab = {id: 3, active: true};
  const frame = {
    id: 'fixture', tab, frameId: 2, documentId: 'FixtureDoc',
    url: 'https://editor.memsource.com/twe/translation/job/TestProject:TestJob',
  };
  let jobId='TestJob';
  const listeners = new Set();
  const tabEvent = {addListener() {}};
  let activeTab = tab;
  let onActivate;
  const attempted = [];
  const applied = [];
  const confirmed = [];
  const backendCalls = [];
  const chatRequests = [];
  const editorCalls = [];
  const highlighted = [];
  const qaResults = {panelOpen:true, ready:true, more:false, listed:3, issues:[
    {index:0, id:'2', message:'Sample QA warning', ignored:false},
    {index:1, id:'4', message:'Sample ignored warning', ignored:true},
    {index:2, id:'5', message:'Warning on a read-only target', ignored:false},
  ]};
  let apiConfigured = false;
  localStorage.removeItem('catbridge.openaiTermsVersion');
  if (!crypto.randomUUID) crypto.randomUUID = () => 'FixtureNonce';
  window.confirm = () => true;
  globalThis.fetch = async (url, options) => {
    const request = JSON.parse(options.body);
    backendCalls.push(url);
    if (options.method !== 'POST') throw Error('Expected authenticated POST');
    if (url.endsWith('/pair')) {
      if (Object.keys(request).length) throw Error('Pairing cannot send job content');
      if (options.headers.Authorization !== 'Bearer TestPairingToken') {
        return {ok:false, status:403, json:async()=>({
          code:'pairing_token_mismatch', error:'The pairing token does not match the running backend.',
        })};
      }
      return {ok:true, status:200, json:async()=>({ok:true, apiConfigured})};
    }
    if (options.headers.Authorization !== 'Bearer TestPairingToken') throw Error('Expected the current pairing token');
    if (url.endsWith('/configure-ai')) {
      if (Object.keys(request).length !== 1 || !['sk-test-fixture-key','sk-replacement-fixture-key'].includes(request.apiKey)) {
        throw Error('Expected a key and no project content');
      }
      apiConfigured = true;
      return {ok:true, status:200, json:async()=>({ok:true, apiConfigured:true, model:'fixture-model'})};
    }
    if (url.endsWith('/test-ai')) {
      if (Object.keys(request).length) throw Error('The model test cannot send job content');
      return {ok:true, status:200, json:async()=>({ok:true, model:'fixture-model'})};
    }
    if (!apiConfigured || !url.endsWith('/chat') || !request.authorized || !request.interactive
      || request.mode !== 'api' || request.workflow !== 'MTPE' || request.jobContext?.editor !== 'Phrase') {
      throw Error('Unexpected request in the proposal fixture');
    }
    chatRequests.push(request);
    if (request.reviewSegments && request.qaWarnings?.length) {
      if (request.segments.length !== 1 || request.segments[0].id !== '2'
        || request.qaWarnings.length !== 1 || request.qaWarnings[0].message !== qaResults.issues[0].message) {
        throw Error('Only send QA warnings for the eligible submitted segment');
      }
      return {ok:true, json:async()=>({answer:'One QA fix.',reviews:[{id:'2',decision:'edit',reason:'Adjust wording.'}],proposals:[{
        id:'2', target:'QA correction', reason:'Sample QA warning',
      }]})};
    }
    if (request.segments.length !== 4 || request.qaWarnings.length) throw Error('Unexpected edit preview scope');
    if (chatRequests.length === 1 && request.message.startsWith('Post-edit')) return {
      ok:true, json:async()=>({answer:'The instructions leave the product name open.',proposals:[],question:{
        prompt:'Should the product name stay in English?', choices:['Keep the English name','Use the Danish name'],
      }}),
    };
    if (chatRequests.length === 2 && request.message === 'Keep the English name') return {
      ok:true, json:async()=>({answer:'',proposals:[],question:{
        prompt:'Which tone should I use?', choices:['Neutral','Informal'],
      }}),
    };
    const initial = chatRequests.length === 3 && request.message === 'Neutral';
    const recheck = chatRequests.length === 4 && request.references === 'Use the terminology guide.';
    if (!initial && !recheck) throw Error('Unexpected follow-up');
    return {
      ok: true, json: async () => ({answer: 'Four wording corrections.', reviews:rows.map(row=>({id:row.id,decision:'edit',reason:'Adjust wording.'})),proposals: rows.map(row => ({
        id: row.id, target: 'Proposed ' + row.position, reason: 'Reason for segment ' + row.id,
        evidence: row.id==='1'?[{kind:'reference',excerpt:'Use consistent terminology.',line:2}]:[],
      }))}),
    };
  };
  globalThis.chrome = {
    permissions: {contains: async () => true},
    runtime: {id: 'fixture', onMessage: {
      addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn),
    }},
    tabs: {
      query: async () => [activeTab], get: async () => tab, onUpdated: tabEvent, onRemoved: tabEvent,
      onActivated: {addListener: fn => {onActivate = fn;}},
      async sendMessage(id, message, target) {
        if (message.op === 'locatePhrase') {
          for (const listener of [...listeners]) listener({
            ...message, op: 'phraseFrame', jobId, phraseParent: true,
          }, frame);
          return;
        }
        if (id !== tab.id || target.documentId !== frame.documentId || message.jobId !== jobId) {
          throw Error('Message was sent to the wrong editor');
        }
        editorCalls.push(message.op);
        const snapshot = {
          demo: false, nativePhrase: true, jobId, job: 'Synthetic job',
          workflow: 'MTPE', jobStatus: 'Accepted', sourceLang: 'en', targetLang: 'da',
          mounted: rows.length, expected: rows.length, jobTotal: rows.length, viewSignature: 'fixture',
          coverage: 'mounted', segments: rows.map(row => ({...row})),
        };
        if (message.op === 'snapshot') return {ok: true, value: snapshot};
        if (message.op === 'scan') return {ok:true,value:{...snapshot,coverage:'view'}};
        if (message.op === 'reveal') {
          if (message.highlight) highlighted.push(message.id);
          return {ok:true,value:{...rows.find(row=>row.id===message.id)}};
        }
        if (message.op === 'clearReveal') return {ok:true,value:true};
        if (message.op === 'discover') return {ok: true, value: {
          snapshot: {...snapshot, coverage: 'view'}, complete: true, checked: rows.length, read: rows.length, total: rows.length,
          records: rows.map(row => ({id: row.id, source: row.source, checked: true, note: '', matches: []})),
        }};
        if (message.op === 'qa' || message.op === 'runQA') return {ok:true, value:qaResults};
        if (message.op === 'qaClick' && message.index === 0 && message.id === '2' && !message.ignore) {
          return {ok:true, value:qaResults};
        }
        if (message.op === 'update') {
          const current = rows.find(row => row.id === message.before.id);
          attempted.push(current.id);
          if (current.id === '3') return {ok: false, error: 'The target changed after the preview.'};
          if (current.target !== message.before.target) throw Error('Unexpected original target');
          current.target = message.text;
          applied.push(current.id);
          return {ok: true, value: {...current}};
        }
        if (message.op === 'confirm') {
          const current=rows.find(row=>row.id===message.before.id);
          if (current.confirmed || current.target!==message.before.target || current.readOnly) {
            throw Error('Confirmation must address the reviewed editable target');
          }
          current.confirmed=true;
          confirmed.push({id:current.id,target:current.target});
          return {ok:true,value:{...current}};
        }
        throw Error('Unexpected editor command: ' + message.op);
      },
    },
  };
  return {attempted, applied, confirmed, backendCalls, chatRequests, editorCalls, highlighted,
    activateWebsite() {
      tab.active = false;
      activeTab = {id: 100, active: true, url: 'https://www.example.test/'};
      onActivate();
    },
    activateAnotherEditor(nextJob=jobId) {
      jobId=nextJob;
      frame.url='https://editor.memsource.com/twe/translation/job/TestProject:'+jobId;
      tab.id++;
      frame.documentId = 'FixtureDoc' + tab.id;
      tab.active = true;
      activeTab = tab;
      onActivate();
    },
  };
}

async function testProposalPreview({attempted, applied, confirmed, backendCalls, chatRequests, editorCalls, highlighted}) {
  const byId = id => document.getElementById(id);
  const cards = () => [...byId('proposals').querySelectorAll('.proposal')];
  const status = () => byId('event').textContent;
  const asking = title => !byId('question').hidden && !byId('questionChoices').querySelector('button')?.disabled && byId('questionTitle').textContent === title
    && byId('tasks').hidden && !byId('composer').hidden && byId('proposals').hidden;
  function choose(label) {
    const option = [...byId('questionChoices').querySelectorAll('button')].find(item => item.textContent === label);
    if (!option) throw Error('Missing choice ' + label + ' · ' + status());
    option.click();
  }
  async function expect(predicate, label) {
    for (let i = 0; i < 140; i++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw Error(label + ' · ' + status());
  }
  await expect(()=>!byId('attach').disabled, 'Wait for the panel to start');
  byId('attach').click();
  await expect(() => byId('status').textContent === 'Phrase connected' && status() === 'Waiting for your choice.'
    && byId('toolTray').hidden && backendCalls.length === 0, 'Attach to the hidden tab address and discover locally');
  await expect(() => !byId('referencePrompt').hidden && !byId('promptSkip').disabled, 'Offer optional material after discovering an empty job');
  byId('promptSkip').click();
  await expect(() => !byId('tasks').hidden && byId('previewTask').textContent === 'Preview post-edits',
    'Offer the assigned MTPE action');
  document.querySelector('[data-tab="segments"]').click();
  byId('rows').querySelector('[aria-label="Select segment 2"]').click();
  document.querySelector('[data-tab="segments"]').click();
  byId('message').value = 'A separate question.';
  byId('previewTask').click();
  await expect(() => asking('Which segments should I use?') && backendCalls.length === 0, 'Ask about scope first');
  choose('All editable in view (4)');
  await expect(() => asking('What is the backend pairing token?') && backendCalls.length === 0,
    'Replace scope selection with local pairing');
  byId('questionInput').value = 'StaleToken';
  choose('Connect');
  await expect(() => byId('backendState').textContent === 'Not connected' && status().includes('does not match'),
    'Distinguish a stale pairing token from an API issue');
  byId('questionInput').value = 'TestPairingToken';
  choose('Connect');
  await expect(() => asking('What is your AI provider key?') && byId('backendState').textContent === 'Connected · AI key unset',
    'Ask for the AI provider key separately after pairing');
  byId('questionInput').value = 'sk-test-fixture-key';
  choose('Test and use key');
  await expect(() => asking('Accept AI processing terms') && chatRequests.length === 0,
    'Offer AI terms before the first request');
  await expect(() => byId('questionInput').value === '' && byId('aiState').textContent === 'AI ready · fixture-model',
    'Clear the key field and show that the provider is ready');
  choose('Cancel');
  await expect(() => byId('question').hidden && chatRequests.length === 0, 'Cancel keeps the project local');
  byId('previewTask').click();
  await expect(() => asking('Which segments should I use?'), 'Restart the task at its first question');
  choose('All editable in view (4)');
  await expect(() => asking('Accept AI processing terms'), 'Reuse the verified backend connection');
  choose('Accept and continue');
  await expect(() => asking('Should the product name stay in English?') && chatRequests.length === 1 && attempted.length === 0,
    'Let the model ask one question without applying edits');
  choose('Keep the English name');
  await expect(() => asking('Which tone should I use?') && chatRequests.length === 2 && attempted.length === 0,
    'Replace the first model question with its next question');
  await expect(() => chatRequests[1].history.some(entry=>entry.assistant.includes('Should the product name stay in English?')),
    'Send the selected answer in the context of the question');
  choose('Neutral');
  await expect(() => byId('question').hidden && cards().length === 1 && attempted.length === 0,
    'Show one suggestion by default after the last choice');
  await expect(() => byId('message').value === 'A separate question.', 'Keep the typed question during a menu action');
  await expect(() => highlighted.at(-1)==='1' && !cards()[0].querySelector('.segment-context').open,
    'Bring the suggestion into view in Phrase and collapse the duplicate source and target');
  const firstTarget=()=>cards()[0].querySelector('textarea');
  if (!byId('tasks').hidden || !byId('previewTask').hidden || !byId('qaTask').hidden ||
      !byId('refreshSuggestions') || !(byId('skipSuggestion').compareDocumentPosition(byId('proposalView')) & Node.DOCUMENT_POSITION_FOLLOWING))
    throw Error('Keep the primary decision ahead of View all and hide launch controls while reviewing.');
  const visits=highlighted.length;
  firstTarget().focus();
  firstTarget().setSelectionRange(2,2);
  firstTarget().click();
  await expect(()=>highlighted.length>visits && highlighted.at(-1)==='1','Interacting reveals the same segment again');
  if (document.activeElement!==firstTarget() || firstTarget().selectionStart!==2 || attempted.length)
    throw Error('Revealing the row must preserve the translator’s caret and the original target.');
  await expect(() => cards()[0].querySelector('.old').textContent === 'Original 0'
    && firstTarget().value === 'Proposed 0'
    && cards()[0].textContent.includes('Example source 0')
    && cards()[0].textContent.includes('Reason for segment 1'), 'Show source, current target, and editable suggestion');
  const why=cards()[0].querySelector('details');
  await expect(() => !why.open && why.querySelector('summary').textContent==='Why', 'Collapse the explanation by default');
  why.querySelector('summary').click();
  await expect(() => why.open && why.textContent.includes('Submitted reference · line 2')
    && why.querySelector('blockquote').textContent==='Use consistent terminology.', 'Expand the reason and exact reference location');
  const typed=' Your edit\u00a0here. ';
  firstTarget().value='';
  firstTarget().dispatchEvent(new Event('input',{bubbles:true}));
  await expect(() => byId('applySuggestion').disabled && attempted.length===0, 'Disable Apply for empty edits');
  firstTarget().value=typed;
  firstTarget().dispatchEvent(new Event('input',{bubbles:true}));
  await expect(() => !why.querySelector('.original-suggestion').hidden
    && why.querySelector('.original-suggestion').textContent.includes('Proposed 0'), 'Keep the reason tied to the original AI suggestion');
  byId('jobReferences').click();
  byId('continueReview').click();
  if (firstTarget().value!==typed) throw Error('Opening references must preserve the translator’s draft.');
  byId('jobReferences').click();
  byId('references').value='Use the terminology guide.';
  byId('references').dispatchEvent(new Event('input',{bubbles:true}));
  byId('continueReview').click();
  const recheck=[...cards()[0].querySelectorAll('button')].find(control=>control.textContent==='Recheck with references');
  if (!recheck || byId('applySuggestion') || !cards()[0].textContent.includes(typed)) throw Error('Recheck changed evidence before allowing a write');
  recheck.click();
  await expect(()=>chatRequests.length===4 && !!byId('applySuggestion'),'Recheck the original four-row scope');
  const useDraft=[...cards()[0].querySelectorAll('button')].find(control=>control.textContent==='Use my earlier draft');
  if (!useDraft) throw Error('Preserve the editable draft through rechecking');
  useDraft.click();
  await expect(()=>firstTarget().value===typed,'Restore the exact translator draft');
  byId('skipSuggestion').click();
  await expect(() => highlighted.at(-1)==='2', 'Skipping reveals the next suggestion in Phrase');
  await expect(() => cards().length===1 && firstTarget().value==='Proposed 1' && attempted.length===0,
    'Skip without losing or applying the edited suggestion');
  cards()[0].querySelector('.edit-options button').click();
  await expect(() => applied.join(',')==='2' && !confirmed.length && cards().length===1 && firstTarget().value==='Proposed 2',
    'Apply as draft and show the next one');
  byId('proposalView').click();
  await expect(() => cards().length===3 && firstTarget().value===typed, 'View all retains the edit to the skipped suggestion');
  cards()[0].querySelector('textarea').click();
  await expect(()=>highlighted.at(-1)==='1','Focus the chosen card in the all-suggestions view');
  cards()[1].querySelector('textarea').click();
  await expect(()=>highlighted.at(-1)==='3','Follow the next chosen card without writing');
  byId('proposalView').click();
  await expect(() => cards().length===1 && firstTarget().value==='Proposed 2', 'Return to the focused suggestion');
  byId('proposalView').click();
  await expect(() => byId('applySelected').disabled, 'Require a selection for Apply selected');
  cards()[0].querySelector('input').click();
  cards()[1].querySelector('input').click();
  byId('applySelected').click();
  await expect(() => attempted.join(',') === '2,1,3' && status().includes('Stopped at segment #3') && cards().length===2,
    'Stop before the next write after a stale target');
  await expect(() => applied.join(',') === '2,1' && status().includes('Verified 1 of 2'), 'Report a partial selected batch accurately');
  await expect(() => cards()[0].querySelector('input').disabled && byId('applyAll').textContent === 'Apply all & confirm (1)',
    'Leave the failed edit visible and the untouched edit available');
  byId('applyAll').click();
  await expect(() => applied.join(',') === '2,1,4' && confirmed.map(row=>row.id).join(',')==='1,4'
    && status().includes('Confirmed 1 of 1'), 'Apply and confirm the remaining eligible edits');

  byId('message').value='Could you run Phrase QA please?';
  byId('send').click();
  await expect(() => chatRequests.length === 5 && cards().length===1 && firstTarget().value==='QA correction'
    && attempted.join(',') === '2,1,3,4' && editorCalls.includes('runQA') && byId('qa').hidden
    && !byId('issues').childElementCount, 'Run Phrase QA and prepare fixes with no duplicate list');
  await expect(() => !byId('attach').disabled, 'Wait for the QA proposal to be ready for input');
  Array.from(cards()[0].querySelectorAll('button')).find(button=>button.textContent==='Show in Phrase').click();
  await expect(() => !byId('attach').disabled && editorCalls.includes('qaClick') && status().includes('Opened segment #2'),
    'Open the native warning’s segment');

  document.querySelector('[data-tab="segments"]').click();
  byId('confirmSelection').click();
  await expect(() => asking('Confirm 1 Phrase segment?') && byId('questionDetail').textContent.includes('#2')
    && confirmed.length===2, 'Offer explicit confirmation for the selected draft');
  choose('Cancel');
  await expect(() => byId('question').hidden && confirmed.length===2, 'Cancel confirmation before touching Phrase');
  document.querySelector('[data-tab="segments"]').click();
  byId('confirmSelection').click();
  await expect(() => asking('Confirm 1 Phrase segment?'), 'Review the same selected segment again');
  choose('Confirm segments');
  await expect(() => confirmed.map(row=>row.id).join(',')==='1,4,2' && confirmed[0].target===typed
    && status().includes('Verified 1 of 1') && !byId('confirmAppliedEdits'), 'Confirm the exact selected draft');

  document.querySelector('[data-tab="setup"]').click();
  byId('apiKey').value = 'sk-replacement-fixture-key';
  byId('configureAI').click();
  await expect(() => byId('apiKey').value === '' && byId('aiState').textContent === 'AI ready · fixture-model'
    && backendCalls[backendCalls.length - 1].endsWith('/configure-ai'), 'Set and test a key from Setup');
  byId('testAI').click();
  await expect(() => byId('aiState').textContent === 'AI ready · fixture-model'
    && backendCalls[backendCalls.length - 1].endsWith('/test-ai'), 'Check the configured provider without project content');
  byId('revokeAiTerms').click();
  await expect(() => !localStorage.getItem('catbridge.openaiTermsVersion') && byId('revokeAiTerms').hidden, 'Allow revoking future AI processing');
  return 'Panel passed: guided AI setup, single and batch suggestion review, edited targets, QA, and explicit confirmation.';
}
