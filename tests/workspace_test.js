/* Deterministic browser fixtures for account sign-in and connected project references. */
function mockWorkspace() {
  const cfg = {api: 'https://bridge.example', issuer: 'https://identity.example/',
    clientId: 'native-client', audience: 'https://bridge.example'};
  globalThis.CATConfig = {googleSources: true, account: cfg};
  const session = new Map();
  const requests = [];
  const tokenRequests = [];
  let authorize;
  let badState = false;
  let googleEmail = 'translator@example.test';
  let ambiguousMail = false;
  let allowDrive = true;
  const bytes = value => btoa(Array.from(new TextEncoder().encode(value), char => String.fromCharCode(char)).join(''));
  const json = value => new Response(JSON.stringify(value), {status: 200, headers: {'Content-Type': 'application/json'}});
  const reply = 'To verify the fixture, this data stays within the test.';
  const message = {
    id: 'matched', threadId: 'thread1', internalDate: '100', payload: {
      mimeType: 'multipart/mixed', headers: [{name: 'Subject', value: 'Assignment • Winter layers'},
        {name: 'From', value: 'Automated <no-reply@example.test>'}, {name: 'Reply-To', value: 'Mia <mia@example.test>'}],
      parts: [{mimeType: 'text/plain', body: {data: bytes('Phrase job Job冬?\nhttps://cloud.memsource.com/web/job/Job123456/translate\nDeadline: 10 Dec at 14:00 CET\nhttps://drive.google.com/drive/folders/OldFolderExample123\nhttps://brand.example/da/collections')}} ,
        {mimeType: 'text/plain', filename: 'Instructions.txt', body: {size: 85, attachmentId: 'attachment1'}}],
    },
  };
  function followUp(id, date, text, labelIds = []) {
    return {id, threadId:'thread1', internalDate:String(date), labelIds, payload:{mimeType:'text/plain',
      headers:[{name:'Subject',value:'Re: Assignment • Winter layers'}, {name:'From',value:'Mia <mia@example.test>'}],
      body:{data:bytes(text)}}};
  }
  const followup = followUp('updated',300,'The new deadline is 12 Dec at 17:00 CET.\nUse this folder instead: https://drive.google.com/drive/folders/FolderExample123?resourcekey=SharedFixtureKey\nSee also https://workroom.sharepoint.com/sites/fixture\n\nOn Tuesday, Mia wrote:\nDeadline: 10 Dec at 14:00 CET');
  const asking = followUp('query',360,'Could the deadline move to 14 Dec?');
  const otherJob = followUp('other',400,'Another project: https://cloud.memsource.com/web/job/Other123456/translate\nDeadline: 26 Dec');
  const sent = followUp('outgoing',350,'Deadline: 29 Dec', ['SENT']);
  globalThis.chrome = {identity: {
    async getAuthToken({interactive, scopes}) { tokenRequests.push({interactive, scopes}); return {token: 'fixture-google-token', grantedScopes: scopes.filter(s => allowDrive || !s.includes('drive.readonly'))}; },
    getRedirectURL: path => 'https://extension-fixture.chromiumapp.org/' + path,
    async launchWebAuthFlow({url}) {
      authorize = new URL(url);
      const redirect = new URL(authorize.searchParams.get('redirect_uri'));
      redirect.search = 'code=ExampleCode&state=' + (badState ? 'wrong-state' : authorize.searchParams.get('state'));
      return redirect.href;
    },
    async clearAllCachedAuthTokens() {}, async removeCachedAuthToken() {},
  }, storage: {session: {
    async get(key) { return {[key]: session.get(key)}; },
    async set(values) { for (const [key, value] of Object.entries(values)) session.set(key, value); },
    async remove(key) { session.delete(key); },
  }}};
  globalThis.fetch = async (input, options) => {
    const url = new URL(input);
    if (options.credentials !== 'omit' || options.redirect !== 'error') throw Error('The service must omit ambient credentials.');
    requests.push(url.href);
    if (url.origin === cfg.issuer.slice(0, -1) && url.pathname === '/oauth/token') {
      const verifier = options.body.get('code_verifier');
      const challenge = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
      const expected = btoa(String.fromCharCode(...challenge)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
      if (authorize.searchParams.get('code_challenge') !== expected || authorize.searchParams.get('code_challenge_method') !== 'S256'
        || options.body.get('code') !== 'ExampleCode') throw Error('PKCE must bind the exchanged code.');
      return json({token_type: 'Bearer', access_token: 'a'.repeat(128), expires_in: 3600});
    }
    if (options.headers.Authorization !== 'Bearer fixture-google-token') throw Error('Google calls require the scoped fixture token.');
    if (url.hostname === 'gmail.googleapis.com') {
      if (url.pathname.endsWith('/profile')) return json({emailAddress:googleEmail});
      if (url.pathname.endsWith('/threads/thread1')) return json({id:'thread1', messages:[otherJob, asking, message, followup, sent]});
      if (url.pathname.endsWith('/second')) return json({...message,id:'second',threadId:'thread2'});
      if (url.pathname.endsWith('/messages')) {
        if (!url.searchParams.get('q').includes('Job123456')) throw Error('Scope the search to the job.');
        return json({messages: [{id:'unrelated'}, {id:'matched'}, ...(ambiguousMail ? [{id:'second'}] : [])]});
      }
      if (url.pathname.endsWith('/unrelated')) return json({id: 'unrelated', threadId: 'junk', internalDate: '200', payload: {
        headers: [{name: 'Subject', value: 'Unrelated newsletter'}], body: {data: bytes('Latest news')}, mimeType: 'text/plain',
      }});
      if (url.pathname.endsWith('/matched')) return json(message);
      if (url.pathname.endsWith('/matched/attachments/attachment1')) return json({data: bytes('Use natural Danish in campaign copy.')});
    }
    if (url.hostname === 'www.googleapis.com') {
      if (url.pathname.endsWith('/about')) return json({user:{emailAddress:googleEmail}});
      if (url.pathname.endsWith('/files/FolderExample123') && options.headers['X-Goog-Drive-Resource-Keys'] !== 'FolderExample123/SharedFixtureKey') throw Error('Missing reference-folder resource key.');
      if (url.pathname.endsWith('/files/FolderExample123')) return json({id: 'FolderExample123', name: 'Project folder', mimeType: 'application/vnd.google-apps.folder'});
      if (url.pathname.endsWith('/files') && url.searchParams.get('q').includes("'FolderExample123' in parents")) {
        return json({files: [{id: 'RelatedFile001', name: 'Brand voice', mimeType: 'application/vnd.google-apps.document',
          webViewLink: 'https://docs.google.com/document/d/RelatedFile001/edit?private=fixture'}]});
      }
      if (url.pathname.endsWith('/files/RelatedFile001/export') && url.searchParams.get('mimeType') === 'text/plain') return new Response(reply);
    }
    throw Error('Unexpected network action in Discovery fixture.');
  };
  localStorage.removeItem('catbridge.googleSources');
  globalThis.workspaceFixture = {requests, tokenRequests, reply,
    useEmail: value => { googleEmail = value; }, ambiguous: value => { ambiguousMail = value; }, allowDrive: value => { allowDrive = value; },
    connection() { return authorize?.searchParams.get('connection'); },
    rejectState() { badState = true; }};
}

async function testWorkspaceSources() {
  const {requests, tokenRequests, reply, connection, rejectState} = workspaceFixture;
  const assert = (condition, message) => { if (!condition) throw Error(message); };
  const abort = new AbortController();
  const job = {jobId: 'Job123456', job: 'Winter Layers-en-da-dk-MTP.mxliff'};
  CATWorkspace.setOwner('fixture-account');
  await CATWorkspace.connect('both');
  assert(!CATWorkspace.grants().length && CATWorkspace.pendingConnection().email === 'translator@example.test', 'Verify the work mailbox before any job search.');
  CATWorkspace.acceptConnection();
  const found = await CATWorkspace.findEmail(job, abort.signal, CATReferences.readFile);
  assert(found.contact.address === 'mia@example.test' && found.contact.deadline.includes('12 Dec at 17:00'), 'Use the latest client deadline, excluding quotations and questions.');
  const letters = found.sources.filter(s => s.kind === 'assignment');
  assert(letters.length === 3 && !letters.some(s => s.text.includes('29 Dec') || s.text.includes('26 Dec')), 'Exclude outgoing mail and the next job in the thread.');
  assert(new Set(letters.map(s => CATReferences.sourceUrl(s.url).href)).size === 3 &&
    CATReferences.sourceUrl(letters[0].url).hash === '#all/query', 'Citations must open each message.');
  assert(found.sources.some(s => s.kind === 'attachment' && s.text === 'Use natural Danish in campaign copy.'), 'Read the matched attachment.');
  assert(!requests.some(url => url.includes('unrelated/attachments')) && !found.links.some(link=>link.includes('OldFolder')), 'Skip obsolete Drive links and unrelated attachments.');
  const drive = await CATWorkspace.findDrive(found.links, job, abort.signal, CATReferences.readFile);
  assert(drive.sources.length === 1 && drive.sources[0].text === reply && !drive.sources[0].url.includes('?'), 'Read the linked Drive guide and retain a direct source citation.');
  const proof = CATReferences.evidence(drive.sources.map((s,i)=>({...s,id:'ref-'+i})), [{source:'winter',target:'vinter'}]);
  assert(proof[0].passages[0].line === 1 && proof[0].passages[0].text === reply, 'Provide the exact line as review evidence.');
  assert(tokenRequests.map(entry=>entry.interactive).join(',') === 'true,false,false','Ask for both read grants once.');
  workspaceFixture.ambiguous(true);
  const tie = await CATWorkspace.findEmail(job, abort.signal, CATReferences.readFile);
  assert(tie.choices.length === 2 && !tie.sources.length && !tie.contact, 'A tied assignment waits for a choice.');
  const selected = await CATWorkspace.findEmail(job, abort.signal, CATReferences.readFile, 'thread1');
  assert(selected.contact.address === found.contact.address, 'The chosen assignment resumes Discovery.');
  workspaceFixture.useEmail('other@example.test');
  const before = requests.filter(url=>url.includes('/messages?')).length;
  let changedAccount = false;
  try { await CATWorkspace.findEmail(job, abort.signal, CATReferences.readFile); } catch { changedAccount = true; }
  assert(changedAccount && requests.filter(url=>url.includes('/messages?')).length === before, 'Block mailbox changes before searching.');
  CATWorkspace.setOwner('another-cat-account');
  assert(!CATWorkspace.grants().length, 'CAT Bridge users have separate work-account grants.');
  CATWorkspace.setOwner('fixture-account');
  await CATWorkspace.disconnect();
  assert(!CATWorkspace.grants().length, 'Disconnect removes automatic access.');
  workspaceFixture.allowDrive(false);
  await CATWorkspace.connect('both');
  CATWorkspace.acceptConnection();
  assert(CATWorkspace.grants().join(',') === 'mail','Honor partial Google consent.');
  assert(CATWorkspace.externalFolder('https://team.sharepoint.com/sites/project') === 'SharePoint', 'Identify private Microsoft references.');
  await CATWorkspace.disconnect();

  await CATAccount.signIn();
  assert(connection() === 'google-oauth2', 'Google is the default managed sign-in connection.');
  assert((await CATAccount.session()).token.length === 128, 'Managed sign-in stores only the verified-flow session.');
  const sessionDeadline=CATAccount.deadline();
  await chrome.storage.session.remove('catbridge.accountSession');
  assert((await CATAccount.resume()).token.length===128 && !connection(), 'A returning user reuses the provider session silently.');
  assert(CATAccount.deadline()===sessionDeadline, 'Silent renewal cannot extend the 14-day window.');
  await CATAccount.signOut();
  assert(await CATAccount.resume() === null, 'Signing out clears both the active session and the return preference.');
  assert(!CATAccount.deadline(), 'Signing out clears the session deadline.');
  await CATAccount.signIn('email');
  assert(connection() === 'Username-Password-Authentication', 'Email uses the configured database connection.');
  await CATAccount.signOut();
  rejectState();
  let rejected = false;
  try { await CATAccount.signIn(); } catch { rejected = true; }
  assert(rejected && await CATAccount.session() === null, 'Reject callbacks with the wrong state before exchanging the code.');
  return 'Workspace integration passed: matched Gmail, linked Drive, reusable grants, drafts data, and PKCE session handling.';
}

async function testWorkspacePanel() {
  const $ = id => document.getElementById(id);
  const job = {jobId:'Job123456',job:'Winter Layers-en-da-dk-MTP.mxliff',attachment:1};
  let done = Promise.resolve();
  const links = [];
  const panel = CATSourcePanel.create({current:()=>job, editorOnly:()=>false, event:()=>{}, onContextChange:()=>{},
    guard:fn=>{done=Promise.resolve().then(fn);}, request:async(path,input)=>{
      if (path !== '/discover-links') throw Error('Unexpected public service.');
      links.push(...input.links);
      return {sources:[],issues:[]};
    }});
  CATWorkspace.setOwner('panel-fixture');
  await panel.setMode('full');
  const button = (root,label) => [...$(root).querySelectorAll('button')].find(b=>b.textContent===label);
  button('discoverySourceAccess','Connect work account').click();
  await done;
  if (!$('discoverySourceAccess').textContent.includes('translator@example.test') || $('referenceSources').children.length) throw Error('Show the Google identity before importing.');
  workspaceFixture.ambiguous(true);
  button('discoverySourceAccess','Use this account').click();
  await done;
  if ($('assignmentChoices').hidden || $('referenceSources').children.length || !$('assignmentContact').hidden) throw Error('Wait for a thread selection.');
  $('assignmentChoices').querySelector('button').click();
  await done;
  if ($('privateReferences').hidden || links.some(url=>url.includes('sharepoint')) || !links.includes('https://brand.example/da/collections')) throw Error('Private links stay local and company pages are read.');
  if ($('contactDeadline').querySelector('a')?.hash !== '#all/updated' || !$('contactDeadline').textContent.includes('17:00')) throw Error('Open the latest deadline email.');
  const sources = [...$('referenceSources').querySelectorAll('a')];
  if (!sources.some(a=>a.href.includes('docs.google.com')) || !sources.some(a=>a.hash==='#all/updated')) throw Error('Open the exact Drive file and follow-up.');
  button('settingsSourceAccess','Disconnect Google sources').click();
  await done;
  if ($('referenceSources').children.length || !$('privateReferences').hidden || !$('assignmentContact').hidden) throw Error('Disconnect clears connected findings.');
  panel.reset();
  await panel.setMode('basic');
  const file = (name, value) => ({isFile:true, name, fullPath:'/Reference set/Rules/'+name,
    file: ok => ok(new File([value],name))});
  const entries = [[file('Style.txt','Keep the registered name.')], [file('Terms.txt','Use the approved term.')], []];
  const folder = {isDirectory:true,name:'Reference set',createReader:()=>({readEntries:ok=>ok(entries.shift())})};
  $('referenceDrop').ondrop({preventDefault(){},dataTransfer:{items:[{kind:'file',webkitGetAsEntry:()=>folder}]}});
  await done;
  if (panel.mode()!=='enhanced' || !panel.hasReferences() || $('referenceSources').children.length!==2
      || !$('referenceSources').textContent.includes('Reference set/Rules/Terms.txt')) throw Error('Read every drop batch and keep relative paths');
  const excerpts=panel.evidence([{source:'registered name',target:''}]).flatMap(source=>source.passages);
  if (!excerpts.some(p=>p.text==='Keep the registered name.')) throw Error('Dropped file text must reach review evidence');
  $('references').value='Keep product names.';
  $('references').dispatchEvent(new Event('input'));
  const all=$('includeAllReferences');
  if (!all.checked || $('includedCount').textContent!=='3 of 3 included') throw Error('List files and pasted instructions together.');
  all.click();
  await done;
  if (panel.hasReferences() || panel.referenceText() || panel.evidence([]).length || all.indeterminate) throw Error('Exclude all material from both review input channels.');
  $('referenceSources').querySelector('input').click();
  await done;
  if (!all.indeterminate || panel.evidence([]).length!==1 || panel.referenceText()) throw Error('Include one file without including pasted instructions.');
  all.click();
  await done;
  if (!all.checked || panel.referenceText()!=='Keep product names.' || panel.evidence([]).length!==2) throw Error('Include all from a mixed selection.');
  return 'Full Discovery panel passed: account picker, thread choice, private links, source citations and disconnect.';
}

function mockManagedPanel() {
  const {editorCalls, activateWebsite, activateAnotherEditor} = mockProposalWorkflow();
  globalThis.CATConfig = {account: {api: 'https://bridge.example', issuer: 'https://identity.example/',
    clientId: 'native-client', audience: 'https://bridge.example'}};
  const sessions = new Map();
  const calls = {requests: 0, logins: 0, health: 0, editorCalls, activateWebsite, activateAnotherEditor};
  chrome.identity = {
    getRedirectURL: path => 'https://extension-fixture.chromiumapp.org/' + path,
    async launchWebAuthFlow({url}) {
      calls.logins++;
      const login = new URL(url);
      const callback = new URL(login.searchParams.get('redirect_uri'));
      callback.searchParams.set('state', login.searchParams.get('state'));
      callback.searchParams.set('code', 'fixture-code');
      return callback.href;
    },
  };
  chrome.storage = {session: {
    async get(key) { return {[key]: sessions.get(key)}; },
    async set(entries) { for (const [key, value] of Object.entries(entries)) sessions.set(key, value); },
    async remove(key) { sessions.delete(key); },
  }};
  const consentIds = ['a'.repeat(32), 'b'.repeat(32)];
  consentIds.forEach(id => localStorage.removeItem('catbridge.openaiTermsVersion:' + id));
  globalThis.fetch = async (input, options) => {
    const url = new URL(input);
    if (url.origin === 'https://identity.example' && url.pathname === '/oauth/token') {
      return new Response(JSON.stringify({token_type: 'Bearer', access_token: 'a'.repeat(128), expires_in: 3600}));
    }
    if (url.origin === 'https://bridge.example' && url.pathname === '/health') {
      if (options.headers?.Authorization) throw Error('The health check must omit credentials.');
      calls.health++;
      if (calls.health===1) return new Response('<title>Starting service</title>');
      return new Response(JSON.stringify({ok:true}));
    }
    if (url.origin !== 'https://bridge.example' || options.headers.Authorization !== 'Bearer ' + 'a'.repeat(128)) {
      throw Error('Managed requests must use only the account session.');
    }
    if (url.pathname === '/pair') return new Response(JSON.stringify({ok:true, apiConfigured:true, consentId: consentIds[calls.logins - 1]}));
    if (url.pathname === '/chat') {
      calls.requests++;
      const request=JSON.parse(options.body);
      return new Response(JSON.stringify({answer:'Reviewed fixture segments.',proposals:[],
        reviews:request.segments.map(row=>({id:row.id,decision:'keep',reason:'The current target matches the source.'}))}));
    }
    throw Error('Unexpected managed route.');
  };
  globalThis.managedFixture = calls;
}

async function testManagedPanel() {
  const el = id => document.getElementById(id);
  const nav = tab => document.querySelector(`[data-tab="${tab}"]`).click();
  const scans = () => managedFixture.editorCalls.filter(op => op === 'discover').length;
  async function wait(condition, label) {
    for (let i = 0; i < 120; i++) {
      if (condition()) return;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw Error(label + ' · ' + el('event').textContent);
  }
  await wait(() => !el('welcome').hidden && !el('signInAccount').disabled, 'Show the managed welcome');
  if (!el('workspace').hidden || el('signInAccount').textContent !== 'Continue with Google'
    || managedFixture.editorCalls.length) {
    throw Error('Sign-in belongs on the first screen, before editor activity.');
  }
  el('signInAccount').click();
  await wait(() => !el('startTerms').hidden && !el('acceptStartTerms').disabled && managedFixture.requests === 0,
    'Show the account’s one-time AI terms as the next step');
  if (managedFixture.health<2 || managedFixture.logins!==1) throw Error('Wait for hosting to start without repeating Google sign-in.');
  if (!el('workspace').hidden || scans()) throw Error('Keep Discovery behind the initial choices.');
  el('acceptStartTerms').click();
  await wait(() => el('activity').dataset.state === 'waiting' && !el('referencePrompt').hidden && !el('promptSkip').disabled,
    'Attach the active Phrase frame and discover it without a click');
  if (el('workspace').hidden || !el('attach').hidden || scans() !== 1) throw Error('Discovery should attach the active job once.');

  if (el('referencePrompt').hidden || !el('linguistIntro').hidden
      || !el('promptDetail').textContent.includes("Editor reviewed.")) throw Error('Offer references without claiming to have read any.');
  el('promptSkip').click();
  nav('discovery');
  if (el('discovery').hidden || el('chat').hidden) throw Error('Discovery opens beside the persistent conversation.');
  nav('setup');
  const composer = el('composer').getBoundingClientRect();
  if (!el('discovery').hidden || el('setup').hidden || composer.height <= 0 || composer.bottom > window.innerHeight) {
    throw Error('Keep the composer onscreen when the Settings drawer is open.');
  }
  if (!el('localAISetup').hidden || el('managedAccount').hidden) throw Error('Managed Settings should omit local key fields.');

  el('closeTool').click();
  el('modeChoices').querySelector('[data-mode="each"]').click();
  await wait(() => managedFixture.requests === 1 && el('questionTitle').textContent.includes('need no edits') && !el('previewTask').disabled, 'Group unchanged targets after review');
  if (el('proposalTarget1') || el('messages').textContent.includes('Reviewed fixture segments.')) throw Error('Keep no-change rows and duplicate summaries out of review.');
  [...el('questionChoices').querySelectorAll('button')].find(button=>button.textContent==='Later').click();
  await wait(() => el('question').hidden && !el('previewTask').disabled, 'Resume after deferring confirmation');
  el('previewTask').click();
  if (el('previewTask').getAttribute('aria-busy') !== 'true') throw Error('Preview must indicate progress immediately.');
  if (el('activity').dataset.state!=='working' || el('activity').querySelectorAll('.activity-mark i').length!==3)
    throw Error('Show the three-dot thinking indicator while preparing suggestions.');
  await wait(() => managedFixture.requests === 2 && el('questionTitle').textContent.includes('need no edits') && !el('previewTask').disabled, 'Reuse the signed-in account and its consent');
  managedFixture.activateWebsite();
  await wait(() => !el('send').disabled, 'Keep the previous job while visiting a website');
  if (scans() !== 1 || el('question').hidden || !el('questionTitle').textContent.includes('need no edits')) {
    throw Error('Opening a reference website should preserve the attached job and chat.');
  }
  managedFixture.activateAnotherEditor();
  await wait(() => scans() === 2 && !el('send').disabled, 'Discover the newly active editor automatically');
  if (!el('question').hidden || el('proposalTarget1') || el('referencePrompt').hidden) throw Error('Ask again after fresh Discovery when there is still no material.');

  el('discoveryDefault').value='full';
  el('discoveryDefault').dispatchEvent(new Event('change'));
  CATWorkspace.grants=()=>['mail'];
  const getMail=async job=>({
    sources:job.jobId==='Unreadable' ? [] : [{kind:'attachment', messageId:'fixture-letter',
      title:'Terms.txt', text:'Use the approved name.'}], links:[],
    issues:job.jobId==='Unreadable' ? ['The attachment could not be read.'] : [],
  });
  let releaseMail;
  CATWorkspace.findEmail=async job=>{
    await new Promise(resolve=>{releaseMail=resolve;});
    return getMail(job);
  };
  managedFixture.activateAnotherEditor('AutoFound');
  await wait(()=>Boolean(releaseMail),'Start the selected reference search');
  if (scans()!==3 || !el('referencePrompt').hidden || el('activity').dataset.state!=='working')
    throw Error('Read the editor before searching references and defer the choice until the search finishes.');
  releaseMail();
  CATWorkspace.findEmail=getMail;
  await wait(()=>!el('linguistIntro').hidden && !el('send').disabled, 'Greet after an automatic import without a manual upload');
  if (el('introText').textContent!=="I've read the reference material, now I'm all set and ready!"
      || !el('referencePrompt').hidden || el('message').placeholder!=='How can I help?') throw Error('Use the agreed English copy.');
  el('jobReferences').click();
  const check=el('referenceSources').querySelector('input');
  check.click();
  await wait(()=>!el('send').disabled && !check.checked, 'Exclude the discovered reference');
  el('continueReview').click();
  managedFixture.activateAnotherEditor();
  await wait(()=>scans()===4 && !el('send').disabled, 'Rediscover the same assignment');
  if (!el('linguistIntro').hidden || !el('referencePrompt').hidden) throw Error('A repeated scan must respect the job’s selections and introduction.');
  el('jobReferences').click();
  if (el('includedCount').textContent!=='0 of 1 included') throw Error('Keep exclusions when automatic Discovery reads the file again.');
  el('continueReview').click();
  managedFixture.activateAnotherEditor('Unreadable');
  await wait(()=>scans()===5 && !el('send').disabled, 'Finish a partial reference search');
  if (el('referencePrompt').hidden || !el('linguistIntro').hidden || !el('promptDetail').textContent.includes("sources need attention")) throw Error('Offer the empty-material path when the only source failed.');
  el('promptSkip').click();

  nav('setup');
  el('signOutAccount').click();
  await wait(() => el('event').textContent === 'Signed out of CAT Bridge.' && !el('signInAccount').disabled,
    'Return to the welcome after signing out');
  if (!el('workspace').hidden || el('welcome').hidden) throw Error('Clear the old session and its job.');
  el('signInAccount').click();
  await wait(() => !el('startTerms').hidden && !el('continueBasic').disabled && managedFixture.requests === 2,
    'Keep the previous account’s consent separate from the new account');
  el('continueBasic').click();
  await wait(() => scans() === 6 && !el('send').disabled && managedFixture.requests === 2,
    'Allow an editor-only scan without accepting AI terms');
  if (el('referencePrompt').hidden || !el('linguistIntro').hidden || el('promptAdd').textContent!=='Sign in to add material')
    throw Error('Offer the optional reference step without claiming access in a Basic-only session.');
  el('promptSkip').click();
  await wait(()=>el('referencePrompt').hidden && managedFixture.requests===2,'Continue Basic without sending data.');
  return 'Managed panel passed: sign-in first, one-time terms, automatic editor Discovery, persistent chat, and Basic mode.';
}
