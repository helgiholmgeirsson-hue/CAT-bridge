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
  const bytes = value => btoa(Array.from(new TextEncoder().encode(value), char => String.fromCharCode(char)).join(''));
  const json = value => new Response(JSON.stringify(value), {status: 200, headers: {'Content-Type': 'application/json'}});
  const reply = 'To verify the fixture, this data stays within the test.';
  const message = {
    id: 'matched', threadId: 'thread1', internalDate: '100', payload: {
      mimeType: 'multipart/mixed', headers: [{name: 'Subject', value: 'Assignment • Winter layers'},
        {name: 'From', value: 'Automated <no-reply@example.test>'}, {name: 'Reply-To', value: 'Mia <mia@example.test>'}],
      parts: [{mimeType: 'text/plain', body: {data: bytes('Phrase job Job冬?\nhttps://cloud.memsource.com/web/job/Job123456/translate\nDeadline: 10 Dec at 14:00 CET\nhttps://drive.google.com/drive/folders/FolderExample123\nhttps://brand.example/da/collections')}} ,
        {mimeType: 'text/plain', filename: 'Instructions.txt', body: {size: 85, attachmentId: 'attachment1'}}],
    },
  };
  globalThis.chrome = {identity: {
    async getAuthToken({interactive, scopes}) { tokenRequests.push({interactive, scopes}); return {token: 'fixture-google-token', grantedScopes: scopes}; },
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
      if (url.pathname.endsWith('/messages')) {
        if (!url.searchParams.get('q').includes('Job123456')) throw Error('Scope the search to the job.');
        return json({messages: [{id: 'unrelated'}, {id: 'matched'}]});
      }
      if (url.pathname.endsWith('/unrelated')) return json({id: 'unrelated', threadId: 'junk', internalDate: '200', payload: {
        headers: [{name: 'Subject', value: 'Unrelated newsletter'}], body: {data: bytes('Latest news')}, mimeType: 'text/plain',
      }});
      if (url.pathname.endsWith('/matched')) return json(message);
      if (url.pathname.endsWith('/matched/attachments/attachment1')) return json({data: bytes('Use natural Danish in campaign copy.')});
    }
    if (url.hostname === 'www.googleapis.com') {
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
    connection() { return authorize?.searchParams.get('connection'); },
    rejectState() { badState = true; }};
}

async function testWorkspaceSources() {
  const {requests, tokenRequests, reply, connection, rejectState} = workspaceFixture;
  const assert = (condition, message) => { if (!condition) throw Error(message); };
  const abort = new AbortController();
  const job = {jobId: 'Job123456', job: 'Winter Layers-en-da-dk-MTP.mxliff'};
  await CATWorkspace.connect('mail');
  await CATWorkspace.connect('drive');
  const found = await CATWorkspace.findEmail(job, abort.signal, CATReferences.readFile);
  assert(found.contact.address === 'mia@example.test' && found.contact.deadline.includes('14:00 CET'), 'Use the matched message’s reply address and deadline.');
  assert(found.sources.length === 2 && found.sources[1].text === 'Use natural Danish in campaign copy.', 'Read the matched attachment.');
  assert(!requests.some(url => url.includes('unrelated/attachments')), 'Unmatched attachments must stay unread.');
  const drive = await CATWorkspace.findDrive(found.links, job, abort.signal, CATReferences.readFile);
  assert(drive.sources.length === 1 && drive.sources[0].text === reply && !drive.sources[0].url.includes('?'), 'Read only linked Drive references and sanitize the citation URL.');
  assert(tokenRequests.map(entry => entry.interactive).join(',') === 'true,true,false,false', 'Reuse the read grants during automatic discovery.');
  await CATWorkspace.disconnect();
  assert(!CATWorkspace.grants().length, 'Disconnect removes automatic source access.');

  await CATAccount.signIn();
  assert(connection() === 'google-oauth2', 'Google is the default managed sign-in connection.');
  assert((await CATAccount.session()).token.length === 128, 'Managed sign-in stores only the verified-flow session.');
  await chrome.storage.session.remove('catbridge.accountSession');
  assert((await CATAccount.resume()).token.length===128 && !connection(), 'A returning user reuses the provider session silently.');
  await CATAccount.signOut();
  assert(await CATAccount.resume() === null, 'Signing out clears both the active session and the return preference.');
  await CATAccount.signIn('email');
  assert(connection() === 'Username-Password-Authentication', 'Email uses the configured database connection.');
  await CATAccount.signOut();
  rejectState();
  let rejected = false;
  try { await CATAccount.signIn(); } catch { rejected = true; }
  assert(rejected && await CATAccount.session() === null, 'Reject callbacks with the wrong state before exchanging the code.');
  return 'Workspace integration passed: matched Gmail, linked Drive, reusable grants, drafts data, and PKCE session handling.';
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
  await wait(() => el('event').textContent === 'Discovery complete.' && !el('previewTask').disabled,
    'Attach the active Phrase frame and discover it without a click');
  if (el('workspace').hidden || !el('attach').hidden || scans() !== 1) throw Error('Discovery should attach the active job once.');

  nav('discovery');
  if (el('discovery').hidden || el('chat').hidden) throw Error('Discovery opens beside the persistent conversation.');
  nav('setup');
  const composer = el('composer').getBoundingClientRect();
  if (!el('discovery').hidden || el('setup').hidden || composer.height <= 0 || composer.bottom > window.innerHeight) {
    throw Error('Keep the composer onscreen when the Settings drawer is open.');
  }
  if (!el('localAISetup').hidden || el('managedAccount').hidden) throw Error('Managed Settings should omit local key fields.');

  el('modeChoices').querySelector('[data-mode="each"]').click();
  await wait(() => managedFixture.requests === 1 && !!el('proposalTarget1') && !el('previewTask').disabled, 'Use managed AI after accepting the terms');
  el('previewTask').click();
  await wait(() => managedFixture.requests === 2 && !!el('proposalTarget1') && !el('previewTask').disabled, 'Reuse the signed-in account and its consent');
  managedFixture.activateWebsite();
  await wait(() => !el('send').disabled, 'Keep the previous job while visiting a website');
  if (scans() !== 1 || !el('messages').textContent.includes('Reviewed fixture segments.')) {
    throw Error('Opening a reference website should preserve the attached job and chat.');
  }
  managedFixture.activateAnotherEditor();
  await wait(() => scans() === 2 && !el('send').disabled, 'Discover the newly active editor automatically');
  if (el('messages').textContent.includes('Reviewed fixture segments.')) throw Error('A new editor should start a fresh conversation.');

  nav('setup');
  el('signOutAccount').click();
  await wait(() => el('event').textContent === 'Signed out of CAT Bridge.' && !el('signInAccount').disabled,
    'Return to the welcome after signing out');
  if (!el('workspace').hidden || el('welcome').hidden) throw Error('Clear the old session and its job.');
  el('signInAccount').click();
  await wait(() => !el('startTerms').hidden && !el('continueBasic').disabled && managedFixture.requests === 2,
    'Keep the previous account’s consent separate from the new account');
  el('continueBasic').click();
  await wait(() => scans() === 3 && !el('send').disabled && managedFixture.requests === 2,
    'Allow an editor-only scan without accepting AI terms');
  return 'Managed panel passed: sign-in first, one-time terms, automatic editor Discovery, persistent chat, and Basic mode.';
}
