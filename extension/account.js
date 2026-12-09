/* Sign in to a managed CAT Bridge deployment using authorization code + PKCE. */
(function (root) {
  const config = root.CATConfig.account;
  const key = 'catbridge.accountSession';
  const previous = 'catbridge.previousSignIn';
  const until='catbridge.signInUntil', ownerKey='catbridge.referenceOwner';
  const duration=14*86400000;
  const deadline=()=>Number(localStorage.getItem(until)) || 0;
  let renewing=null;
  const encode = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  const random = size => encode(crypto.getRandomValues(new Uint8Array(size)));

  async function session() {
    if (!config) return null;
    if (deadline() && deadline()<=Date.now()) {await signOut();return null;}
    const saved = (await chrome.storage.session.get(key))[key];
    return saved?.expires > Date.now() + 15000 && typeof saved.token === 'string' ? saved : null;
  }

  async function signIn(provider = 'google', interactive = true) {
    if (!config || !chrome.identity?.launchWebAuthFlow) throw Error('Account sign-in is available in the managed Chrome build.');
    const redirect = chrome.identity.getRedirectURL('signin');
    const verifier = random(48);
    const state = random(32);
    const challenge = encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    const authorize = new URL('authorize', config.issuer);
    authorize.search = new URLSearchParams({
      client_id: config.clientId, redirect_uri: redirect, response_type: 'code', scope: 'openid',
      audience: config.audience, state, code_challenge_method: 'S256', code_challenge: challenge,
      ...(interactive ? {connection:provider === 'email' ? 'Username-Password-Authentication' : 'google-oauth2'} : {prompt:'none'}),
    });
    const returned = await chrome.identity.launchWebAuthFlow({url: authorize.href, interactive});
    const callback = returned && new URL(returned);
    const code = callback?.searchParams.get('code');
    if (!code || callback.origin + callback.pathname !== redirect || callback.searchParams.get('state') !== state) {
      throw Error('Sign-in was cancelled or the response could not be verified.');
    }
    const response = await fetch(new URL('oauth/token', config.issuer), {
      method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, credentials: 'omit', redirect: 'error',
      signal: AbortSignal.timeout(20000),
      body: new URLSearchParams({grant_type: 'authorization_code', client_id: config.clientId, code,
        code_verifier: verifier, redirect_uri: redirect}),
    });
    if (!response.ok) throw Error('The sign-in service could not finish connecting your account.');
    const result = await response.json();
    const lifetime = Math.min(Number(result.expires_in), 86400);
    if (result.token_type?.toLowerCase() !== 'bearer' || !/^[\w.-]{40,16000}$/.test(result.access_token || '')
      || !Number.isFinite(lifetime) || lifetime <= 30) throw Error('The sign-in service returned an invalid session.');
    const end=interactive || !deadline()?Date.now()+duration:deadline();
    if (end<=Date.now()) throw Error('Sign in again to start a new session.');
    localStorage.setItem(until,String(end));
    const saved = {token: result.access_token, expires: Math.min(end,Date.now() + lifetime * 1000)};
    await chrome.storage.session.set({[key]: saved});
    localStorage.setItem(previous,provider);
    return saved;
  }

  async function resume() {
    const saved=await session();
    if (saved || !config) return saved;
    const provider=localStorage.getItem(previous);
    if (!['google','email'].includes(provider)) return null;
    renewing ??= signIn(provider,false).catch(()=>null).finally(()=>{renewing=null;});
    return renewing;
  }

  async function signOut() {
    const owner=localStorage.getItem(ownerKey);
    if(owner) await root.CATReferenceStore?.signOut(owner);
    localStorage.removeItem(until);localStorage.removeItem(ownerKey);
    localStorage.removeItem(previous);
    if (config) await chrome.storage.session.remove(key);
  }

  root.CATAccount = {config, session, resume, signIn, signOut,deadline,
    setOwner:id=>{if(typeof id==='string' && id) {
      localStorage.setItem(ownerKey,id);
      if (!deadline()) localStorage.setItem(until,String(Date.now()+duration));
    }}};
})(globalThis);
