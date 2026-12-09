/* Project references, sources and draft correspondence for the current attachment. */
(function (root) {
  const R = root.CATReferences;
  const W = root.CATWorkspace;
  const modeKey = 'catbridge.defaultDiscovery';
  const labels = {file: 'Reference file', attachment: 'Email attachment', assignment: 'Assignment email',
    drive: 'Google Drive', website: 'Company site'};
  const modes = ['basic', 'enhanced', 'full'];

  function create({current, request, guard, event, onContextChange, editorOnly, showSources, afterThreadSelection, jobPreferenceKey, referenceScope}) {
    const $ = id => document.getElementById(id);
    const put = (id, value) => { $(id).textContent = value; };
    const node = (name, value, css) => {
      const element = document.createElement(name);
      if (value) element.textContent = value;
      if (css) element.className = css;
      return element;
    };
    const defaultMode = () => {
      const value = localStorage.getItem(modeKey);
      return modes.includes(value) ? value : 'basic';
    };

    let mode = defaultMode();
    let active = null;
    let status = '';
    let sources = new Map();
    const pasted = {id:'pasted', selectionId:'pasted', title:'Pasted reference text', kind:'pasted'};
    let excluded = new Set();
    let selectionStore = null;
    let seeds = new Set();
    let contact = null;
    let issues = [];
    let searchState = 'not_started';
    let sourceVersion = 0;
    let sequence = 0;
    let thread = '';
    let choices = [];
    let privateLinks = new Map();
    let serviceChoice = 'both';
    let profileHelp = false;

    const cache=root.CATReferenceStore;
    let catalogue=null, scope=null, remembered=null, writes=Promise.resolve(), clientRequest=null;
    const externalFiles=()=>[...sources.values()];
    function track() {
      return {files:new Map(externalFiles().map(source=>[source.selectionId,{source,included:!excluded.has(source.selectionId)}])),
        pasted:$('references').value,pastedIncluded:!excluded.has('pasted'),mode,issues:[...issues],searchState};
    }
    function remember() {
      if (!scope || !remembered || (scope.expires && referenceScope?.()?.owner!==scope.owner)) return writes;
      const owner=scope, before=remembered, next=track();
      remembered=next;
      const edits=[...next.files].filter(([id,item])=>{
        const old=before.files.get(id);
        return !old || old.source!==item.source || old.included!==item.included;
      }).map(([,item])=>item);
      const removed=[...before.files.keys()].filter(id=>!next.files.has(id));
      const delta={edits,removed};
      if (before.pasted!==next.pasted) delta.pasted=next.pasted;
      if (before.mode!==next.mode) delta.mode=next.mode;
      if (before.searchState!==next.searchState) delta.searchState=next.searchState;
      if (JSON.stringify(before.issues)!==JSON.stringify(next.issues)) delta.issues=next.issues;
      if (before.pastedIncluded!==next.pastedIncluded) delta.pastedIncluded=next.pastedIncluded;
      if (!removed.length && !edits.length && Object.keys(delta).length===2) return writes;
      writes=writes.then(async()=>{
        const view=await cache.update(owner,delta);
        if(scope===owner) catalogue=view;
      }).catch(error=>{
        if(scope!==owner) return;
        remembered=before;
        status='Could not save job references on this device. '+error.message;
        event(status);render();
      });
      return writes;
    }
    function attachStored(source,enabled=true) {
      const existing=externalFiles().find(item=>item.selectionId===source.selectionId);
      const id=existing?.id || 'ref-'+(++sequence);
      sources.set(id,{...source,id});
      if (enabled) excluded.delete(source.selectionId);else excluded.add(source.selectionId);
    }
    async function restore() {
      const candidate=referenceScope?.();
      if (!candidate || !cache || editorOnly()) return false;
      const attachment=current()?.attachment;
      await writes;
      if(current()?.attachment!==attachment) return false;
      if (scope?.owner===candidate.owner && scope.job===candidate.job && remembered) return false;
      scope=candidate;loadSelection();
      try {
        const view=await cache.open(candidate);
        if(scope!==candidate || current()?.attachment!==attachment) return false;
        catalogue=view;
        const prior=externalFiles();
        if (view.items.length || view.pasted) {
          sources.clear();
          for(const {source,included} of view.items) attachStored(source,included);
          for(const item of prior) if(!externalFiles().some(s=>s.selectionId===item.selectionId)) attachStored(item,true);
          $('references').value=view.pasted;
          if (view.pastedIncluded) excluded.delete('pasted');else excluded.add('pasted');
          mode=view.mode || (mode==='basic'?'enhanced':mode);
          issues=view.issues;searchState=view.searchState||'finished';
          const origin=externalFiles().find(s=>s.kind==='assignment' && s.contact);
          if(origin) contact=origin.contact;
          for(const source of sources.values()) if(source.origin && R.httpsUrl(source.origin)) seeds.add(source.origin);
        }
        remembered=track();
        // New jobs inherit client defaults without changing earlier jobs.
        if (view.items.length && !view.mode) {
          await cache.update(candidate,{edits:[],removed:[],mode});
        }
        render();return Boolean(view.items.length || view.pasted);
      } catch(error) {
        if(scope===candidate) {scope=null;issues.push('Job references could not be restored. '+error.message);render();}
        return false;
      }
    }
    function activeLimit(items) {
      const issue=cache?.budget(items.map(item=>item===pasted?{text:$('references').value}:item));
      if(issue) throw Error(issue);
    }
    async function setClient(source,save,choice) {
      if (!scope) return;
      const owner=scope;
      if (!catalogue?.client && !choice && save) {
        clientRequest=source;renderSources();$('clientName').focus();return;
      }
      await remember();
      const view=await cache.saveClient(owner,source,save,choice);
      if (scope!==owner) return;
      clientRequest=null;catalogue=view;renderSources();
    }
    function clientCheck(source) {
      const label=node('label',null,'client-check'), box=node('input');
      box.type='checkbox';box.checked=Boolean(catalogue?.saved.includes(source.selectionId));
      box.disabled=Boolean(active);
      box.onchange=()=>{const save=box.checked;box.checked=!save;guard(()=>setClient(source,save));};
      label.append(box,document.createTextNode('Save to client'));return label;
    }
    function renderLibrary() {
      const list=$('recentSources');
      if(!list) return;
      list.replaceChildren();
      $('clientPicker').hidden=!clientRequest;
      $('chooseClient').hidden=!scope || Boolean(catalogue?.client) || !catalogue?.clients.length || Boolean(clientRequest);
      $('clientLabel').textContent=catalogue?.client?'Client · '+catalogue.client.name:'';
      $('clientNames').replaceChildren(...(catalogue?.clients||[]).map(client=>{const option=node('option');option.value=client.name;return option;}));
      const available=(catalogue?.available||[]).filter(s=>!externalFiles().some(item=>item.selectionId===s.selectionId));
      $('recentReferences').hidden=!available.length;
      for(const source of available) {
        const card=node('div',null,'recent-card'),row=node('div',null,'jobline');
        row.append(node('span',source.title),action('Add',async()=>{
          activeLimit([...loadedItems().filter(included),source]);
          if(mode==='basic') mode='enhanced';
          attachStored(source);sourceVersion++;await remember();onContextChange();render();
        }));
        card.append(row,clientCheck(source));list.append(card);
      }
    }
    function loadedItems() {
      const items = [...sources.values()];
      if ($('references').value.trim()) items.push(pasted);
      return items;
    }

    const included = source => mode !== 'basic' && !excluded.has(source.selectionId);

    function loadSelection() {
      const key = jobPreferenceKey?.('excludedReferences') || null;
      if (key === selectionStore) return;
      selectionStore = key;
      const saved = key && localStorage.getItem(key);
      excluded = new Set(saved ? saved.split('\n') : []);
    }

    function saveSelection() {
      if (!selectionStore) return;
      // Keep compatible selection preferences for files imported before the local catalogue.
      const fingerprints = [...excluded].filter(id => id !== pasted.selectionId);
      if (fingerprints.length) localStorage.setItem(selectionStore, fingerprints.join('\n'));
      else localStorage.removeItem(selectionStore);
    }

    function selectionCount() {
      const items = loadedItems();
      return {total: items.length, included: items.filter(included).length};
    }

    function syncChecks() {
      const count = selectionCount();
      const all = $('includeAllReferences');
      $('loadedReferences').hidden = !count.total;
      all.disabled = Boolean(active) || !count.total;
      all.checked = count.total > 0 && count.included === count.total;
      all.indeterminate = count.included > 0 && count.included < count.total;
      put('includedCount', count.included + ' of ' + count.total + ' included');
      for (const source of loadedItems()) {
        const box = $('include-' + source.id);
        if (box) box.checked = included(source);
      }
    }

    function selectItems(items, checkbox) {
      const checked = checkbox.checked;
      // A native click already toggled the box. Show the committed choice while the guard checks the job.
      syncChecks();
      return guard(() => {
        if (checked) activeLimit([...new Set([...loadedItems().filter(included),...items])]);
        if (mode === 'basic' && checked) {
          for (const source of loadedItems()) excluded.add(source.selectionId);
          mode = 'enhanced';
          $('discoveryMode').value = mode;
        }
        for (const source of items) {
          if (checked) excluded.delete(source.selectionId);
          else excluded.add(source.selectionId);
        }
        saveSelection();
        void remember().then(renderSources);
        syncChecks();
        onContextChange();
      });
    }

    function renderSources() {
      const list = $('referenceSources');
      list.replaceChildren();
      for (const source of loadedItems()) {
        const card = node('div', null, 'source-card');
        const checkbox = node('input');
        checkbox.type = 'checkbox';
        checkbox.id = 'include-' + source.id;
        checkbox.disabled = Boolean(active);
        checkbox.onchange = () => selectItems([source], checkbox);
        const row = node('div', null, 'source-line');
        const title = node('label', source.title);
        title.htmlFor = checkbox.id;
        row.append(title, node('small', (labels[source.kind] || 'Reference text')+(source.partial?' · excerpt':'')));
        if (source.url) {
          const link = node('a', 'Open source');
          link.href = source.url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          row.append(link);
        }
        if (scope && source!==pasted) row.append(clientCheck(source));
        const remove = action('×', async () => {
          const affectsReview = included(source);
          if (source === pasted) $('references').value = '';
          else sources.delete(source.id);
          if (source.automatic) excluded.add(source.selectionId);
          else excluded.delete(source.selectionId);
          saveSelection();
          if (source.kind === 'assignment') {
            contact = null;
            $('referenceDraft').hidden = true;
            $('referenceDraftText').value = '';
          }
          if (source.origin && ![...sources.values()].some(other => other.origin === source.origin)) seeds.delete(source.origin);
          await remember();
          if (affectsReview) onContextChange();
          status = '';
          render();
        });
        remove.className = 'quiet remove-source';
        remove.title = 'Remove ' + source.title;
        remove.setAttribute('aria-label', remove.title);
        card.append(checkbox, row, remove);
        list.append(card);
      }
      syncChecks();renderLibrary();
    }

    function action(label, run) {
      const button = node('button', label);
      button.type = 'button';
      button.disabled = Boolean(active);
      button.onclick = () => guard(run);
      return button;
    }

    async function afterConnection() {
      render();
      if (current() && mode === 'full') await full();
    }

    function clearGoogleSources() {
      for (const [id, source] of sources) if (source.automatic) { sources.delete(id); sourceVersion++; }
      choices = [];
      privateLinks.clear();
      contact = null;
      $('referenceDraft').hidden = true;
      $('referenceDraftText').value = '';
    }

    async function disconnectGoogle() {
      await W.disconnect();
      if (scope) { await writes;await cache.disconnect(scope.owner); }
      for(const [id,source] of sources) if(source.google || source.kind==='drive') sources.delete(id);
      clearGoogleSources();
      await remember();
      if(scope) catalogue=await cache.open(scope);
      thread = '';
      issues = [];
      searchState = 'not_started';
      status = '';
      onContextChange(true);
      render();
      event('Google sources disconnected.');
    }

    function renderAccess(id, visible) {
      const box = $(id);
      box.hidden = !visible;
      box.replaceChildren();
      if (!visible) return;
      if (!W.configured()) {
        box.append(node('p', 'This build has no Google connection. You can add assignment emails and reference files here.', 'sub'));
        return;
      }
      const pending = W.pendingConnection();
      if (pending) {
        box.append(node('p', 'Use ' + pending.email + ' for assignment references?'),
          action('Use this account', async () => { W.acceptConnection(); await afterConnection(); }),
          action('Use another Chrome profile', () => {
            W.cancelConnection();
            profileHelp = true;
            render();
          }));
        return;
      }
      const saved = W.connection();
      if (saved) {
        const labels = saved.services.map(service => service === 'mail' ? 'Gmail' : 'Drive');
        box.append(node('p', saved.email + ' · ' + labels.join(' and ') + ' · read only', 'sub'));
        if (saved.services.length < 2) {
          const missing = saved.services.includes('mail') ? 'drive' : 'mail';
          box.append(action('Add ' + (missing === 'mail' ? 'Gmail' : 'Drive'), async () => { await W.connect(missing); await afterConnection(); }));
        }
        if (id === 'settingsSourceAccess') box.append(action('Disconnect Google sources', disconnectGoogle));
        return;
      }
      box.append(node('p', profileHelp ? 'Open CAT Bridge in the Chrome profile for your work mailbox, then connect it here.'
        : 'Read assignment email, attachments and Drive references. Relevant excerpts are used for AI review.', 'sub'));
      const select = node('select');
      select.setAttribute('aria-label', 'Google sources');
      for (const [value, label] of [['both','Gmail and Drive'], ['mail','Gmail only'], ['drive','Drive only']]) {
        const option = node('option', label);
        option.value = value;
        select.append(option);
      }
      select.value = serviceChoice;
      select.onchange = () => { serviceChoice = select.value; };
      box.append(select, action('Connect work account', async () => {
        profileHelp = false;
        await W.connect(serviceChoice);
        if (W.pendingConnection()) render();
        else await afterConnection();
      }));
    }

    function render() {
      const attached = Boolean(current());
      loadSelection();
      $('discoveryMode').value = mode;
      $('discoveryMode').disabled = !attached || Boolean(active) || editorOnly();
      $('outsideReferences').hidden = !attached || editorOnly();
      $('referenceDrop').setAttribute('aria-busy', String(Boolean(active)));
      $('references').disabled = Boolean(active);
      $('findReferences').hidden = mode !== 'full';
      $('findReferences').disabled = Boolean(active);
      $('referenceLink').disabled = Boolean(active);
      $('addReferenceLink').disabled = Boolean(active);
      $('chooseReferences').disabled = Boolean(active);
      $('chooseFolder').disabled = Boolean(active);
      put('outsideStatus', status);
      $('outsideStatus').hidden = !status;
      renderSources();
      $('referenceIssues').hidden = !issues.length;
      $('referenceIssueList').replaceChildren(...issues.map(issue => node('li', issue)));
      $('assignmentContact').hidden = !contact || mode !== 'full';
      if (contact) {
        put('contactAddress', contact.address);
        put('contactDeadline', contact.deadline || '');
        const source = R.sourceUrl(contact.deadlineUrl);
        if (source && contact.deadline) {
          const link = node('a', 'Deadline email');
          link.href = source.href;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          $('contactDeadline').append(' · ', link);
        }
      }
      $('discoveryDefault').value = defaultMode();
      const allow = !editorOnly();
      $('googleSourceSettings').hidden = !allow || !W.configured();
      renderAccess('settingsSourceAccess', allow && W.configured());
      renderAccess('discoverySourceAccess', allow && attached && mode === 'full');
      renderAccess('startSourceAccess', allow && $('startDiscovery').value === 'full');
      const picker = $('assignmentChoices');
      picker.hidden = !choices.length || mode !== 'full';
      picker.replaceChildren();
      if (!picker.hidden) {
        picker.append(node('p', 'Which email thread belongs to this job?'));
        for (const choice of choices) picker.append(action([choice.title, choice.detail].filter(Boolean).join(' · '),
          async () => { const attached=current()?.attachment; thread = choice.id; await full(); if (current()?.attachment===attached) afterThreadSelection?.(); }));
      }
      const privateBox = $('privateReferences');
      privateBox.hidden = !privateLinks.size || mode === 'basic';
      privateBox.replaceChildren();
      for (const [url, provider] of privateLinks) {
        const link = node('a', 'Open ' + provider + ' reference');
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        privateBox.append(link, node('p', 'Download the reference there and add it with Choose files.', 'sub'));
      }
    }

    function reset() {
      void remember();scope=null;catalogue=null;remembered=null;clientRequest=null;
      active?.abort();
      active = null;
      mode = defaultMode();
      status = '';
      sources.clear();
      selectionStore = null;
      excluded.clear();
      seeds.clear();
      contact = null;
      issues = [];
      searchState = 'not_started';
      sequence = 0;
      thread = '';
      choices = [];
      privateLinks.clear();
      $('referenceDraft').hidden = true;
      $('referenceDraftText').value = '';
      $('referenceLink').value = '';
      $('references').value = '';
      $('referenceDrop').classList.remove('dragging');
    }

    function stop() { active?.abort(); }

    async function add(source, origin, automatic = false) {
      if (!source?.text?.trim() || !source.title) return;
      const url = R.sourceUrl(source.url);
      const originKey=source.messageId ? [source.kind,source.messageId,source.kind==='attachment'?source.title:''].join('/') : url?.href;
      const label=originKey || source.kind+'\n'+source.title;
      const controller = active;
      if (!controller) return;
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(label+'\n'+source.text));
      if (active !== controller || controller.signal.aborted) return;
      const selectionId = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
      const key=originKey || selectionId;
      const existing=externalFiles().find(item=>item.key===key);
      if (existing && existing.selectionId===selectionId && (automatic || !existing.automatic)) return;
      if (existing && excluded.delete(existing.selectionId)) excluded.add(selectionId);
      sourceVersion++;
      const id = existing?.id || `ref-${++sequence}`;
      const candidate={...source,bytes:source.bytes ?? cache?.size(source), google:source.kind==='drive' || (automatic && W.grants().length>0), id, key, selectionId, origin, automatic:existing ? existing.automatic && automatic : automatic, url: url?.href, title: source.title.slice(0, 180)};
      const activeItems=loadedItems().filter(item=>item!==existing && !excluded.has(item.selectionId))
        .map(item=>item===pasted?{text:$('references').value}:item);
      if (cache?.budget([...activeItems,candidate])) {
        excluded.add(selectionId);
        const note='Some references exceed the active selection budget. Choose which to include.';
        if (!issues.includes(note)) issues.push(note);
      }
      sources.set(id,candidate);
    }

    async function operation(action) {
      const job = current();
      if (!job) throw Error('Attach the Phrase job first.');
      if (editorOnly()) throw Error('Sign in to CAT Bridge to add project references.');
      if (active) throw Error('A reference search is already running.');
      const startingVersion = sourceVersion;
      const controller = new AbortController();
      active = controller;
      let timedOut = false;
      const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, 90000);
      const live = () => {
        if (current()?.attachment !== job.attachment || controller.signal.aborted) throw new DOMException('Discovery was stopped', 'AbortError');
      };
      const update = message => { live(); status = message; event(message); render(); };
      render();
      try {
        await action(job, controller.signal, live, update);
        live();
        searchState = issues.length ? 'incomplete' : 'finished';
        status = '';
      } catch (error) {
        if (active !== controller || current()?.attachment !== job.attachment) return;
        searchState = 'incomplete';
        status = timedOut ? 'Reference search timed out. Completed findings are available.'
          : error.name === 'AbortError' ? 'Reference search stopped.' : error.message;
      } finally {
        clearTimeout(timeout);
        if (active === controller) {
          active = null;
          if (current()?.attachment === job.attachment && sourceVersion !== startingVersion) {
            if (mode === 'basic' && sources.size) mode = 'enhanced';
            await remember();onContextChange();
          }
          if (current()?.attachment === job.attachment) await remember();
          render();
          if (current()?.attachment === job.attachment) event(status || (sources.size
            ? sources.size + (sources.size === 1 ? ' reference' : ' references') + ' loaded for this job.'
            : 'No additional references loaded.'));
        }
      }
    }

    async function readFile(file, signal) {
      if (!/\.pdf$/i.test(file.name)) return R.readFile(file);
      if (!file.size || file.size > R.maxFileBytes) throw Error('Choose a PDF under 6 MB.');
      const result = await request('/read-pdf', await filePayload(file), signal);
      const text = R.cleanText(result.text);
      if (!text) throw Error('The PDF contains no extractable reference text.');
      return {title: file.name.slice(0, 180), kind: 'file', text, links: R.textLinks(text)};
    }

    async function filePayload(file) {
      if (!file.size || file.size > R.maxFileBytes) throw Error('Choose a file under 6 MB.');
      const data = new Uint8Array(await file.arrayBuffer());
      let raw = '';
      for (let start = 0; start < data.length; start += 32768) raw += String.fromCharCode(...data.subarray(start, start + 32768));
      return {content:btoa(raw)};
    }

    async function addEmail(file,signal,live) {
      const message=await request('/read-email',await filePayload(file),signal);
      live();
      const emailContact=W.contact(message);
      const text=R.cleanText(message.text);
      await add({kind:'assignment',title:message.subject||file.name,text,bytes:file.size,
        contact:emailContact,links:[...R.textLinks(text),...(message.links||[])]},file.name);
      live();
      issues.push(...message.issues||[]);
      for (const item of message.attachments||[]) {
        live();
        try {
          const bytes=Uint8Array.from(atob(item.content),char=>char.charCodeAt(0));
          const ref=await readFile(new File([bytes],item.name),signal);
          live();
          await add({...ref,kind:'attachment',bytes:bytes.byteLength},file.name);
        } catch(error) {live();issues.push(item.name+' · '+error.message);}
      }
    }

    async function acceptFiles(items) {
      if (!items.length) return;
      let foundLinks = false;
      const owner = current()?.attachment;
      await operation(async (_job, signal, live, update) => {
        issues = [];
        let supported = 0, skipped = 0;
        update('Reading reference files…');
        for await (const {file, path} of R.droppedFiles(items, signal, message => { live(); issues.push(message); })) {
          live();
          if (!R.formats.test(file.name) && !/\.(pdf|eml)$/i.test(file.name)) { skipped++; continue; }
          if (++supported > 30) { issues.push('Only the first 30 supported files were read in this import.'); break; }
          const title = path || file.webkitRelativePath || file.name;
          update('Reading ' + title.slice(-120) + '…');
          try {
            if (/\.eml$/i.test(file.name)) {
              await addEmail(file, signal, live);
              foundLinks = true;
            } else {
              const source = await readFile(file, signal);
              live();
              await add({...source, bytes:file.size, title:title.slice(-180)});
              if (source.links?.length) foundLinks = true;
            }
          } catch (error) { live(); issues.push(title.slice(-120) + ' · ' + error.message); }
        }
        if (skipped) issues.push(skipped + (skipped === 1 ? ' file uses' : ' files use') + ' an unsupported format.');
        if (!supported && !skipped && !issues.length) issues.push('The selected folder is empty.');
      });
      if (mode === 'full' && foundLinks && current()?.attachment === owner && searchState === 'finished') await full();
    }

    function automaticLink(value) {
      const url = R.httpsUrl(value);
      if (!url || url.search || /(?:^|\.)(memsource\.com|phrase\.com|googleapis\.com|googleusercontent\.com)$/.test(url.hostname)
        || ['accounts.google.com', 'mail.google.com'].includes(url.hostname) || W.driveLink(url.href) || W.externalFolder(url.href)) return null;
      const path = decodeURIComponent(url.pathname);
      if (/(?:^|[\W_])(accept|decline|complete|unsubscribe|reset|verify|signin|login|logout|token|invitation|track)(?:[\W_]|$)/i.test(path)) return null;
      return url.href;
    }

    function recordPrivate(link) {
      const provider = W.externalFolder(link);
      if (!provider) return false;
      privateLinks.set(link, provider);
      const note = provider + ' supplied a private reference link. Its contents have not been read.';
      if (!issues.includes(note)) issues.push(note);
      return true;
    }

    async function publicSources(links, job, signal, live, scope, automatic = false) {
      if (!links.length) return;
      const result = await request('/discover-links', {mode: scope, links: links.slice(0, 6), locale: job.targetLang || ''}, signal);
      live();
      for (const source of result.sources || []) {
        live();
        if (source.content) {
          try {
            const data = Uint8Array.from(atob(source.content), character => character.charCodeAt(0));
            const doc = await readFile(new File([data], source.title), signal);
            live();
            await add({...doc, bytes:data.byteLength, url: source.url}, links.length === 1 ? links[0] : undefined, automatic);
          } catch (error) { live(); issues.push(source.title + ' · ' + error.message); }
        } else {
          const text = R.cleanText(source.text);
          await add({...source, text, links: R.textLinks(text)}, links.length === 1 ? links[0] : undefined, automatic);
        }
      }
      live();
      issues.push(...(result.issues || []));
    }

    async function addLink() {
      const raw = $('referenceLink').value.trim();
      const url = R.httpsUrl(raw.includes('://') ? raw : 'https://' + raw);
      if (!url) throw Error('Enter a public HTTPS link or a Google Drive reference.');
      seeds.add(url.href);
      $('referenceLink').value = '';
      if (mode === 'basic') mode = 'enhanced';
      await operation(async (job, signal, live, update) => {
        issues = [];
        update('Reading the reference link…');
        if (recordPrivate(url.href)) return;
        if (W.driveLink(url.href)) {
          if (!W.grants().includes('drive')) throw Error('Connect Drive in Settings to read this link.');
          const results = await W.findDrive([url.href], job, signal, file => readFile(file, signal));
          live();
          for (const source of results.sources) { live(); await add(source, url.href); }
          live();
          issues.push(...results.issues);
        } else await publicSources([url.href], job, signal, live, 'full');
      });
    }

    async function full() {
      if (mode !== 'full' || editorOnly()) return;
      await operation(async (job, signal, live, update) => {
        clearGoogleSources();
        const imported=[...sources.values()].filter(source=>source.kind==='assignment' && source.contact);
        contact=imported.length===1 ? imported[0].contact : null;
        $('referenceDraft').hidden = true;
        $('referenceDraftText').value = '';
        issues = [];
        const grants = W.grants();
        const links = [...seeds,...(job.editorLinks||[])];
        if (grants.includes('mail')) {
          update('Looking for the assignment email…');
          try {
            const found = await W.findEmail(job, signal, file => readFile(file, signal), thread);
            live();
            if (found.choices?.length) {
              choices = found.choices;
              issues.push('Choose the assignment thread to continue Discovery.');
              return;
            }
            for (const source of found.sources) { live(); await add(source, undefined, true); }
            live();
            if (found.contact) contact=found.contact;
            if (found.issue) issues.push(found.issue);
            issues.push(...(found.issues || []));
            links.push(...found.links);
          } catch (error) { live(); issues.push('Gmail · ' + error.message); }
        }
        if (!grants.length && !imported.length) issues.push(W.configured()
          ? 'Connect a work account to search Gmail or Drive.'
          : 'This build cannot search Gmail or Drive.');
        if (imported.length>1 && !contact) issues.push('Several imported assignment emails have reply addresses. Keep the one for this job.');
        const linked = [...links, ...[...sources.values()].filter(included).flatMap(source => source.links || [])];
        const privateFound = linked.filter(recordPrivate);
        if (grants.includes('drive') && (linked.some(W.driveLink) || !privateFound.length)) {
          update('Reading related Drive references…');
          try {
            const drive = await W.findDrive(linked, job, signal, file => readFile(file, signal));
            live();
            for (const source of drive.sources) { live(); await add(source, undefined, true); }
            live();
            issues.push(...drive.issues);
          } catch (error) { live(); issues.push('Drive · ' + error.message); }
        } else if (linked.some(W.driveLink)) issues.push('Add shared Drive files with Choose files, or connect Drive when available.');
        const publicLinks = [...new Set([...seeds].filter(link => !W.driveLink(link) && !W.externalFolder(link)).concat(linked.flatMap(link => {
          try { return automaticLink(link) || []; } catch { return []; }
        })))];
        if (publicLinks.length) {
          update('Checking the linked websites…');
          try { await publicSources(publicLinks, job, signal, live, 'full', true); }
          catch (error) { live(); issues.push(error.message); }
        }
        if (!sources.size && !issues.length) issues.push(W.configured()
          ? 'Connect Gmail or Drive in Settings, or give Full a website to start from.'
          : 'Add the assignment email (.eml), reference files or a company link. Full can also look up public names and terms during review.');
      });
    }

    function setMode(next) {
      if (!modes.includes(next)) return;
      if (editorOnly() && next !== 'basic') throw Error('Sign in and enable AI to use additional Discovery sources.');
      if (next !== mode) onContextChange();
      mode = next;
      void remember();
      status = '';
      $('referenceDraft').hidden = true;
      render();
      return full();
    }

    function draft(extension,question) {
      if (!contact) return;
      const subject = /^re:/i.test(contact.subject) ? contact.subject : 'Re: ' + (contact.subject || 'Translation assignment');
      const body = extension ? 'Could we extend the deadline for this assignment to [proposed date, time and time zone]?'
        + (contact.deadline ? '\n\nThe assignment currently lists ' + contact.deadline + '.' : '') + '\n\nPlease let me know what works for you.'
        : (question || 'Could you clarify [question about this assignment]?') + '\n\nThanks for your help.';
      $('referenceDraftText').value = `To: ${contact.address}\nSubject: ${subject}\n\nHi,\n\n${body}\n\nBest regards,`;
      $('referenceDraft').hidden = false;
      $('referenceDraftText').focus();
    }

    $('discoveryMode').onchange = () => guard(() => {
      const next = $('discoveryMode').value;
      if (next !== 'basic') showSources?.();
      return setMode(next);
    });
    $('discoveryDefault').onchange = () => {
      localStorage.setItem(modeKey, $('discoveryDefault').value);
      event('Default Discovery saved for new jobs.');
    };
    $('chooseClient').onclick=()=>{clientRequest='project';renderSources();$('clientName').focus();};
    $('setClient').onclick=()=>guard(async()=>{
      const name=$('clientName').value.trim().slice(0,160);
      if (!name || !clientRequest) return;
      const known=catalogue.clients.find(client=>client.name.toLowerCase()===name.toLowerCase());
      const choice=known || {id:'manual-'+crypto.randomUUID(),name};
      if (clientRequest==='project') {
        const owner=scope;await remember();const view=await cache.selectClient(owner,choice);
        if (scope!==owner) return;
        clientRequest=null;catalogue=view;
        for(const item of view.items) attachStored(item.source,item.included);
        if (view.items.length && mode==='basic') mode='enhanced';
        await remember();onContextChange();render();
      } else await setClient(clientRequest,true,choice);
      $('clientName').value='';
    });
    $('cancelClient').onclick=()=>{clientRequest=null;renderSources();};
    $('chooseReferences').onclick = () => $('referenceFiles').click();
    $('chooseFolder').onclick = () => $('referenceFolder').click();
    $('includeAllReferences').onchange = e => selectItems(loadedItems(), e.target);
    for (const id of ['referenceFiles','referenceFolder']) {
      const input = $(id);
      input.onchange = () => {
        const items = Array.from(input.files, file => ({file}));
        input.value = '';
        guard(() => acceptFiles(items));
      };
    }
    const drop = $('referenceDrop');
    drop.ondragover = e => {
      if (!Array.from(e.dataTransfer.types).includes('Files')) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = active ? 'none' : 'copy';
      if (!active) drop.classList.add('dragging');
    };
    drop.ondragleave = e => {
      if (!drop.contains(e.relatedTarget)) drop.classList.remove('dragging');
    };
    drop.ondrop = e => {
      e.preventDefault();
      drop.classList.remove('dragging');
      const items = R.captureDrop(e.dataTransfer);
      guard(() => acceptFiles(items));
    };
    $('referenceLinkForm').onsubmit = form => { form.preventDefault(); guard(addLink); };
    $('references').oninput = () => {
      if (mode === 'basic' && $('references').value.trim()) mode = 'enhanced';
      if (!$('references').value.trim() && excluded.delete(pasted.selectionId)) saveSelection();
      if (cache?.budget(loadedItems().filter(included).map(item=>item===pasted?{text:$('references').value}:item))) {
        excluded.add('pasted');status='Pasted text is excluded until there is room in the active selection.';
      }
      void remember();onContextChange();
      render();
    };
    $('findReferences').onclick = () => guard(full);
    $('draftQuery').onclick = () => draft(false);
    $('draftExtension').onclick = () => draft(true);
    $('openReferenceDraft').onclick=()=>guard(async()=>{
      const value=$('referenceDraftText').value.replace(/\r\n?/g,'\n');
      const match=value.match(/^To: ([^\n]+)\nSubject: ([^\n]*)\n\n([\s\S]*)$/);
      if(!match || !/^[^\s@,;:?&#]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/.test(match[1])) throw Error('Use one reply address and keep the To and Subject lines.');
      const link=document.createElement('a');
      link.href='mailto:'+encodeURIComponent(match[1])+'?subject='+encodeURIComponent(match[2])+'&body='+encodeURIComponent(match[3]);
      link.click();
      event('Draft opened in your email app.');
    });
    $('copyReferenceDraft').onclick = () => guard(async () => {
      await navigator.clipboard.writeText($('referenceDraftText').value);
      event('Draft copied.');
    });
    return {render, reset, stop, full, restore, flush:()=>writes, chooseDefaults:()=>Boolean(catalogue?.clientChoiceNeeded), setMode, defaultMode,
      selectionCount, hasReferences: () => selectionCount().included > 0,
      referenceText: () => included(pasted) ? $('references').value : '',
      needsSelection: () => mode === 'full' && choices.length > 0,
      hasIssues: () => issues.length > 0 || searchState === 'incomplete', canDraft:()=>mode==='full' && Boolean(contact),
      draftQuery:question=>draft(false,question), sourceUrl:id=>sources.get(id)?.url,
      setDefault:value=>{if(modes.includes(value))localStorage.setItem(modeKey,value);}, mode: () => mode,
      evidence: rows => mode === 'basic' ? [] : R.evidence([...sources.values()].filter(included), rows),
      referenceStatus: () => mode === 'basic' ? null : {
        state: active ? 'running' : searchState, sourcesRead: loadedItems().length,
        sourcesIncluded: selectionCount().included, issueCount: issues.length,
      }};
  }

  root.CATSourcePanel = {create};
})(globalThis);
