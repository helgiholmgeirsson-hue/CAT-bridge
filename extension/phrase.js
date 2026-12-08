/* Read and edit targets through the Phrase TMS web editor. */
(function (root) {
  const Core = root.CATCore;
  const rowSelector = '.twe_segment[data-position]';
  const shellOrigin = 'https://cloud.memsource.com';

  function editorIdentity(url) {
    try {
      const {origin, pathname} = new URL(url);
      if (origin !== 'https://editor.memsource.com') return null;
      const match = pathname.match(/^\/twe\/translation\/job\/([a-zA-Z0-9]+):([a-zA-Z0-9]+)\/?$/);
      return match && {projectId: match[1], jobId: match[2]};
    } catch {
      return null;
    }
  }

  function shellJobId(url) {
    try {
      const {origin, pathname} = new URL(url);
      if (origin !== shellOrigin) return null;
      return pathname.match(/^\/web\/job\/([a-zA-Z0-9]+)\/translate\/?$/)?.[1] ?? null;
    } catch {
      return null;
    }
  }

  function hasPhraseParent(ancestorOrigins, referrer) {
    if (ancestorOrigins?.length) return ancestorOrigins.length === 1 && ancestorOrigins[0] === shellOrigin;
    try {
      return new URL(referrer).origin === shellOrigin;
    } catch {
      return false;
    }
  }

  function editorMetadata(doc) {
    const name = doc.title.replace(/\s+-\s+(CAT web editor|Editor for Web)$/i, '');
    const parts = name.match(/-([a-z]{2,3}(?:_[a-z0-9]{2,8})*)-([a-z]{2,3}(?:_[a-z0-9]{2,8})*)-([a-z0-9_-]+)\.mxliff$/i);
    const step = parts?.[3]?.toUpperCase() ?? '';
    const workflowLabel = doc.querySelector('#navbar-header-container .wf-chip')?.textContent.trim() ?? '';
    // The editor state can still settle an unknown workflow (a project without workflow steps).
    const workflow = Core.resolveWorkflow({label: workflowLabel, step}).workflow;
    const locale = (id, fallback) => {
      const label = doc.getElementById(id)?.getAttribute('placeholder') ?? '';
      const code = label.match(/\(([a-z]{2,3}(?:[-_][a-z0-9]{2,8})*)\)\s*$/i)?.[1];
      return (code ?? fallback ?? '').replace(/_/g, '-').toLowerCase();
    };
    return {
      name, step, workflow, workflowLabel,
      project: doc.querySelector('#navbar-header-container a[href*="/web/project2/show/"]')?.textContent.trim().slice(0, 180) || '',
      sourceLang: locale('filter-text-source', parts?.[1]),
      targetLang: locale('filter-text-target', parts?.[2]),
    };
  }

  function readText(container) {
    let text = '';
    const tags = [];
    function read(node) {
      if (node.nodeType === 3) {
        text += node.nodeValue;
        return;
      }
      if (node.nodeType !== 1) return;
      if (node.matches('.te_tag, [data-tag-content], [data-tag-id]')) {
        const token = node.getAttribute('data-tag-content') ?? '';
        const htmlColor = node.getAttribute('title')?.match(/\bhtml:Color="#([0-9a-f]{6})"/i);
        const type = node.getAttribute('data-tag-type') ?? '';
        tags.push({
          offset: text.length,
          id: node.getAttribute('data-tag-id') ?? '',
          kind: node.classList.contains('te_tag_open') ? 'open'
            : node.classList.contains('te_tag_close') ? 'close' : 'single',
          token,
          type,
          ...(htmlColor && type === 'Font' ? {color: '#' + htmlColor[1].toUpperCase()} : {}),
        });
        return;
      }
      if (node.matches('img, svg, [contenteditable="false"], .tag')) {
        tags.push({offset: text.length, id: '', kind: 'unknown', token: '', type: ''});
        return;
      }
      if (node.tagName === 'BR') {
        text += '\n';
        return;
      }
      node.childNodes.forEach(read);
    }
    container.childNodes.forEach(read);
    return {text, tags};
  }

  function readRow(element) {
    const position = element.getAttribute('data-position');
    const id = element.querySelector('.twe_position')?.textContent.trim();
    const sourceNode = element.querySelector('.text-area-source-container .te_text_container');
    const targetCell = element.querySelector('.twe_target');
    const targetNode = targetCell?.querySelector('.te_text_container');
    if (!/^\d+$/.test(id ?? '') || !/^\d+$/.test(position ?? '') || !sourceNode || !targetNode) {
      throw Error('Phrase row did not match the supported layout. Reopen or refresh the editor.');
    }
    const source = readText(sourceNode);
    const target = readText(targetNode);
    const lockLabel = element.querySelector('.lock_icon')?.getAttribute('aria-label');
    const confirmationLabel = element.querySelector('.twe_confirm_icon button')?.getAttribute('aria-label');
    return {
      id,
      position: Number(position),
      source: source.text,
      target: target.text,
      sourceTags: source.tags,
      targetTags: target.tags,
      tagged: Boolean(source.tags.length || target.tags.length || Core.hasTags(source.text) || Core.hasTags(target.text)),
      locked: lockLabel === 'Locked' ? true : lockLabel === 'Unlocked' ? false : null,
      confirmed: confirmationLabel === 'Confirmed' ? true : confirmationLabel === 'Not confirmed' ? false : null,
      readOnly: targetCell.classList.contains('read-only') || targetCell.getAttribute('aria-readonly') === 'true',
    };
  }

  function currentView(doc) {
    const grid = doc.querySelector('#twe_translation_table[role="table"]');
    const scroll = grid?.querySelector('#translation-table-virtual-scroll');
    if (!grid || !scroll) throw Error('The Phrase editor grid is still loading or uses an unsupported layout.');
    const countToken = grid.getAttribute('aria-rowcount');
    const reported = /^\d+$/.test(countToken ?? '') ? Number(countToken) : null;
    const status = doc.querySelector('#status-bar-segments')?.getAttribute('aria-label') ?? '';
    const total = status.match(/out of (\d[\d,]*)/i)?.[1];
    const jobStatus = doc.querySelector('#job-status-button')?.textContent.trim() ?? '';
    const meta = editorMetadata(doc);
    const filters = ['filter-text-source', 'filter-text-target'].map(id => doc.getElementById(id)?.value ?? '');
    return {
      scroll, reported, total: total ? Number(total.replace(/,/g, '')) : null, jobStatus, meta,
      signature: JSON.stringify([reported, total, jobStatus, meta.workflowLabel, meta.workflow, meta.sourceLang, meta.targetLang, filters]),
    };
  }

  function mounted(view) {
    const entries = Array.from(view.scroll.querySelectorAll(rowSelector), element => ({element, row: readRow(element)}));
    if (new Set(entries.map(entry => entry.row.id)).size !== entries.length
      || new Set(entries.map(entry => entry.row.position)).size !== entries.length) {
      throw Error('Duplicate Phrase segment identifiers. Refresh before continuing.');
    }
    return entries;
  }

  const pause = (ms = 55) => new Promise(resolve => setTimeout(resolve, ms));
  const sameRow = (a, b) => Core.same(a, b) && a.position === b.position && a.readOnly === b.readOnly
    && JSON.stringify(a.sourceTags) === JSON.stringify(b.sourceTags)
    && JSON.stringify(a.targetTags) === JSON.stringify(b.targetTags);
  const enabled = element => element?.getClientRects().length && !element.disabled
    && element.getAttribute('aria-disabled') !== 'true' && element.getAttribute('aria-busy') !== 'true';

  async function waitFor(probe, timeout = 1200) {
    const until = Date.now() + timeout;
    do {
      const result = probe();
      if (result) return result;
      await pause();
    } while (Date.now() < until);
    return null;
  }

  function activateCell(editor, cell) {
    const doc = editor.ownerDocument;
    const view = doc.defaultView;
    const scroll = cell.closest('#translation-table-virtual-scroll').getBoundingClientRect();
    const text = editor.getBoundingClientRect();
    const anchor = text.width && text.height ? editor : cell;
    const rect = anchor.getBoundingClientRect();
    const left = Math.max(0, rect.left, scroll.left);
    const top = Math.max(0, rect.top, scroll.top);
    const right = Math.min(view.innerWidth, rect.right, scroll.right);
    const bottom = Math.min(view.innerHeight, rect.bottom, scroll.bottom);
    const clientX = (left + right) / 2;
    const clientY = (top + bottom) / 2;
    const hit = doc.elementFromPoint(clientX, clientY);
    if (left >= right || top >= bottom || !hit || !(anchor.contains(hit) || hit === cell)) {
      throw Error('Phrase did not expose a visible segment cell. Close any overlay and reveal the segment.');
    }
    const event = {view, clientX, clientY, button: 0, bubbles: true, cancelable: true, composed: true};
    hit.dispatchEvent(new view.MouseEvent('mousedown', {...event, buttons: 1}));
    hit.dispatchEvent(new view.MouseEvent('mouseup', {...event, buttons: 0}));
    hit.dispatchEvent(new view.MouseEvent('click', {...event, buttons: 0, detail: 1}));
  }

  function activateTarget(editor) {
    activateCell(editor, editor.closest('.twe_target'));
  }

  const usesCommandKey = view => /mac|iphone|ipad/i.test(view.navigator.platform);

  function selectTarget(input) {
    const view = input.ownerDocument.defaultView;
    const apple = usesCommandKey(view);
    input.dispatchEvent(new view.KeyboardEvent('keydown', {
      key: 'a', code: 'KeyA', keyCode: 65, which: 65,
      ctrlKey: !apple, metaKey: apple, bubbles: true, cancelable: true, composed: true,
    }));
  }

  // Map Phrase's text runs and line breaks to the same UTF-16 offsets as readText.
  function textRuns(editor) {
    let offset = 0;
    const runs = [];
    function visit(node) {
      if (node.nodeType === 1 && node.matches('.te_tag,[data-tag-id],[data-tag-content],img,svg,[contenteditable="false"],.tag')) return;
      if (node.nodeType === 3 || node.nodeName === 'BR') {
        const size = node.nodeType === 3 ? node.length : 1;
        if (size) runs.push({node, start: offset, end: offset + size});
        offset += size;
      } else node.childNodes.forEach(visit);
    }
    editor.childNodes.forEach(visit);
    return runs;
  }

  function selectionMatches(editor, input, original, edit) {
    if (!original.length) return !readText(editor).text.length;
    if (input.matches('input,textarea') && input.value === original
      && input.selectionStart === edit.start && input.selectionEnd === edit.end) return true;
    const doc = editor.ownerDocument;
    const selection = doc.getSelection();
    if (input.isContentEditable && selection?.rangeCount === 1 && !selection.isCollapsed) {
      const range = selection.getRangeAt(0);
      if (editor.contains(range.startContainer) && editor.contains(range.endContainer)) {
        const prefix = doc.createRange();
        prefix.selectNodeContents(editor);
        prefix.setEnd(range.startContainer, range.startOffset);
        if (readText(prefix.cloneContents()).text.length === edit.start
          && readText(range.cloneContents()).text === original.slice(edit.start, edit.end)) return true;
      }
    }
    const marked = textRuns(editor).filter(run => (run.node.parentElement?.closest('.te_highlight_selection') ||
      run.node.nodeType === 1 && run.node.matches('.te_highlight_selection')));
    return Boolean(marked.length && marked[0].start === edit.start && marked.at(-1).end === edit.end
      && marked.every((run, i) => !i || marked[i-1].end === run.start));
  }

  function editRange(editor, start, end) {
    const runs = textRuns(editor);
    const first = runs.find(run => run.start <= start && start < run.end);
    const last = runs.find(run => run.start < end && end <= run.end);
    if (!first || !last || first.node.nodeType !== 3 || last.node.nodeType !== 3) return null;
    const range = editor.ownerDocument.createRange();
    range.setStart(first.node, start-first.start);
    range.setEnd(last.node, end-last.start);
    return range;
  }

  function selectEdit(editor, input, original, edit) {
    if (input.matches('input,textarea') && input.value === original) {
      input.setSelectionRange(edit.start, edit.end);
      return;
    }
    const range = editRange(editor, edit.start, edit.end);
    if (!range) return;
    const doc = editor.ownerDocument;
    if (editor.isContentEditable && (input === editor || editor.contains(input))) {
      const selection = doc.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    const ends = [true, false].map(start => {
      const caret = range.cloneRange();
      caret.collapse(start);
      const rect = caret.getBoundingClientRect();
      if (!rect.height) return null;
      const x = rect.left + (start ? 0.1 : -0.1), y = (rect.top + rect.bottom) / 2;
      const hit = doc.elementFromPoint(x, y);
      return hit && editor.contains(hit) ? {hit, x, y} : null;
    });
    if (ends.some(point => !point)) return;
    const mouse = (type, point, buttons) => point.hit.dispatchEvent(new doc.defaultView.MouseEvent(type, {
      view:doc.defaultView, clientX:point.x, clientY:point.y, button:0, buttons, bubbles:true, cancelable:true, composed:true,
    }));
    mouse('mousedown', ends[0], 1);
    mouse('mousemove', ends[1], 1);
    mouse('mouseup', ends[1], 0);
  }

  function pasteTarget(input, text) {
    const view = input.ownerDocument.defaultView;
    const clipboardData = new view.DataTransfer();
    clipboardData.setData('text/plain', text);
    input.dispatchEvent(new view.ClipboardEvent('paste', {
      clipboardData, bubbles: true, cancelable: true, composed: true,
    }));
  }

  function openDocument(doc, url) {
    const identity = editorIdentity(url);
    if (!identity) throw Error('Unsupported Phrase editor URL.');
    let scanning = false;
    let discovering = false;
    let cancelled = false;
    let writing = false;
    let handlingQA = false;
    let discoveryProgress = null;
    let anchors = new Map();
    let anchorSignature = null;
    // The latest answer to "what may CAT Bridge do in this editor?". Every write rereads it.
    let capability = null;
    async function readCapabilities() {
      const view = currentView(doc);
      const state = stateBridgeReady() ? await stateRequest('capabilities', null, 2500).catch(() => null) : null;
      capability = Core.editorCapabilities(state, {jobStatus: view.jobStatus});
      return capability;
    }
    function snapshot(rows, view, coverage = 'mounted', reason = '') {
      const meta = view.meta;
      const editor = capability || Core.editorCapabilities(null, {jobStatus: view.jobStatus});
      const resolved = Core.resolveWorkflow({label: meta.workflowLabel, step: meta.step, steps: editor.workflowSteps});
      return {
        demo: false, nativePhrase: true, jobId: identity.jobId, job: meta.name, project: meta.project,
        workflow: resolved.workflow, workflowBasis: resolved.basis, workflowLabel: meta.workflowLabel,
        sourceLang: meta.sourceLang, targetLang: meta.targetLang,
        jobStatus: view.jobStatus || editor.status, editor, mounted: mounted(view).length,
        expected: view.reported, jobTotal: view.total, viewSignature: view.signature, coverage, reason,
        segments: rows, cat: '', mappingReady: true,
      };
    }

    async function scan(forDiscovery = false) {
      if (scanning || (discovering && !forDiscovery)) throw Error('A Phrase scan is already running.');
      if (writing || handlingQA) throw Error('Wait for the current Phrase action to finish.');
      if (!forDiscovery) {
        cancelled = false;
        await readCapabilities();
      }
      const startingView = currentView(doc);
      if (startingView.reported === 0 && !mounted(startingView).length) return snapshot([], startingView, 'view');
      const scroll = startingView.scroll;
      if (!scroll.clientHeight) throw Error('Open the Phrase editor before scanning its segments.');
      const previousTop = scroll.scrollTop;
      const found = new Map();
      const offsets = new Map();
      let reason = '';
      scanning = true;
      anchors = new Map();
      anchorSignature = null;
      function collect(view) {
        for (const {row} of mounted(view)) {
          if (found.has(row.id) && !sameRow(found.get(row.id), row)) {
            throw Error('A segment changed during the scan. Refresh and scan again.');
          }
          if (!found.has(row.id)) {
            found.set(row.id, row);
            offsets.set(row.id, view.scroll.scrollTop);
          }
        }
      }
      const deadline = Date.now() + 30000;
      try {
        scroll.scrollTop = 0;
        await pause();
        while (!cancelled) {
          const view = currentView(doc);
          if (view.scroll !== scroll || view.signature !== startingView.signature) {
            throw Error('The Phrase editor view or filters changed during the scan.');
          }
          collect(view);
          if (found.size > 5000) {
            reason = 'The scan reached the 5,000-row limit.';
            break;
          }
          const maxTop = scroll.scrollHeight - scroll.clientHeight;
          if (scroll.scrollTop >= maxTop - 1) break;
          if (Date.now() >= deadline) {
            reason = 'The scan reached its 30-second limit.';
            break;
          }
          const before = scroll.scrollTop;
          scroll.scrollTop = Math.min(maxTop, before + Math.max(1, Math.floor(scroll.clientHeight / 2)));
          await pause();
          if (scroll.scrollTop <= before) {
            reason = 'Phrase stopped advancing through the editor.';
            break;
          }
        }
        if (cancelled) reason = 'Scan stopped.';
      } finally {
        scroll.scrollTop = previousTop;
        scanning = false;
      }
      await pause();
      const current = currentView(doc);
      if (current.scroll !== scroll || current.signature !== startingView.signature) {
        throw Error('The Phrase editor view changed before the scan could be verified.');
      }
      const rows = [...found.values()].sort((a, b) => a.position - b.position).slice(0, 5000);
      if (new Set(rows.map(row => row.position)).size !== rows.length) {
        throw Error('Multiple segment IDs used the same Phrase row position during the scan.');
      }
      if (!reason && (current.reported === null || rows.length !== current.reported)) {
        reason = 'The captured rows did not match the count reported by the editor.';
      }
      anchors = offsets;
      anchorSignature = current.signature;
      return snapshot(rows, current, reason ? 'partial' : 'view', reason);
    }

    async function locateSegment(id, position) {
      const view = currentView(doc);
      const locate = () => mounted(view).find(entry => entry.row.id === String(id));
      let entry = locate();
      const offset = anchorSignature === view.signature ? anchors.get(String(id)) : undefined;
      if (!entry && offset !== undefined) {
        view.scroll.scrollTop = offset;
        await pause();
        entry = locate();
      }
      if (!entry || (position !== undefined && entry.row.position !== position)) {
        throw Error('The segment is outside the current editor view. Reveal it in Phrase or rescan.');
      }
      const current = currentView(doc);
      if (current.scroll !== view.scroll || current.signature !== view.signature) {
        throw Error('The Phrase editor view changed while revealing the row.');
      }
      const top = view.scroll.scrollTop;
      entry.element.scrollIntoView({block: 'nearest', inline: 'nearest'});
      if (view.scroll.scrollTop !== top) {
        await pause();
        entry = locate();
        if (!entry || (position !== undefined && entry.row.position !== position)) {
          throw Error('Phrase did not keep the expected segment visible.');
        }
      }
      return entry;
    }

    async function reveal(id, position, highlight = false) {
      if (scanning || discovering || writing || handlingQA) throw Error('Wait for the current Phrase action to finish.');
      const entry = await locateSegment(id, position);
      if (highlight) {
        // Point out the row without activating its editor or triggering a match lookup.
        entry.element.animate?.([{boxShadow:'inset 4px 0 #147154'}, {boxShadow:'inset 4px 0 #147154'}], 1800);
      }
      return entry.row;
    }

    // Phrase's own editor state, reached through phrase-state.js in the page's MAIN world. Lookups
    // use Phrase's own TM and termbase requests, so no row is selected and no source cell is
    // clicked. Writes and confirmations are verified by the adapter before and after they happen.
    const stateBridgeReady = () => doc.documentElement?.dataset.catBridgeState === 'ready';

    function stateRequest(method, args, timeout) {
      const view = doc.defaultView;
      return new Promise((resolve, reject) => {
        const id = Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(36)).join('-');
        const timer = setTimeout(() => {
          view.removeEventListener('message', receive);
          reject(Error('The Phrase state bridge did not answer.'));
        }, timeout);
        function receive(event) {
          const data = event.data;
          if (event.source !== view || !data || data.catBridgeState !== 'response' || data.id !== id) return;
          clearTimeout(timer);
          view.removeEventListener('message', receive);
          if (data.ok) resolve(data.value);
          else {
            const error = Error(data.error || 'The Phrase state bridge failed.');
            error.code = data.code || null;
            reject(error);
          }
        }
        view.addEventListener('message', receive);
        // The message stays in this window; an opaque origin (a local test document) cannot be named.
        view.postMessage({catBridgeState: 'request', id, method, args}, view.location.origin === 'null' ? '*' : view.location.origin);
      });
    }

    // True when the bridge can read and write this editor through Phrase's own functions.
    async function stateWrites() {
      if (!stateBridgeReady()) return false;
      const health = await stateRequest('health', null, 3000).catch(() => null);
      return health?.ok === true;
    }

    const comparableText = value => String(value || '').replace(/[\s  ]+/g, ' ').trim();

    function stateMatches(entry) {
      const terms = (entry.tb || []).flatMap(term => (term.targets || []).filter(target => target.text).map(target => {
        const status = target.forbidden ? 'TB forbidden' : target.preferred ? 'TB preferred' : 'TB';
        return {type: 'TB', score: (target.note ? status + ' · ' + target.note : status).slice(0, 80),
          source: String(term.source || '').slice(0, 1000), target: String(target.text).slice(0, 1000),
          resource: String(term.termBase || '').slice(0, 120)};
      }));
      const memory = (entry.tm || []).filter(match => match.target).sort((a, b) => b.score - a.score).slice(0, 5)
        .map(match => ({type: 'TM', score: String(Math.round(match.score * 100)),
          source: String(match.source || '').slice(0, 1000), target: String(match.target).slice(0, 1000),
          resource: String(match.memory || '').slice(0, 120)}));
      return [...terms, ...memory];
    }

    // Collects TM, termbase and notes for the rows read from the editor. A segment whose answer
    // is missing or does not match the row stays unchecked; Discovery never falls back to
    // selecting rows or clicking source cells.
    async function discoverFromState(rows, progress) {
      const unavailable = 'Phrase’s TM and termbase lookup is not available in this editor. CAT Bridge read the segments without opening them.';
      if (!stateBridgeReady()) return {records: [], unavailable};
      const health = await stateRequest('health', null, 3000).catch(() => null);
      if (health?.ok !== true) return {records: [], unavailable};
      const records = [];
      progress.phase = 'matches';
      progress.method = 'state';
      for (let start = 0; start < rows.length; start += 20) {
        if (cancelled) return {records, stopped: true};
        const chunk = rows.slice(start, start + 20);
        const answer = await stateRequest('lookups', {displays: chunk.map(row => Number(row.id))}, 90000).catch(() => null);
        if (cancelled) return {records, stopped: true};
        const found = new Map((answer?.segments || []).map(entry => [String(entry.display), entry]));
        for (const row of chunk) {
          const entry = found.get(row.id);
          const verified = Boolean(entry && !entry.error && comparableText(entry.plainSource) === comparableText(row.source));
          records.push({id: row.id, source: row.source, checked: verified,
            note: verified ? (entry.notes || []).join('\n').slice(0, 1800) : '', matches: verified ? stateMatches(entry) : []});
          progress.visited++;
          if (verified) progress.checked++;
        }
      }
      return {records, stopped: false};
    }

    // Reads the job and its evidence without moving the translator's cursor. An edit in progress
    // is saved by Phrase first; Discovery waits for it rather than reading a half-typed target.
    async function discover(lookupMatches = true) {
      const view = currentView(doc);
      if (scanning || discovering || writing || handlingQA) throw Error('Another Phrase editor action is still running.');
      const records = [];
      const progress = {read: 0, total: view.total, checked: 0, visited: 0, phase: 'rows', method: 'state'};
      discoveryProgress = progress;
      const finish = (base, reason) => ({
        snapshot: base, ...progress, reason, records, phase: 'finished',
        complete: !reason && base.coverage === 'view' && view.total === base.segments.length
          && progress.checked === base.segments.length,
      });
      const interrupt = event => { if (event.isTrusted) cancelled = true; };
      discovering = true;
      cancelled = false;
      try {
        await readCapabilities();
        if (stateBridgeReady() && capability.unsaved) {
          progress.phase = 'saving';
          const state = await stateRequest('saved', {timeoutMs: 15000}, 20000).catch(() => null);
          await readCapabilities();
          if (state?.unsaved !== 0) {
            const visible = mounted(view).map(entry => entry.row);
            progress.read = visible.length;
            return finish(snapshot(visible, view), 'Finish the edit in Phrase. Discovery reads the job once Phrase has saved it.');
          }
        } else if (!stateBridgeReady() && doc.activeElement?.matches('.twe_target input.twe-main-input')) {
          const visible = mounted(view).map(entry => entry.row);
          progress.read = visible.length;
          return finish(snapshot(visible, view), 'Finish the active target edit in Phrase, then run Discovery again.');
        }
        progress.phase = 'rows';
        doc.addEventListener('pointerdown', interrupt, true);
        doc.addEventListener('keydown', interrupt, true);
        let base;
        try { base = await scan(true); }
        finally {
          doc.removeEventListener('pointerdown', interrupt, true);
          doc.removeEventListener('keydown', interrupt, true);
        }
        progress.read = base.segments.length;
        if (cancelled) return finish(base, 'Discovery stopped.');
        if (!base.segments.length) return finish(base, base.reason || (view.total ? 'Clear Phrase filters to include the job’s segments.' : ''));
        const coverage = base.reason
          || (view.total === null ? 'Phrase did not report the job’s total segment count.' : '')
          || (view.total !== progress.read ? 'The current editor view covers part of the job. Clear Phrase filters to scan the entire job.' : '');
        if (!lookupMatches) return finish(base, coverage || 'Segments read. TM and termbase lookups are off.');
        const found = await discoverFromState(base.segments, progress);
        records.push(...found.records);
        if (found.stopped) return finish(base, 'Discovery stopped.');
        const evidence = found.unavailable || (progress.checked !== base.segments.length
          ? 'Phrase supplied TM and termbase evidence for ' + progress.checked + ' of ' + base.segments.length + ' segments.' : '');
        return finish(base, coverage || evidence);
      } finally {
        discovering = false;
        discoveryProgress = null;
      }
    }

    // Every target Phrase holds, without scrolling the editor when the state bridge is available.
    async function liveRows() {
      if (stateBridgeReady()) {
        const rows = await stateRequest('rows', null, 5000).catch(() => null);
        if (Array.isArray(rows)) {
          return {source: 'state', rows: rows.map(row => ({id: String(row.display), source: row.source, target: row.target,
            confirmed: row.confirmed, locked: row.locked}))};
        }
      }
      const view = currentView(doc);
      return {source: 'view', rows: mounted(view).map(({row}) => ({id: row.id, source: row.source, target: row.target,
        confirmed: row.confirmed, locked: row.locked}))};
    }

    // The segment the user has open in Phrase and its unresolved comment threads.
    async function selection() {
      if (stateBridgeReady()) {
        const value = await stateRequest('selection', null, 5000).catch(() => null);
        if (value) {
          return {active: value.active == null ? null : String(value.active), unsaved: value.unsaved,
            threads: (value.threads || []).map(thread => ({...thread, display: thread.display == null ? null : String(thread.display)}))};
        }
      }
      const active = doc.querySelector('.twe_segment.twe_active .twe_position')?.textContent.trim() || null;
      return {active, unsaved: null, threads: [], limited: true};
    }

    async function resolveComment(threadId) {
      if (typeof threadId !== 'string' || !threadId) throw Error('Choose a comment thread to resolve.');
      if (!stateBridgeReady()) throw Error('Resolving comments needs Phrase’s editor state, which this editor does not expose.');
      return stateRequest('resolveComment', {threadId}, 30000);
    }

    function findInView(session, before) {
      const view = currentView(doc);
      if (view.scroll !== session.scroll || view.signature !== session.signature) {
        throw Error('The Phrase editor view or job state changed.');
      }
      return mounted(view).find(({row}) => row.id === before.id && row.position === before.position);
    }

    async function applyTarget(before, replacement, restoring = false) {
      if (scanning || discovering || writing || handlingQA) throw Error('Another Phrase editor action is still running.');
      if (!restoring) cancelled = false;
      if (restoring) {
        if (typeof replacement !== 'string' || Core.hasTags(replacement) || /<\d+\}/.test(replacement)) {
          throw Error('Restore tagged content in Phrase.');
        }
      } else Core.checkUpdate(before, before, replacement);
      if (!Number.isSafeInteger(before.position) || !/^\d+$/.test(before.id)) {
        throw Error('The edit is missing a stable Phrase segment identifier.');
      }
      const editor = await readCapabilities();
      if (!Core.phraseDraftable(before, editor)) {
        throw Error(editor.writable ? 'This Phrase row is outside the editable scope.' : editor.reason || 'Phrase does not allow edits in this job.');
      }

      const after = Core.expectedTarget(before, replacement);
      if (cancelled) throw Error('Stopped before applying this target.');
      if (await stateWrites()) return applyThroughState(before, replacement, after);
      const requireOriginal = row => {
        if (!sameRow(before, row)) throw Error('The Phrase target or segment state changed after the preview.');
      };
      const session = currentView(doc);
      const readEntry = () => {
        const entry = findInView(session, before);
        if (!entry || !Core.phraseDraftable(entry.row, editor)) {
          throw Error('The expected Phrase row is no longer visible and editable.');
        }
        return {...entry, editor: entry.element.querySelector('.twe_target .te_text_container')};
      };
      const activeInput = entry => {
        const input = doc.activeElement;
        const target = entry.element.querySelector('.twe_target');
        return input && target.contains(input) && (input.matches('input.twe-main-input,textarea') || input.isContentEditable)
          && !input.disabled && !input.readOnly ? input : null;
      };
      function requireRunning() {
        if (cancelled) throw Error('Stopped before applying this target.');
      }

      writing = true;
      let dispatched = false;
      try {
        await locateSegment(before.id, before.position);
        await pause();
        let entry = readEntry();
        if (sameRow(after, entry.row)) return entry.row; // A prior attempt may already have applied this exact edit.
        requireOriginal(entry.row);
        requireRunning();
        if (!activeInput(entry)) activateTarget(entry.editor);
        const input = await waitFor(() => {
          requireRunning();
          entry = readEntry();
          requireOriginal(entry.row);
          return activeInput(entry);
        });
        if (!input) throw Error('Phrase did not focus the expected target input.');

        let edit = Core.changeRange(before.target, replacement);
        // A custom editor exposes highlighted characters, but may hide its caret.
        // Include one neighbouring character so insertions can be verified as well.
        if (edit.start === edit.end && before.target.length) {
          const right = Array.from(before.target.slice(edit.end))[0];
          const left = Array.from(before.target.slice(0, edit.start)).pop();
          if (right && !before.targetTags?.some(tag => tag.offset === edit.end)) {
            edit = {...edit, end:edit.end + right.length, insert:edit.insert + right};
          } else if (left) edit = {...edit, start:edit.start-left.length, insert:left+edit.insert};
        }
        const checkSelection = () => {
          requireRunning();
          entry = readEntry();
          requireOriginal(entry.row);
          if (activeInput(entry) !== input) throw Error('Phrase moved focus away from the intended target.');
          return selectionMatches(entry.editor, input, before.target, edit);
        };
        if (before.target.length) selectEdit(entry.editor, input, before.target, edit);
        let selected = await waitFor(checkSelection, 180);
        if (!selected && !before.targetTags?.length) {
          edit = {start:0, end:before.target.length, insert:replacement};
          selectTarget(input);
          selected = await waitFor(checkSelection, 450);
          if (!selected) {
            selectEdit(entry.editor, input, before.target, edit);
            selected = await waitFor(checkSelection);
          }
        }
        if (!selected) throw Error('Phrase did not select the complete original target.');
        entry = readEntry();
        requireOriginal(entry.row);
        if (activeInput(entry) !== input || !selectionMatches(entry.editor, input, before.target, edit)) {
          throw Error('The Phrase target selection changed before the edit.');
        }
        requireRunning();

        dispatched = true;
        if (input.isContentEditable || before.target.length && input.value === before.target) {
          if (!doc.execCommand(edit.insert ? 'insertText' : 'delete', false, edit.insert)) {
            throw Error('The active editor refused the verified text change.');
          }
        } else if (!edit.insert.length) {
          input.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', {
            key: 'Backspace', code: 'Backspace', keyCode: 8, which: 8,
            bubbles: true, cancelable: true, composed: true,
          }));
        } else pasteTarget(input, edit.insert);
        const updated = await waitFor(() => {
          const current = readEntry().row;
          if (sameRow(after, current)) return current;
          if (!sameRow(before, current)) throw Error('Phrase returned a different target from the proposed text.');
          return null;
        });
        if (!updated) throw Error('Phrase did not show the proposed target after the edit.');

        const beforeClose = readEntry();
        if (!sameRow(after, beforeClose.row)) throw Error('The target changed before closing the input.');
        activeInput(beforeClose)?.blur();
        await pause(120);
        const committed = readEntry().row;
        if (!sameRow(after, committed)) throw Error('The verified target changed when the input closed.');
        return committed;
      } catch (error) {
        if (dispatched) throw Error(error.message + ' Inspect segment #' + before.id + ' in Phrase before retrying.');
        throw error;
      } finally {
        writing = false;
      }
    }

    // The adapter checks the job, the segment, its lock, the current target and the tags,
    // writes only the text that differs, verifies the text before saving, puts the original back
    // if verification fails, and requires Phrase to confirm the save. The editor row is then
    // read back so the panel sees exactly what Phrase shows.
    async function applyThroughState(before, replacement, after) {
      writing = true;
      try {
        const session = currentView(doc);
        await locateSegment(before.id, before.position);
        const current = findInView(session, before)?.row;
        if (sameRow(after, current)) return current; // A prior attempt may already have applied this exact edit.
        if (!sameRow(before, current)) throw Error('The Phrase target or segment state changed after the preview.');
        if (cancelled) throw Error('Stopped before applying this target.');
        await stateRequest('applyPlain', {display: Number(before.id), source: before.source, expected: before.target, target: replacement}, 60000)
          .catch(error => { throw Error(error.message + (error.code === 'SAVE_UNVERIFIED' || error.code === 'VERIFY_FAILED_NOT_RESTORED' ? '' : ' Nothing was changed in segment #' + before.id + '.')); });
        const shown = await waitFor(() => {
          const entry = findInView(session, before);
          return entry && sameRow(after, entry.row) ? entry.row : null;
        }, 4000);
        if (!shown) throw Error('Phrase saved the change, but the editor did not show the expected target. Inspect segment #' + before.id + ' in Phrase.');
        return shown;
      } finally {
        writing = false;
      }
    }

    async function confirmThroughState(before, confirmed) {
      const expected = {...before, confirmed};
      writing = true;
      try {
        const session = currentView(doc);
        await locateSegment(before.id, before.position);
        const current = findInView(session, before)?.row;
        if (sameRow(expected, current)) return current;
        if (!sameRow(before, current)) throw Error('The target or segment state changed after review.');
        if (cancelled) throw Error(confirmed ? 'Stopped before confirming this segment.' : 'Restore stopped. Inspect the segment in Phrase before retrying.');
        const result = await stateRequest('confirm', {display: Number(before.id), source: before.source, expected: before.target, confirmed}, 45000);
        const shown = await waitFor(() => {
          const entry = findInView(session, before);
          return entry && sameRow(expected, entry.row) ? entry.row : null;
        }, 4000);
        if (!shown) throw Error('Phrase did not show the requested confirmation state. Inspect segment #' + before.id + ' in Phrase.');
        // Phrase can propagate a confirmed target to repetitions. Report which rows changed.
        return {...shown, effects: {propagated: (result.propagated || []).map(String), alsoConfirmed: (result.alsoConfirmed || []).map(String)}};
      } finally {
        writing = false;
      }
    }

    async function setConfirmation(before, confirmed, restoring = false) {
      if (scanning || discovering || writing || handlingQA) throw Error('Another Phrase editor action is still running.');
      if (!restoring) cancelled = false;
      if (!Number.isSafeInteger(before?.position) || !/^\d+$/.test(before.id)) {
        throw Error('Confirmation requires a stable Phrase segment identifier.');
      }
      const editor = await readCapabilities();
      if (before.confirmed !== !confirmed || !Core.phraseConfirmable({...before, confirmed:false}, editor)) {
        throw Error(editor.writable ? 'Choose an unlocked Phrase segment with the expected confirmation state.'
          : editor.reason || 'Phrase does not allow changes in this job.');
      }
      if (cancelled) throw Error('Stopped before confirming this segment.');
      if (await stateWrites()) return confirmThroughState(before, confirmed);
      const session = currentView(doc);
      const expected = {...before, confirmed};
      function requireRunning() {
        if (cancelled) throw Error('Stopped before confirming this segment.');
      }
      function readOriginal() {
        const entry = findInView(session, before);
        if (!sameRow(before, entry?.row)) throw Error('The target or segment state changed after review.');
        return entry;
      }
      function confirmationControl() {
        requireRunning();
        const entry = readOriginal();
        const selection = session.scroll.querySelectorAll('.twe_segment.twe_selected');
        if (selection.length !== 1 || selection[0] !== entry.element) return null;
        const label = confirmed ? 'Not confirmed' : 'Confirmed';
        const button = entry.element.querySelector(`.twe_confirm_icon button[aria-label="${label}"]`);
        return enabled(button) ? (confirmed ? button : entry.element.querySelector('.twe_position')) : null;
      }

      writing = true;
      let dispatched = false;
      try {
        await locateSegment(before.id, before.position);
        requireRunning();
        const current = findInView(session, before)?.row;
        if (sameRow(expected, current)) return current;
        const position = readOriginal().element.querySelector('.twe_position');
        if (!enabled(position)) throw Error('Phrase did not expose the segment number for selection.');
        position.click();
        if (!await waitFor(confirmationControl)) throw Error('Phrase did not select a single segment with the expected confirmation control.');
        const control = confirmationControl();
        if (!control) throw Error('The Phrase segment selection changed before updating its confirmation state.');

        const offset = session.scroll.scrollTop;
        dispatched = true;
        if (confirmed) control.click();
        else {
          const view=doc.defaultView;
          const apple=usesCommandKey(view);
          control.dispatchEvent(new view.KeyboardEvent('keydown', {
            key: 'Enter', code: 'Enter', keyCode: 13, which: 13,
            ctrlKey: !apple, metaKey: apple, shiftKey: true, bubbles: true, cancelable: true, composed: true,
          }));
        }
        const after = await waitFor(() => {
          const entry = findInView(session, before);
          if (!entry) {
            if (session.scroll.scrollTop !== offset) session.scroll.scrollTop = offset;
            return null;
          }
          if (sameRow(expected, entry.row)) return entry.row;
          if (!sameRow(before, entry.row)) throw Error('The target or segment state changed during confirmation.');
          return null;
        }, 3000);
        if (!after) throw Error('Phrase did not show the requested confirmation state.');
        return after;
      } catch (error) {
        if (dispatched) throw Error(error.message + ' Inspect segment #' + before.id + ' in Phrase before retrying.');
        throw error;
      } finally {
        writing = false;
      }
    }

    const strip = row => { if (row && typeof row === 'object') delete row.effects; return row; };

    async function restoreTarget(before, replacement, originalConfirmed) {
      if (scanning || discovering || writing || handlingQA) throw Error('Another Phrase editor action is still running.');
      cancelled = false;
      const editor = await readCapabilities();
      if (!before || typeof replacement !== 'string' || typeof originalConfirmed !== 'boolean'
        || !Core.phraseDraftable({...before, confirmed:false}, editor)
        || before.confirmed === null || Core.hasTags(replacement) || /<\d+\}/.test(replacement)) {
        throw Error('Choose an editable Phrase target recorded in the change history.');
      }
      const requireRunning = () => {
        if (cancelled) throw Error('Restore stopped. Inspect the segment in Phrase before retrying.');
      };
      let current = await reveal(before.id, before.position);
      requireRunning();
      if (!sameRow(before, current)) throw Error('The Phrase target changed after the restore preview.');
      if (before.target === replacement && before.confirmed === originalConfirmed) return current;
      if (current.confirmed) current = strip(await setConfirmation(current, false, true));
      requireRunning();
      if (current.target !== replacement) current = await applyTarget(current, replacement, true);
      requireRunning();
      return originalConfirmed ? strip(await setConfirmation(current, true, true)) : current;
    }

    const qaPanel = () => doc.querySelector('#qa-panel.active');

    function qaEntries(panel) {
      const rows = Array.from(panel.querySelectorAll('#qa-results-table tr')).filter(row => row.querySelector('.type-column'));
      let lastId = '';
      return rows.map((row, index) => {
        const id = row.querySelector('.seq-no')?.textContent.trim();
        if (/^\d+$/.test(id ?? '')) lastId = id;
        const type = row.querySelector('.type-column')?.textContent.trim() ?? '';
        const info = row.querySelector('.info-column')?.textContent.trim() ?? '';
        const message = info && info !== type ? type + ' · ' + info : type;
        const ignored = Boolean(row.querySelector('.qa-ignored, [aria-label="Remove ignore"]'));
        return {row, issue: {index, id: lastId, type, message: message.slice(0, 600), ignored}};
      });
    }

    function moreQAButton(panel) {
      const controls = Array.from(panel.querySelectorAll('button')).filter(button =>
        /^(show|load) more\b/i.test(button.textContent.trim()) && enabled(button));
      return controls.length === 1 ? controls[0] : null;
    }

    function qa() {
      const panel = qaPanel();
      if (!panel) return {issues: [], more: false, panelOpen: false, ready: false};
      const entries = qaEntries(panel);
      const body = panel.querySelector('.qa-panel-body');
      const empty = /^(?:no|0) (?:qa )?(?:warnings|issues|errors)(?: (?:were )?found)?[.!]?$/i;
      const noWarnings = body && (empty.test(body.textContent.trim()) || [...body.querySelectorAll('p,td,[role="status"]')]
        .some(node => node.getClientRects().length && empty.test(node.textContent.trim())));
      const pending = body?.matches('[aria-busy="true"]') || [...(body?.querySelectorAll('[aria-busy="true"],[role="progressbar"]') || [])]
        .some(node => node.getClientRects().length);
      const ready = !pending && (entries.some(item => item.issue.id && item.issue.type) || Boolean(noWarnings));
      return {
        issues: entries.map(entry => entry.issue), listed: entries.length,
        more: Boolean(moreQAButton(panel)), panelOpen: true, ready,
      };
    }

    async function handleQA(action) {
      if (scanning || discovering || writing || handlingQA) throw Error('Another Phrase editor action is still running.');
      handlingQA = true;
      cancelled = false;
      try {
        return await action();
      } finally {
        handlingQA = false;
      }
    }

    function requireQAPanel(panel) {
      if (cancelled) throw Error('Stopped waiting for Phrase QA.');
      if (qaPanel() !== panel) throw Error('The Phrase QA panel changed. Open it again.');
    }

    function runQA() {
      return handleQA(async () => {
        let panel = qaPanel();
        if (!panel) {
          const tab = doc.querySelector('#qa-tab button[aria-label="QA"]');
          if (!enabled(tab)) throw Error('Phrase did not expose its QA tab.');
          tab.click();
          panel = await waitFor(qaPanel);
        }
        if (!panel) throw Error('Phrase did not open its QA panel.');
        requireQAPanel(panel);
        const run = panel.querySelector('#qa-run-button');
        const body = panel.querySelector('.qa-panel-body');
        if (!body || !enabled(run)) throw Error('Phrase did not expose an available Run QA button.');
        let lastUpdate = 0;
        const observer = new doc.defaultView.MutationObserver(() => { lastUpdate = Date.now(); });
        observer.observe(body, {childList:true, subtree:true, characterData:true, attributes:true,
          attributeFilter:['aria-busy','hidden','aria-hidden']});
        try {
          run.click();
          const result = await waitFor(() => {
            requireQAPanel(panel);
            if (!lastUpdate || Date.now() - lastUpdate < 300 || !enabled(panel.querySelector('#qa-run-button'))) return null;
            const results = qa();
            return results.ready ? results : null;
          }, 30000);
          if (!result) throw Error('Phrase QA did not return verifiable results yet. Use Read QA list when it finishes.');
          return result;
        } finally {
          observer.disconnect();
        }
      });
    }

    function loadMoreQA() {
      return handleQA(async () => {
        const panel = qaPanel();
        const button = panel && moreQAButton(panel);
        if (!button) throw Error('Phrase has no available Show more control.');
        const before = qa().listed;
        button.click();
        const results = await waitFor(() => {
          requireQAPanel(panel);
          const current = qa();
          return current.listed > before ? current : null;
        }, 10000);
        if (!results) throw Error('Phrase did not show additional warnings. Use Read QA list to refresh.');
        return results;
      });
    }

    function ignoreVerifiedIssue(expected) {
      return handleQA(async () => {
        const panel=qaPanel();
        if (!panel) throw Error('Open QA in the Phrase job.');
        const editor = await readCapabilities();
        if (!editor.writable) throw Error(editor.reason || 'Phrase does not allow changes in this job.');
        const matching=()=>qaEntries(panel).filter(entry=>entry.issue.id===expected.id && entry.issue.message===expected.message);
        const entries=matching();
        const entry=entries[0];
        if (entries.length!==1 || entry.issue.index!==expected.index || entry.issue.ignored) throw Error('The Phrase warning changed. Run QA again.');
        const controls=[...entry.row.querySelectorAll('[aria-label="Ignore" i], [title="Ignore" i]')].filter(enabled);
        const buttons=controls.filter(element=>!controls.some(other=>other!==element && element.contains(other)));
        if (buttons.length!==1) throw Error('Phrase did not expose a unique Ignore control for this warning.');
        buttons[0].click();
        const observed=await waitFor(()=>{
          requireQAPanel(panel);
          const rows=matching();
          return qa().ready && (rows.length===0 || rows.length===1 && rows[0].issue.ignored);
        });
        if (!observed) throw Error('Phrase did not verify the exception. Inspect its QA pane.');
        return qa();
      });
    }

    function goToQAIssue(expected) {
      return handleQA(async () => {
        const panel = qaPanel();
        const entry = panel && qaEntries(panel)[expected.index];
        if (!entry || !entry.issue.id || ['id', 'message', 'ignored'].some(key => entry.issue[key] !== expected[key])) {
          throw Error('The Phrase QA list changed. Read the current warnings again.');
        }
        const cell = entry.row.querySelector('.type-column');
        if (!enabled(cell)) throw Error('Phrase no longer shows this QA warning.');
        cell.click();
        const active = await waitFor(() => {
          requireQAPanel(panel);
          return doc.querySelector('.twe_segment.twe_active .twe_position')?.textContent.trim() === entry.issue.id;
        });
        if (!active) throw Error('Phrase did not select the warning’s segment.');
        return qa();
      });
    }

    return {
      identify: () => identity,
      snapshot: async () => {
        await readCapabilities();
        const view = currentView(doc);
        return snapshot(mounted(view).map(entry => entry.row), view);
      },
      capabilities: readCapabilities, liveRows, selection, resolveComment,
      scan,
      discover, discoveryProgress: () => discoveryProgress,
      stop: () => { cancelled = true; return {stopped: scanning || discovering || writing || handlingQA}; },
      reveal, applyTarget, restoreTarget, confirmSegment: before => setConfirmation(before, true),
      qa, runQA, loadMoreQA, goToQAIssue, ignoreVerifiedIssue,
    };
  }

  root.CATPhrase = {editorIdentity, shellJobId, hasPhraseParent, openDocument};
})(globalThis);
