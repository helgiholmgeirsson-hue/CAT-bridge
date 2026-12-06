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
  let owner = root.CATConfig.account ? '' : 'local';
  let pending = null;

  function configured() {
    return Boolean(root.CATConfig.googleSources && root.chrome?.identity?.getAuthToken);
  }

  function setOwner(value) {
    if (owner !== value) pending = null;
    owner = value || '';
  }

  function connection() {
    if (!owner) return null;
    try {
      const saved = JSON.parse(localStorage.getItem(grantsKey + ':' + owner));
      return saved && typeof saved.email === 'string' && Array.isArray(saved.services) ? saved : null;
    } catch { return null; }
  }

  const grants = () => connection()?.services || [];

  async function authorize(names, interactive) {
    if (!configured() || !owner) throw Error('Sign in to CAT Bridge to connect Google sources.');
    const result = await chrome.identity.getAuthToken({interactive, scopes: names.map(name => scopes[name]), enableGranularPermissions: true});
    const services = names.filter(name => !result.grantedScopes || result.grantedScopes.includes(scopes[name]));
    if (!result.token || !services.length) throw Error('Google did not grant the requested read access.');
    return {token: result.token, services};
  }

  async function googleAddress(name, credential, signal) {
    const url = name === 'mail' ? mailHost + '/profile' : driveHost + '/about?fields=user(emailAddress)';
    const data = await json(url, credential, signal);
    const address = (name === 'mail' ? data.emailAddress : data.user?.emailAddress)?.trim().toLowerCase();
    if (!address || !/^[^\s@]+@[^\s@]+$/.test(address)) throw Error('Google did not identify this work account.');
    return address;
  }

  async function connect(name) {
    pending = null;
    const forOwner = owner;
    const names = name === 'both' ? ['mail', 'drive'] : [name];
    if (names.some(item => !Object.hasOwn(scopes, item))) throw Error('Choose a Google source.');
    const access = await authorize(names, true);
    const addresses = await Promise.all(access.services.map(service => googleAddress(service, access.token, AbortSignal.timeout(15000))));
    if (owner !== forOwner) throw Error('The CAT Bridge account changed.');
    const email = addresses[0];
    if (addresses.some(address => address !== email) || (connection() && connection().email !== email)) {
      throw Error('These sources belong to different accounts. Choose the Chrome profile for your work account.');
    }
    pending = {email, services: [...new Set([...grants(), ...access.services])]};
    if (connection()?.email === email) acceptConnection();
    return email;
  }

  function acceptConnection() {
    if (!pending || !owner) throw Error('Connect a Google account first.');
    localStorage.setItem(grantsKey + ':' + owner, JSON.stringify(pending));
    pending = null;
  }

  async function token(name, signal) {
    const saved = connection();
    if (!saved?.services.includes(name)) throw Error('Connect this Google source in Full Discovery.');
    const access = await authorize([name], false);
    const email = await googleAddress(name, access.token, signal);
    if (connection()?.email !== email || saved.email !== email) {
      throw Error('The Google work account changed. Reconnect before using this source.');
    }
    return access.token;
  }

  async function disconnect() {
    pending = null;
    if (owner) localStorage.removeItem(grantsKey + ':' + owner);
    localStorage.removeItem(grantsKey);
    if (configured()) await chrome.identity.clearAllCachedAuthTokens();
  }

  async function get(url, credential, signal, resource = '') {
    const headers = {Authorization: 'Bearer ' + credential};
    if (resource && url.startsWith(driveHost + '/')) headers['X-Goog-Drive-Resource-Keys'] = resource;
    const result = await fetch(url, {headers, credentials: 'omit', redirect: 'error', signal});
    if (result.status === 401) {
      await chrome.identity.removeCachedAuthToken({token: credential});
      throw Error('Reconnect the Google source in Setup.');
    }
    if (!result.ok) {
      const error = await result.json().catch(() => ({}));
      const reason = error.error?.errors?.[0]?.reason || error.error?.details?.find(item => item.reason)?.reason;
      if (['accessNotConfigured', 'SERVICE_DISABLED'].includes(reason)) {
        throw Error((url.startsWith(mailHost) ? 'Gmail API' : 'Google Drive API') + ' needs to be enabled in the CAT Bridge Google project.');
      }
      if (result.status === 403 || result.status === 404) throw Error('This Google account could not access the requested resource.');
      throw Error('Google returned HTTP ' + result.status + '.');
    }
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

  async function json(url, credential, signal, resource) {
    return JSON.parse(await (await body(await get(url, credential, signal, resource))).text());
  }

  function decode(value) {
    return Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), char => char.charCodeAt(0));
  }

  function htmlBody(html) {
    const template = document.createElement('template');
    template.innerHTML = html;
    // The fragment stays inside an inert template. Only text and validated link strings are retained.
    template.content.querySelectorAll('script,style,form,svg,iframe,noscript,template,head,blockquote,.gmail_quote').forEach(node => node.remove());
    for (const link of template.content.querySelectorAll('a[href]')) {
      const url = R.httpsUrl(link.getAttribute('href'));
      if (url) link.append(' <' + url.href + '>');
    }
    template.content.querySelectorAll('br,p,div,li,tr,h1,h2,h3,h4').forEach(node => node.after(document.createTextNode('\n')));
    return freshText(template.content.textContent);
  }

  function freshText(value) {
    const lines = value.replace(/\r\n?/g, '\n').split('\n');
    const end = lines.findIndex((line, i) => /^\s*(?:>|[-_]{5,}\s*$|[- ]{2,}(?:Original Message|Oprindelig meddelelse|Forwarded message)|On .{3,400} wrote:\s*$|Den .{3,400} skrev.{0,80}:$)/i.test(line)
      || /^\s*(?:From|Fra|Von):\s*\S/i.test(line) && lines.slice(i+1,i+5).some(next => /^\s*(?:Sent|Sendt|Gesendet|To|Til):/i.test(next)));
    return R.cleanText((end < 0 ? lines : lines.slice(0, end)).join('\n'));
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
    const text = freshText(plain.join('\n')) || rich.join('\n');
    const links = [...new Set([...R.textLinks(text), ...rich.flatMap(R.textLinks)])].slice(0, 25);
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
    const assignment = /\b(assigned|assignment|translation (?:job|request)|deadline|due|work order|handoff|reference (?:file|folder|material)|style guide|toolkit|opgave|frist)\b/i;
    if (!assignment.test(message.subject + '\n' + message.text)) return 0;
    const names = job.names.map(canonical);
    const subject = canonical(message.subject);
    const body = canonical(message.text);
    if (names.some(name => subject.includes(name))) return 2;
    return names.some(name => body.includes(name)) ? 1 : 0;
  }

  function deadlineIn(text) {
    return text.split('\n').map(line => line.trim()).filter(line => line.length <= 260 && !line.includes('?')
      && /\b(deadline|due|delivery date|frist)\b/i.test(line) && /\d|\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|today)\b/i.test(line)).at(-1) || '';
  }

  function contact(message) {
    const address = message.sender.match(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,63}\b/i)?.[0];
    if (!address || /^(?:no[-_]?reply|do[-_]?not[-_]?reply)@/i.test(address)) return null;
    return {address, subject: message.subject.replace(/[\r\n]/g, ' ').slice(0, 160), deadline: deadlineIn(message.text)};
  }

  function inbound(item) {
    return !(item.labelIds || []).some(label => ['SENT', 'DRAFT', 'SPAM', 'TRASH'].includes(label));
  }

  function threadMessages(records, anchor, key) {
    const ordered = records.filter(inbound).map(mailData).sort((a,b) => a.date-b.date);
    const kept = [];
    let include = false;
    for (const message of ordered) {
      const jobIds = message.links.flatMap(link => {
        const url = R.httpsUrl(link);
        if (!url || !/(?:^|\.)(?:phrase|memsource)\.com$/i.test(url.hostname)) return [];
        const id = url.pathname.match(/\/job\/([a-z0-9_-]{6,80})(?:\/|$)/i);
        return id ? [id[1]] : [];
      });
      if (key.id && jobIds.some(id => id !== key.id)) { include=false; continue; }
      if (message.id===anchor.id || assignmentMatch(message,key)) include=true;
      if (include) kept.push(message);
    }
    return kept;
  }

  function mailExcerpt(value) {
    return value.replace(/https?:\/\/[^\s<>"\]]+/gi, link => {
      const url = R.httpsUrl(link);
      return url ? '[' + url.hostname + ']' : '[link]';
    });
  }

  function outlookSubject(value) {
    return value.replace(/^(?:(?:re|aw|sv|fw|fwd):\s*)+/i, '').trim();
  }

  async function findEmail(job, signal, readFile, chosenThread = '') {
    const key = identity(job);
    const empty = {sources: [], links: [], contact: null};
    if (!key.id && !key.names.length) return {...empty, issue: 'The editor did not expose a job identifier or distinctive file name.'};
    const credential = await token('mail', signal);
    const terms = [key.id, ...key.names].filter(Boolean).map(name => '"' + name + '"');
    // Campaign acronyms can survive in an assignment when the complete filename does not.
    const distinct = key.names[0]?.match(/\b[A-Z][A-Z0-9]{3,}\b/g)?.at(-1);
    if (distinct && !['MTPE','FINAL','LEVIS','TRANSLATION','REVISION'].includes(distinct)) terms.push('"' + distinct + '"');
    const query = '{' + terms.join(' ') + '} -in:trash -in:spam -in:sent -in:drafts';
    const messages = new Map();
    let next = '';
    for (let page = 0; page < 2; page++) {
      const params = new URLSearchParams({maxResults:'16', q:query});
      if (next) params.set('pageToken', next);
      const list = await json(mailHost + '/messages?' + params, credential, signal);
      for (const message of list.messages || []) messages.set(message.id, message);
      next = list.nextPageToken || '';
      if (!next) break;
    }
    const candidates = new Map();
    for (const {id} of messages.values()) {
      signal.throwIfAborted();
      const record = await json(mailHost + '/messages/' + encoded(id) + '?format=full', credential, signal);
      if (!inbound(record)) continue;
      const message = mailData(record);
      const rank = assignmentMatch(message, key);
      const previous = candidates.get(message.threadId);
      if (rank && message.threadId && (!previous || rank>previous.rank || (rank===previous.rank && message.date<previous.message.date))) {
        candidates.set(message.threadId,{message,rank});
      }
    }
    const ranked = [...candidates.values()].sort((a,b)=>b.rank-a.rank || b.message.date-a.message.date);
    if (!ranked.length) return {...empty, issue: next ? 'No match in the first 32 candidate emails. Add the assignment email directly.' : 'No assignment email matched this job.'};
    const best = ranked.filter(item=>item.rank===ranked[0].rank);
    const selected = chosenThread ? best.find(item=>item.message.threadId===chosenThread) : (best.length===1 ? best[0] : null);
    if (!selected) {
      return {...empty, choices:best.map(({message})=>({id:message.threadId, title:message.subject,
        detail:[contact(message)?.address,new Date(message.date).toISOString().slice(0,10)].filter(Boolean).join(' · ')}))};
    }
    const anchor = selected.message;
    const thread = await json(mailHost + '/threads/' + encoded(anchor.threadId) + '?format=full', credential, signal);
    if (thread.id !== anchor.threadId || !(thread.messages || []).some(item=>item.id===anchor.id && inbound(item))) {
      return {...empty, issue:'The assignment thread changed. Run Discovery again.'};
    }
    let relevant = threadMessages(thread.messages, anchor, key);
    if (!relevant.some(message=>message.id===anchor.id)) return {...empty, issue:'The message mentions multiple Phrase jobs. Choose the reference for this job.'};
    const issues = next ? ['The first 32 candidate messages were searched for this assignment.'] : [];
    if (relevant.length>16) {
      issues.push('The assignment thread is long. The original assignment and 15 latest replies were checked.');
      relevant = [relevant[0],...relevant.slice(-15)];
    }
    const attachments = new Map(), links = new Set(), sources = [];
    let recipient = contact(anchor), deadline = '', deadlineUrl = '';
    const messageUrl = id => 'https://mail.google.com/mail/u/' + encoded(connection().email) + '/#all/' + encoded(id);
    for (const message of relevant) {
      const found = contact(message);
      if (!recipient && found) recipient = found;
      const dated = deadlineIn(message.text);
      if (dated) { deadline = dated; deadlineUrl = messageUrl(message.id); }
      // An explicit replacement folder/guide supersedes earlier file-sharing links.
      if (message.links.some(isFileLink) && /\b(?:instead of|supersed\w*|replac(?:es?|ement)|use (?:this|the new|the updated).{0,55}instead)\b/i.test(message.text)) {
        for (const link of links) if (isFileLink(link)) links.delete(link);
      }
      for (const link of message.links) links.add(link);
      for (const part of message.attachments) attachments.set(canonical(part.filename), {part,message});
    }
    // Put new instructions first when the model's evidence budget is limited.
    for (const message of [...relevant].reverse()) {
      if (!message.text) continue;
      const when = new Date(message.date).toISOString().slice(0,16).replace('T',' ') + ' UTC';
      const title = (message===relevant[0]?'Assignment':'Follow-up') + ' · ' + when + ' · ' + outlookSubject(message.subject);
      sources.push({kind:'assignment',title:title.slice(0,180),text:mailExcerpt(message.text),messageId:message.id,
        url:messageUrl(message.id)});
    }
    const items = [...attachments.values()].sort((a,b)=>b.message.date-a.message.date);
    if (items.length>8) issues.push('Only the first eight supported attachments could be read.');
    for (const {part,message} of items.slice(0,8)) {
      signal.throwIfAborted();
      try {
        const attachment = part.body.attachmentId
          ? await json(mailHost + '/messages/' + encoded(message.id) + '/attachments/' + encoded(part.body.attachmentId), credential, signal) : part.body;
        const source = await readFile(new File([decode(attachment.data)], part.filename));
        sources.push({...source, kind:'attachment', messageId:message.id,
          url:messageUrl(message.id)});
      } catch (error) {
        if (signal.aborted) throw error;
        issues.push(part.filename.slice(0,120) + ' · ' + error.message);
      }
    }
    return {sources,links:[...links],contact:recipient ? {...recipient,deadline,deadlineUrl} : null,issues};
  }

  function externalFolder(value) {
    const url = R.httpsUrl(value);
    if (!url) return '';
    if (/(?:^|\.)sharepoint\.(?:com|us|de|cn)$/i.test(url.hostname)) return 'SharePoint';
    if (['onedrive.live.com','1drv.ms'].includes(url.hostname)) return 'OneDrive';
    return '';
  }

  function isFileLink(value) { return Boolean(driveLink(value) || externalFolder(value)); }

  function driveLink(value) {
    const url = R.httpsUrl(value);
    if (!url || !['drive.google.com', 'docs.google.com'].includes(url.hostname)) return null;
    const id = url.pathname.match(/\/(?:d|folders)\/([A-Za-z0-9_-]{10,100})(?:\/|$)/)?.[1] || url.searchParams.get('id');
    return /^[A-Za-z0-9_-]{10,100}$/.test(id || '') ? id : null;
  }

  async function findDrive(links, job, signal, readFile) {
    const credential = await token('drive', signal);
    const fields = 'id,name,mimeType,size,webViewLink,resourceKey';
    const files = new Map();
    const issues = [];
    const folder = 'application/vnd.google-apps.folder';
    const googleDoc = 'application/vnd.google-apps.document';
    const googleSheet = 'application/vnd.google-apps.spreadsheet';
    const resources = new Map(), visited = new Set();
    function resource(id) {
      const key = resources.get(id);
      return key ? id + '/' + key : '';
    }
    function remember(id, key) {
      if (/^[A-Za-z0-9_-]{1,200}$/.test(key || '')) resources.set(id, key);
    }
    async function list(q, parent) {
      const result = [];
      let page = '';
      for (let count = 0; count < 3; count++) {
        const params = new URLSearchParams({pageSize:'80', supportsAllDrives:'true', includeItemsFromAllDrives:'true',
          orderBy:'modifiedTime desc', fields:'nextPageToken,incompleteSearch,files(' + fields + ')', q});
        if (page) params.set('pageToken', page);
        const data = await json(driveHost + '/files?' + params, credential, signal, resource(parent));
        if (data.incompleteSearch) issues.push('Google Drive returned a partial search.');
        for (const file of data.files || []) {
          remember(file.id, file.resourceKey);
          result.push(file);
        }
        page = data.nextPageToken || '';
        if (!page) break;
      }
      if (page) issues.push('The folder or search exceeds the 240-item scan limit.');
      return result;
    }
    const ids = new Set();
    for (const link of links) {
      const id = driveLink(link);
      if (id) {
        ids.add(id);
        remember(id, R.httpsUrl(link).searchParams.get('resourcekey'));
      }
    }
    if (ids.size > 8) issues.push('The first eight distinct Drive links were checked.');
    const supported = file => [googleDoc, googleSheet].includes(file.mimeType) || R.formats.test(file.name) || /\.pdf$/i.test(file.name);
    async function register(file, depth = 0) {
      if (file.mimeType === folder) {
        if (visited.has(file.id)) return;
        visited.add(file.id);
        const children = await list(`'${file.id}' in parents and trashed = false`, file.id);
        if (!children.some(item => item.mimeType === folder || supported(item))) issues.push(file.name + ' · No supported references were found in this folder.');
        for (const child of children.filter(supported)) files.set(child.id, child);
        for (const child of children.filter(item => item.mimeType === folder)) {
          if (depth >= 3 || visited.size >= 12) {
            issues.push('Additional Drive subfolders remain. Add a direct link to include them.');
            break;
          }
          await register(child, depth + 1);
        }
      } else if (supported(file)) files.set(file.id, file);
      else issues.push(file.name + ' · This linked file type cannot be read.');
    }
    for (const id of [...ids].slice(0, 8)) {
      try { await register(await json(`${driveHost}/files/${encoded(id)}?fields=${encoded(fields)}&supportsAllDrives=true`, credential, signal, resource(id))); }
      catch (error) { if (signal.aborted) throw error; issues.push('A linked Drive item · ' + error.message); }
    }
    if (!ids.size) {
      const key = identity(job).names[0];
      if (key) {
        const query = key.replaceAll('\\', '\\\\').replaceAll("'", "\\'");
        const matches = await list(`trashed = false and name contains '${query}'`);
        const relevant = matches.filter(file => canonical(file.name).includes(canonical(key)) && (file.mimeType === folder || supported(file)));
        if (relevant.length === 1) await register(relevant[0]);
        else if (relevant.length > 1) issues.push('Several Drive items match the job name. Add the right file or folder link.');
      }
    }
    const sources = [];
    if (files.size > 10) issues.push('The first ten reference files were read. Add a file directly to include it.');
    for (const file of [...files.values()].slice(0, 10)) {
      signal.throwIfAborted();
      try {
        if (Number(file.size) > R.maxFileBytes) throw Error('The file exceeds 6 MB.');
        const base = `${driveHost}/files/${encoded(file.id)}`;
        const exportMime = file.mimeType === googleDoc ? 'text/plain' : file.mimeType === googleSheet
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : '';
        const url = exportMime ? base + '/export?mimeType=' + encoded(exportMime) : base + '?alt=media&supportsAllDrives=true';
        const data = await body(await get(url, credential, signal, resource(file.id)), R.maxFileBytes);
        const suffix = file.mimeType === googleDoc ? '.txt' : file.mimeType === googleSheet ? '.xlsx' : '';
        const source = await readFile(new File([data], file.name + suffix));
        const link = R.sourceUrl(file.webViewLink || 'https://drive.google.com/open?id=' + encoded(file.id));
        if (link?.pathname === '/open') link.pathname = '/file/d/' + encoded(file.id) + '/view';
        if (link && resources.has(file.id)) link.searchParams.set('resourcekey', resources.get(file.id));
        sources.push({...source, kind: 'drive', title: file.name.slice(0, 180), url: link?.href});
      } catch (error) {
        if (signal.aborted) throw error;
        issues.push(file.name.slice(0, 120) + ' · ' + error.message);
      }
    }
    return {sources, issues:[...new Set(issues)]};
  }

  root.CATWorkspace = {configured, setOwner, connection, grants, connect, acceptConnection, pendingConnection:()=>pending,
    cancelConnection:()=>{ pending = null; }, disconnect, findEmail, findDrive, driveLink, externalFolder, assignmentMatch, identity, contact};
})(globalThis);
