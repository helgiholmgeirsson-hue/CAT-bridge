/* Assignment discovery uses optional, read-only Google scopes. */
(function (root) {
  const R = root.CATReferences;
  const grantsKey = 'catbridge.googleSources';
  const scopes = {
    mail: 'https://www.googleapis.com/auth/gmail.readonly',
    drive: 'https://www.googleapis.com/auth/drive.readonly',
  };
  const mailHost = 'https://gmail.googleapis.com/gmail/v1/users/me';
  const driveHost = 'https://www.googleapis.com/drive/v3';
  const canonical = value => (value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const encoded = value => encodeURIComponent(value);

  function configured() {
    return Boolean(root.CATConfig.googleSources && root.chrome?.identity?.getAuthToken);
  }

  function grants() {
    return (localStorage.getItem(grantsKey) || '').split(',').filter(name => Object.hasOwn(scopes, name));
  }

  async function token(name, interactive) {
    const scope = scopes[name];
    if (!configured() || !scope) throw Error('Google sources are available in the configured Chrome build.');
    const result = await chrome.identity.getAuthToken({interactive, scopes: [scope], enableGranularPermissions: true});
    if (!result?.token || (result.grantedScopes && !result.grantedScopes.includes(scope))) throw Error('Google did not grant this read access.');
    return result.token;
  }

  async function connect(name) {
    await token(name, true);
    localStorage.setItem(grantsKey, [...new Set([...grants(), name])].join(','));
  }

  async function disconnect() {
    localStorage.removeItem(grantsKey);
    if (configured()) await chrome.identity.clearAllCachedAuthTokens();
  }

  async function get(url, credential, signal) {
    const result = await fetch(url, {headers: {Authorization: 'Bearer ' + credential}, credentials: 'omit', redirect: 'error', signal});
    if (result.status === 401) {
      await chrome.identity.removeCachedAuthToken({token: credential});
      throw Error('Reconnect the Google source in Setup.');
    }
    if (!result.ok) throw Error('Google returned HTTP ' + result.status + '.');
    return result;
  }

  async function body(response, maxBytes = 9 * 1024 * 1024) {
    if (!response.body) throw Error('Google returned an empty response.');
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      for (;;) {
        const {value, done} = await reader.read();
        if (done) break;
        size += value.length;
        if (size > maxBytes) throw Error('A Google reference exceeds the download limit.');
        chunks.push(value);
      }
    } finally { await reader.cancel().catch(() => {}); }
    return new Blob(chunks);
  }

  async function json(url, credential, signal) {
    return JSON.parse(await (await body(await get(url, credential, signal))).text());
  }

  function decode(value) {
    return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
  }

  function htmlBody(html) {
    const template = document.createElement('template');
    template.innerHTML = html;
    // The fragment stays inside an inert template. Only text and validated link strings are retained.
    template.content.querySelectorAll('script,style,form,svg,iframe,noscript,template,head').forEach(node => node.remove());
    template.content.querySelectorAll('br,p,div,li,tr,h1,h2,h3,h4').forEach(node => node.after(document.createTextNode('\n')));
    const links = [...template.content.querySelectorAll('a[href]')].map(node => R.httpsUrl(node.getAttribute('href'))?.href).filter(Boolean);
    return {text: R.cleanText(template.content.textContent), links: links.slice(0, 25)};
  }

  function parts(payload) {
    const pending = payload ? [payload] : [];
    const found = [];
    while (pending.length && found.length < 120) {
      const part = pending.shift();
      found.push(part);
      pending.push(...(part.parts || []).slice(0, 40));
    }
    return found;
  }

  function mailData(message) {
    const headers = new Map((message.payload?.headers || []).map(({name, value}) => [name.toLowerCase(), value]));
    const content = parts(message.payload);
    const plain = [], rich = [], attachments = [];
    for (const part of content) {
      const file = part.filename || '';
      if (file) {
        if ((R.formats.test(file) || /\.pdf$/i.test(file)) && part.body?.size <= R.maxFileBytes) attachments.push(part);
      } else if (part.body?.data && part.body.data.length < 500000) {
        const value = new TextDecoder().decode(decode(part.body.data));
        if (part.mimeType === 'text/plain') plain.push(value);
        if (part.mimeType === 'text/html') rich.push(htmlBody(value));
      }
    }
    const text = R.cleanText(plain.join('\n') || rich.map(part => part.text).join('\n'));
    const links = [...new Set([...R.textLinks(text), ...rich.flatMap(part => part.links)])].slice(0, 25);
    return {id: message.id, threadId: message.threadId, subject: headers.get('subject') || '',
      sender: headers.get('reply-to') || headers.get('from') || '', text, links, attachments,
      date: Number(message.internalDate) || 0};
  }

  function identity(job) {
    const title = (job.job || '').replace(/[-_][a-z]{2,3}(?:[-_][a-z]{2})?[-_][a-z]{2,3}(?:[-_][a-z]{2})?[-_][\w-]+\.mxliff$/i, '')
      .replace(/\.[a-z\d]{2,10}$/i, '');
    const project = (job.project || '').replace(/\s+[—|]\s+[^—|]*$/, '').trim();
    const names = [...new Set([title, project].map(name => name.replace(/["\\{}()<>\r\n]/g, ' ').trim()))]
      .filter(name => canonical(name).length >= 8 && canonical(name).split(' ').length >= 2).map(name => name.slice(0, 100));
    const id = /^[a-z\d_-]{6,80}$/i.test(job.jobId || '') ? job.jobId : '';
    return {id, names};
  }

  function assignmentMatch(message, job) {
    const direct = job.id && (message.links.some(link => new URL(link).pathname.split(/[/:]/).includes(job.id))
      || [message.subject, message.text].some(value => value.split(/[^\w-]+/).includes(job.id)));
    if (direct) return 3;
    const assignment = /\b(assigned|assignment|translation job|deadline|due|work order|handoff|opgave|frist)\b/i;
    if (!assignment.test(message.subject + '\n' + message.text)) return 0;
    const names = job.names.map(canonical);
    const subject = canonical(message.subject);
    const body = canonical(message.text);
    if (names.some(name => subject.includes(name))) return 2;
    return names.some(name => body.includes(name)) ? 1 : 0;
  }

  function contact(message) {
    const address = message.sender.match(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,63}\b/i)?.[0];
    if (!address || /^(?:no[-_]?reply|do[-_]?not[-_]?reply)@/i.test(address)) return null;
    const deadline = message.text.split('\n').map(line => line.trim()).find(line => line.length <= 220
      && /\b(deadline|due( date| by|:)|delivery date|frist)\b/i.test(line) && /\d/.test(line));
    return {address, subject: message.subject.replace(/[\r\n]/g, ' ').slice(0, 160), deadline: deadline || ''};
  }

  async function findEmail(job, signal, readFile) {
    const key = identity(job);
    if (!key.id && !key.names.length) return {sources: [], links: [], contact: null, issue: 'The editor did not expose a job identifier or distinctive file name.'};
    const credential = await token('mail', false);
    const search = [key.id && `"${key.id}"`, ...key.names.map(name => `"${name}"`)].filter(Boolean).join(' ');
    const list = await json(`${mailHost}/messages?maxResults=10&q=${encoded(`{${search}} -in:trash -in:spam -in:sent -in:drafts`)}`, credential, signal);
    const candidates = [];
    for (const {id} of (list.messages || []).slice(0, 10)) {
      signal.throwIfAborted();
      const record = await json(`${mailHost}/messages/${encoded(id)}?format=full`, credential, signal);
      if (record.labelIds?.some(label => label === 'SENT' || label === 'DRAFT')) continue;
      const message = mailData(record);
      const rank = assignmentMatch(message, key);
      if (rank) candidates.push({message, rank});
    }
    candidates.sort((a, b) => b.rank - a.rank || b.message.date - a.message.date);
    const chosen = candidates[0];
    if (!chosen) return {sources: [], links: [], contact: null, issue: 'No assignment message matched this job.'};
    if (chosen.rank === 1 && candidates.some(other => other !== chosen && other.message.threadId !== chosen.message.threadId)) {
      return {sources: [], links: [], contact: null, issue: 'Several emails matched this file name. Add the relevant link directly.'};
    }
    const message = chosen.message;
    const sources = message.text ? [{kind: 'assignment', title: message.subject.slice(0, 180) || 'Assignment email', text: message.text, links: message.links}] : [];
    const issues = [];
    for (const part of message.attachments.slice(0, 8)) {
      signal.throwIfAborted();
      try {
        const attachment = part.body.attachmentId
          ? await json(`${mailHost}/messages/${encoded(message.id)}/attachments/${encoded(part.body.attachmentId)}`, credential, signal) : part.body;
        const file = new File([decode(attachment.data)], part.filename);
        const source = await readFile(file);
        sources.push({...source, kind: 'attachment'});
      } catch (error) {
        if (signal.aborted) throw error;
        issues.push(part.filename.slice(0, 120) + ' · ' + error.message);
      }
    }
    return {sources, links: message.links, contact: contact(message), issues};
  }

  function driveLink(value) {
    const url = R.httpsUrl(value);
    if (!url || !['drive.google.com', 'docs.google.com'].includes(url.hostname)) return null;
    const id = url.pathname.match(/\/(?:d|folders)\/([A-Za-z0-9_-]{10,100})(?:\/|$)/)?.[1] || url.searchParams.get('id');
    return /^[A-Za-z0-9_-]{10,100}$/.test(id || '') ? id : null;
  }

  async function findDrive(links, job, signal, readFile) {
    const credential = await token('drive', false);
    const fields = 'id,name,mimeType,size,webViewLink';
    const files = new Map();
    const issues = [];
    const folder = 'application/vnd.google-apps.folder';
    const googleDoc = 'application/vnd.google-apps.document';
    const googleSheet = 'application/vnd.google-apps.spreadsheet';
    const list = async q => (await json(`${driveHost}/files?pageSize=80&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=${encoded('files(' + fields + ')')}&q=${encoded(q)}`, credential, signal)).files || [];
    const ids = [...new Set(links.map(driveLink).filter(Boolean))].slice(0, 8);
    const supported = file => [googleDoc, googleSheet].includes(file.mimeType) || R.formats.test(file.name) || /\.pdf$/i.test(file.name);
    async function register(file, depth = 0) {
      if (file.mimeType === folder) {
        const children = await list(`'${file.id}' in parents and trashed = false`);
        for (const child of children.filter(supported)) files.set(child.id, child);
        if (depth < 1) {
          for (const child of children.filter(item => item.mimeType === folder).slice(0, 3)) await register(child, depth + 1);
        }
      } else if (supported(file)) files.set(file.id, file);
    }
    for (const id of ids) {
      try { await register(await json(`${driveHost}/files/${encoded(id)}?fields=${encoded(fields)}&supportsAllDrives=true`, credential, signal)); }
      catch (error) { if (signal.aborted) throw error; issues.push('A linked Drive item · ' + error.message); }
    }
    if (!ids.length) {
      const key = identity(job).names[0];
      if (key) {
        const query = key.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
        const matches = await list(`trashed = false and name contains '${query}'`);
        for (const file of matches.filter(file => canonical(file.name).includes(canonical(key))).slice(0, 4)) await register(file);
      }
    }
    const sources = [];
    for (const file of [...files.values()].slice(0, 10)) {
      signal.throwIfAborted();
      try {
        if (Number(file.size) > R.maxFileBytes) throw Error('The file exceeds 6 MB.');
        const base = `${driveHost}/files/${encoded(file.id)}`;
        const exportMime = file.mimeType === googleDoc ? 'text/plain' : file.mimeType === googleSheet
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : '';
        const url = exportMime ? base + '/export?mimeType=' + encoded(exportMime) : base + '?alt=media&supportsAllDrives=true';
        const data = await body(await get(url, credential, signal), R.maxFileBytes);
        const suffix = file.mimeType === googleDoc ? '.txt' : file.mimeType === googleSheet ? '.xlsx' : '';
        const source = await readFile(new File([data], file.name + suffix));
        const link = R.httpsUrl(file.webViewLink);
        if (link) link.search = '';
        sources.push({...source, kind: 'drive', title: file.name.slice(0, 180), url: link?.href});
      } catch (error) {
        if (signal.aborted) throw error;
        issues.push(file.name.slice(0, 120) + ' · ' + error.message);
      }
    }
    return {sources, issues};
  }

  root.CATWorkspace = {configured, grants, connect, disconnect, findEmail, findDrive, driveLink, assignmentMatch, identity, contact};
})(globalThis);
