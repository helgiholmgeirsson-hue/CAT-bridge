/* Read and edit targets through the Phrase TMS web editor. */
(function (root) {
  const Core = root.CATCore;
  const rowSelector = '.twe_segment[data-position]';
  const catResultsSelector = '.twe_cat_table tr[data-type]';
  const shellOrigin = 'https://cloud.memsource.com';

  const editorIdentity = Core.editorIdentity;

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
    const parts = name.match(/^(?:.*-)?([a-z]{2,3}(?:_[a-z0-9]{2,8})*)-([a-z]{2,3}(?:_[a-z0-9]{2,8})*)-([a-z0-9_-]+)\.mxliff$/i);
    const step = parts?.[3]?.toUpperCase();
    const workflowLabel = doc.querySelector('#navbar-header-container .wf-chip')?.textContent.trim() ?? '';
    const inferredWorkflow = step === 'T' ? 'Translation' : /^(MTP|MTPE)$/.test(step ?? '') ? 'MTPE' : /^R\d*$/.test(step ?? '') ? 'Revision' : 'Unknown';
    const workflow = workflowLabel ? Core.workflow(workflowLabel) : inferredWorkflow;
    const locale = (id, fallback) => {
      const label = doc.getElementById(id)?.getAttribute('placeholder') ?? '';
      const code = label.match(/\(([a-z]{2,3}(?:[-_][a-z0-9]{2,8})*)\)\s*$/i)?.[1];
      return (code ?? fallback ?? '').replace(/_/g, '-').toLowerCase();
    };
    return {
      name, workflow, workflowLabel,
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

  function catResults(panel) {
    const table = panel.querySelector('.twe_cat_table');
    const rows = [...panel.querySelectorAll(catResultsSelector)];
    if (!rows.length) {
      const empty = [...panel.querySelectorAll('p, div, span')].find(node => !node.childElementCount
        && /^No matches or suggestions for this segment[.!]?$/i.test(node.textContent.trim()));
      return {table: empty || table, state: empty ? 'empty' : 'pending', key: '', matches: []};
    }
    const displayed = rows.map(row => {
      const [source, target] = row.querySelectorAll('.memory-result-text');
      const badge = row.querySelector('.memory-result');
      const score = badge?.textContent.trim() ?? '';
      const sourceText = source ? readText(source).text.trim() : '';
      const targetText = target ? readText(target).text.trim() : '';
      const type = row.dataset.type;
      return {type: type === 'TB' || score === 'TB' ? 'TB' : type, score, source: sourceText, target: targetText};
    });
    return {
      table, state: 'results', key: JSON.stringify(displayed),
      matches: displayed.filter(match => ['TM','TB','NT'].includes(match.type) && match.target)
        .map(match => ({...match, source: match.source.slice(0, 1000), target: match.target.slice(0, 1000)})),
    };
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

  function openDocument(doc, url, nativeCommand) {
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
    let highlightSheet=null, revealRequest=null, markedWarning=null;
    function snapshot(rows, view, coverage = 'mounted', reason = '') {
      const meta = view.meta;
      return {
        demo: false, nativePhrase: true, projectId:identity.projectId, jobId: identity.jobId, job: meta.name, project: meta.project,
        workflow: meta.workflow, workflowLabel: meta.workflowLabel,
        sourceLang: meta.sourceLang, targetLang: meta.targetLang,
        jobStatus: view.jobStatus, mounted: mounted(view).length,
        expected: view.reported, jobTotal: view.total, viewSignature: view.signature, coverage, reason,
        segments: rows, cat: '', mappingReady: true,
      };
    }

    function nativeRow(raw, job) {
      if (!Number.isSafeInteger(raw.display) || !Number.isSafeInteger(raw.position) ||
          raw.id == null || typeof raw.source !== 'string' || typeof raw.target !== 'string')
        throw Error('Phrase did not identify a segment and its current text.');
      return {id:String(raw.display), nativeId:String(raw.id), position:raw.position,
        source:raw.source, target:raw.target, locked:raw.locked, confirmed:raw.confirmed, readOnly:raw.rowReadOnly ? true : job.readOnly,
        tagged:raw.hasTags || Core.hasTags(raw.source) || Core.hasTags(raw.target),
        sourceTags:[],targetTags:[],repetition:raw.repetition,firstRepetition:raw.firstRepetition,
        repetitionGroup:raw.group,repException:raw.exception,context:raw.context,notes:raw.notes || [],unresolvedComments:raw.unresolvedComments};
    }
    function safeDom(rows) {
      return nativeCommand ? rows.map(row => ({...row,readOnly:row.readOnly === true ? true : null})) : rows;
    }
    async function stateView(view) {
      if (!nativeCommand) return null;
      let state;
      try { state = await nativeCommand('snapshot'); } catch { return null; }
      if (!state?.job || !Array.isArray(state.rows)) return null;
      const job = state.job;
      const rows = state.rows.map(row => nativeRow(row,job));
      if (new Set(rows.map(r => r.id)).size !== rows.length ||
          new Set(rows.map(r => r.nativeId)).size !== rows.length) throw Error('Open one Phrase job at a time.');
      const snap = snapshot(rows, view);
      // Filtered views may share the same count while containing different rows.
      const textFilter = ['filter-text-source','filter-text-target'].some(id => doc.getElementById(id)?.value);
      const full = !textFilter && view.reported === rows.length &&
        (view.total ?? job.totalSegments) === rows.length;
      snap.segments = full ? rows : mounted(view).map(entry => rows.find(r => r.id === entry.row.id)).filter(Boolean);
      snap.coverage = full ? 'view' : 'mounted';
      snap.readOnly = job.readOnly;
      snap.unsaved = job.unsavedSegments;
      snap.pendingIds = job.pendingIds;
      snap.activeId = job.activeId;
      snap.client = job.client;
      snap.repetitionSettings = job.settings;
      snap.jobTotal = view.total ?? job.totalSegments;
      const known = Core.workflow(job.workflow);
      snap.workflow = job.steps === 0 ? 'Translation' : known !== 'Unknown' ? known : view.meta.workflow;
      snap.workflowLabel = job.steps === 0 ? 'Translation' : job.workflow || view.meta.workflowLabel;
      snap.jobStatus = typeof job.jobStatus === 'string' ? job.jobStatus.slice(0,1).toUpperCase()+job.jobStatus.slice(1).toLowerCase() : view.jobStatus;
      return {snap,rows};
    }
    async function readNativeRow(id, position) {
      const current = await stateView(currentView(doc));
      const row = current?.rows.find(r => r.id === String(id));
      if (!row || (position !== undefined && row.position !== position)) throw Error('The Phrase segment changed. Refresh Discovery.');
      return row;
    }
    async function scan(forDiscovery = false) {
      if (scanning || (discovering && !forDiscovery)) throw Error('A Phrase scan is already running.');
      if (writing || handlingQA) throw Error('Wait for the current Phrase action to finish.');
      scanning=true;
      if (!forDiscovery) cancelled=false;
      try { return await collectView(); }
      finally { scanning=false; }
    }

    async function collectView() {
      const startingView = currentView(doc);
      const live = await stateView(startingView);
      if (cancelled) return {...(live?.snap || snapshot([],startingView)),coverage:'partial',reason:'Scan stopped.'};
      if (live?.snap.coverage === 'view' || live?.snap.unsaved > 0) return live.snap;
      if (startingView.reported === 0 && !mounted(startingView).length) return snapshot([], startingView, 'view');
      const scroll = startingView.scroll;
      if (!scroll.clientHeight) throw Error('Open the Phrase editor before scanning its segments.');
      const previousTop = scroll.scrollTop;
      const found = new Map();
      const offsets = new Map();
      let reason = '';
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
      if (live) {
        const byId = new Map(live.rows.map(row => [row.id,row]));
        const inView = rows.map(row => byId.get(row.id)).filter(Boolean);
        return {...live.snap,segments:inView,coverage:!reason && inView.length === rows.length ? 'view' : 'partial',reason};
      }
      return snapshot(safeDom(rows), current, reason ? 'partial' : 'view', reason);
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

    function cellsVisible(entry,view) {
      if (!entry?.element.isConnected) return false;
      const clip=view.scroll.getBoundingClientRect(), win=doc.defaultView;
      return ['.text-area-source-container','.twe_target'].every(selector=>{
        const box=entry.element.querySelector(selector)?.getBoundingClientRect();
        if (!box || box.width<=0 || box.height<=0) return false;
        const top=Math.max(clip.top,0), bottom=Math.min(clip.bottom,win.innerHeight);
        const height=Math.min(box.bottom,bottom)-Math.max(box.top,top);
        const width=Math.min(box.right,clip.right,win.innerWidth)-Math.max(box.left,clip.left,0);
        return width>=Math.min(24,box.width)-.5 && height>0 && height>=Math.min(box.height,(bottom-top)*.85)-1;
      });
    }

    function clearReveal(id) {
      if (revealRequest?.id===String(id)) revealRequest=null;
      const scroll=doc.getElementById('translation-table-virtual-scroll');
      if (scroll?.dataset.catBridgeReview===String(id)) {
        delete scroll.dataset.catBridgeReview;
        markWarning(null);
      }
      return true;
    }

    function markWarning(expected) {
      markedWarning?.removeAttribute('data-cat-bridge-warning');
      markedWarning=null;
      const panel=expected && qaPanel();
      if (!panel) return;
      const matches=qaEntries(panel).filter(({issue})=>issue.id===expected.id &&
        issue.message===expected.message && issue.ignored===expected.ignored);
      const match=matches.length===1 ? matches[0] : matches.find(({issue})=>issue.index===expected.index);
      if (!match) return;
      markedWarning=match.row;
      markedWarning.setAttribute('data-cat-bridge-warning','');
      for (let box=markedWarning.parentElement;box && panel.contains(box);box=box.parentElement) {
        if (box.scrollHeight<=box.clientHeight || !/auto|scroll/.test(doc.defaultView.getComputedStyle(box).overflowY)) continue;
        const row=markedWarning.getBoundingClientRect(), viewport=box.getBoundingClientRect();
        if (row.top<viewport.top) box.scrollTop+=row.top-viewport.top;
        else if (row.bottom>viewport.bottom) box.scrollTop+=row.bottom-viewport.bottom;
        break;
      }
    }

    function highlightRow(entry,view,warning) {
      // The rule follows a verified position across virtualised DOM replacements. It never selects an editor input.
      if (!highlightSheet) {
        highlightSheet=new doc.defaultView.CSSStyleSheet();
        doc.adoptedStyleSheets=[...doc.adoptedStyleSheets,highlightSheet];
      }
      const {id,position}=entry.row;
      view.scroll.dataset.catBridgeReview=id;
      const row='#translation-table-virtual-scroll[data-cat-bridge-review="'+id+'"] .twe_segment[data-position="'+position+'"]';
      highlightSheet.replaceSync(row+' { box-shadow:inset 3px 0 #3386c5; } '+row+' .text-area-source-container, '+row+
        ' .twe_target, #qa-results-table tr[data-cat-bridge-warning] .type-column { outline:2px solid #6aa9d7; outline-offset:-2px; }');
      markWarning(warning?.id===id ? warning : null);
    }

    async function reveal(id, position, highlight = false, expectedView, warning) {
      if (scanning || discovering || writing || handlingQA) throw Error('Wait for the current Phrase action to finish.');
      if (!highlight) {
        const entry=await locateSegment(id,position);
        if (!nativeCommand) return entry.row;
        const live=await stateView(currentView(doc));
        return live?.rows.find(row=>row.id===String(id)) || {...entry.row,readOnly:null};
      }
      const view=currentView(doc), request={id:String(id)};
      const oldId=view.scroll.dataset.catBridgeReview;
      if (oldId && oldId!==request.id) clearReveal(oldId);
      revealRequest=request;
      function ensureView() {
        const now=currentView(doc);
        if (revealRequest!==request || now.scroll!==view.scroll || now.signature!==view.signature ||
            (expectedView!==undefined && expectedView!==now.signature)) throw Error('The Phrase view changed. Refresh suggestions.');
      }
      ensureView();
      const live=await stateView(view);
      ensureView();
      let native=live?.rows.find(row=>row.id===request.id);
      if (live && (!native || (position!==undefined && native.position!==position))) throw Error('The segment changed. Refresh suggestions.');
      const locate=()=>mounted(view).find(item=>item.row.id===request.id && (position===undefined || item.row.position===position));
      let entry=locate();
      if (!cellsVisible(entry,view)) {
        if (live?.snap.unsaved>0 || (!live && doc.activeElement?.closest('.twe_segment') &&
            doc.activeElement.matches('input,textarea,[contenteditable="true"]'))) throw Error('Finish your active edit in Phrase, then retry.');
        if (!entry) {
          if (anchorSignature!==view.signature) { anchors.clear(); anchorSignature=view.signature; }
          const cached=anchors.get(request.id);
          const max=Math.max(0,view.scroll.scrollHeight-view.scroll.clientHeight);
          const index=live?.snap.coverage==='view' ? live.rows.findIndex(row=>row.id===request.id) : -1;
          if (cached!==undefined || index>=0) {
            view.scroll.scrollTop=cached ?? max*index/Math.max(1,live.rows.length-1);
            await pause();
            ensureView();
          }
          if (!locate()) await scanDomAnchors(view,locate,ensureView);
          entry=locate();
        }
        if (!entry) throw Error('The segment is outside the current Phrase view. Check the editor filters.');
        entry.element.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
        await pause();
        if (native) native=await readNativeRow(request.id,native.position);
        ensureView();
        entry=locate();
      }
      if (!cellsVisible(entry,view)) throw Error('Phrase could not show the source and target. Open the editor and try again.');
      anchors.set(request.id,view.scroll.scrollTop);
      anchorSignature=view.signature;
      highlightRow(entry,view,warning);
      return native || (nativeCommand ? {...entry.row,readOnly:null} : entry.row);
    }

    async function scanDomAnchors(view,locate,ensureView) {
      const scroller=view.scroll;
      if (!scroller.clientHeight) throw Error('Open the Phrase editor before revealing a segment.');
      const step=Math.max(1,Math.floor(scroller.clientHeight*.8));
      for (let top=0;top<scroller.scrollHeight+step;top+=step) {
        scroller.scrollTop=top;
        await pause();
        ensureView();
        for (const {row} of mounted(view)) anchors.set(row.id,scroller.scrollTop);
        if (locate()) return;
        if (scroller.scrollTop>=scroller.scrollHeight-scroller.clientHeight-1) break;
      }
    }

    const activeId = () => doc.querySelector('.twe_segment.twe_active .twe_position')?.textContent.trim();
    const catPanel = () => {
      const panel = doc.getElementById('cat-panel-content');
      return panel?.getClientRects().length ? panel : null;
    };

    // Read-only lookups through the Phrase state bridge (phrase-state.js in the page's MAIN world).
    // They use Phrase's own TM and termbase requests, so no row is selected and no source cell is clicked.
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
          else reject(Error(data.error || 'The Phrase state bridge failed.'));
        }
        view.addEventListener('message', receive);
        // The message stays in this window; an opaque origin (a local test document) cannot be named.
        view.postMessage({catBridgeState: 'request', id, method, args}, view.location.origin === 'null' ? '*' : view.location.origin);
      });
    }

    const comparableText = value => String(value || '').replace(/[\s\u00a0\u202f]+/g, ' ').trim();

    function stateMatches(entry) {
      const terms = (entry.tb || []).flatMap(term => (term.targets || []).filter(t => t.text).map(t => ({
        type:'TB',score:'',status:t.forbidden?'forbidden':t.required?'required':t.preferred?'preferred':String(t.status || ''),
        name:String(term.termBase || ''),note:String(t.note || ''),caseSensitive:t.caseSensitive === true,
        source:String(term.source || ''),target:String(t.text)})));
      const memories = (entry.tm || []).filter(m => m.target).sort((a,b)=>b.score-a.score).slice(0,5).map(m => ({
        type:'TM',score:Number.isFinite(m.score)?String(Math.round(m.score*100)):'',
        name:String(m.memory || ''),source:String(m.source || ''),target:String(m.target)}));
      return [...terms,...memories];
    }

    async function discover(lookUp = true) {
      if (scanning || discovering || writing || handlingQA) throw Error('Another Phrase editor action is still running.');
      const view = currentView(doc);
      const progress = {read:0,total:view.total,checked:0,visited:0,phase:'rows',method:'state'};
      const records = [];
      const finish = (base,reason) => ({snapshot:base,...progress,reason,records,phase:'finished',
        complete:!reason && base.coverage==='view' && base.jobTotal===base.segments.length && progress.checked===progress.read});
      discovering=true; cancelled=false; discoveryProgress=progress;
      try {
        if (doc.activeElement?.matches('.twe_target input.twe-main-input') && !nativeCommand) {
          return finish(snapshot(safeDom(mounted(view).map(item=>item.row)),view),'Finish the active target edit in Phrase, then refresh Discovery.');
        }
        const base=await scan(true);
        progress.read=base.segments.length;
        let request = nativeCommand;
        if (!request && stateBridgeReady() && (await stateRequest('health',null,3000).catch(()=>null))?.ok)
          request=(method,args)=>stateRequest(method,args,90000);
        const lookupAllowed = lookUp && request && (!nativeCommand || base.segments.some(row=>row.nativeId));
        progress.phase='matches';
        if (lookupAllowed) {
          for (let start=0; start<base.segments.length && !cancelled; start+=20) {
            const batch=base.segments.slice(start,start+20);
            const result=await request('lookups',{displays:batch.map(r=>Number(r.id))}).catch(()=>null);
            const found=new Map((result?.segments||[]).map(r=>[String(r.display),r]));
            for (const row of batch) {
              const entry=found.get(row.id);
              const matchesSource=Boolean(entry && !entry.error && comparableText(entry.plainSource)===comparableText(row.source.replace(/\{\d+[>}]|<\d+\}/g,'')));
              const checked=matchesSource && entry.complete!==false;
              records.push({id:row.id,source:row.source,checked,
                note:(matchesSource?entry.notes || []:row.notes || []).join('\n').slice(0,1800),matches:matchesSource?stateMatches(entry):[]});
              progress.visited++;
              if (checked) progress.checked++;
            }
          }
        }
        const reason=cancelled?'Discovery stopped.':base.reason ||
          (base.jobTotal!==progress.read?'Only part of this job is in the current Phrase view.':'') ||
          (progress.checked!==progress.read?(lookUp?'Some TM or termbase evidence is unavailable. Refresh Discovery to retry.':'TM and termbase lookups are off.'):'');
        return finish(base,reason);
      } finally { discovering=false; discoveryProgress=null; }
    }

    async function nativeWrite(method,before,args) {
      if (writing || discovering || scanning || handlingQA) throw Error('Another Phrase action is still running.');
      writing=true;
      cancelled=false;
      try {
        const row=await readNativeRow(before.id,before.position);
        if (!Core.same(before,row) || row.readOnly!==false || row.locked!==false) throw Error('The Phrase segment changed or is read-only. Refresh Discovery.');
        if (cancelled) throw Error('Stopped before the Phrase action.');
        await nativeCommand(method,{before,...args});
        return await readNativeRow(before.id,before.position);
      } finally { writing=false; }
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
      if (nativeCommand) {
        if (!before?.nativeId) throw Error('Phrase has not verified write access. Refresh Discovery.');
        if (!restoring) Core.checkUpdate(before,before,replacement);
        Core.expectedTarget(before,replacement);
        return nativeWrite('update',before,{text:replacement});
      }
      if (restoring) {
        if (typeof replacement !== 'string' || Core.hasTags(replacement) || /<\d+\}/.test(replacement)) {
          throw Error('Restore tagged content in Phrase.');
        }
      } else Core.checkUpdate(before, before, replacement);
      if (!Number.isSafeInteger(before.position) || !/^\d+$/.test(before.id)) {
        throw Error('The edit is missing a stable Phrase segment identifier.');
      }
      if (!Core.phraseDraftable(before, currentView(doc).jobStatus)) throw Error('This Phrase row is outside the editable scope.');

      const after = Core.expectedTarget(before, replacement);
      const requireOriginal = row => {
        if (!sameRow(before, row)) throw Error('The Phrase target or segment state changed after the preview.');
      };
      const session = currentView(doc);
      const readEntry = () => {
        const entry = findInView(session, before);
        if (!entry || !Core.phraseDraftable(entry.row, session.jobStatus)) {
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
      cancelled = false;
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

    async function setConfirmation(before, confirmed, peers=[]) {
      if (scanning || discovering || writing || handlingQA) throw Error('Another Phrase editor action is still running.');
      if (nativeCommand) {
        if (!before?.nativeId || !Core.phraseConfirmable({...before,confirmed:false},'')) throw Error('This segment cannot be confirmed.');
        return nativeWrite('confirm',before,{confirmed,peers});
      }
      if (!Number.isSafeInteger(before?.position) || !/^\d+$/.test(before.id)) {
        throw Error('Confirmation requires a stable Phrase segment identifier.');
      }
      const session = currentView(doc);
      if (before.confirmed !== !confirmed || !Core.phraseConfirmable({...before, confirmed:false}, session.jobStatus)) {
        throw Error('Choose an unlocked Phrase segment with the expected confirmation state.');
      }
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
      cancelled = false;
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

    async function restoreTarget(before, replacement, originalConfirmed, peers=[]) {
      if (scanning || discovering || writing || handlingQA) throw Error('Another Phrase editor action is still running.');
      if (!before || typeof replacement !== 'string' || typeof originalConfirmed !== 'boolean'
        || !Core.phraseDraftable({...before, confirmed:false}, currentView(doc).jobStatus)
        || before.confirmed === null || (!before.nativeId && (Core.hasTags(replacement) || /<\d+\}/.test(replacement)))) {
        throw Error('Choose an editable Phrase target recorded in the change history.');
      }
      cancelled = false;
      const requireRunning = () => {
        if (cancelled) throw Error('Restore stopped. Inspect the segment in Phrase before retrying.');
      };
      let current = nativeCommand ? await readNativeRow(before.id,before.position) : await reveal(before.id,before.position);
      requireRunning();
      if (!sameRow(before, current)) throw Error('The Phrase target changed after the restore preview.');
      if (before.target === replacement && before.confirmed === originalConfirmed) return current;
      if (current.confirmed) current = await setConfirmation(current,false,peers);
      try {
        requireRunning();
        if (current.target !== replacement) current = await applyTarget(current, replacement, true);
        requireRunning();
        return originalConfirmed ? await setConfirmation(current,true,peers) : current;
      } catch(error) {
        // If only CB's preliminary unconfirmation succeeded, recover it on a clean,
        // independent segment. Never replace a target that changed during the operation.
        if (before.confirmed && !cancelled && nativeCommand) {
          const view=await stateView(currentView(doc)).catch(()=>null);
          const live=view?.rows.find(row=>row.id===before.id);
          if (view?.snap.unsaved===0 && sameRow({...before,confirmed:false},live) &&
              !before.repetition && !before.firstRepetition && before.repetitionGroup==null)
            await setConfirmation(live,true).catch(()=>{});
        }
        throw error;
      }
    }

    const qaPanel = () => doc.querySelector('#qa-panel.active');

    function qaIgnoreState(row) {
      const explicit=row.querySelector('[data-qa-ignore-state]');
      const cell=row.querySelector('.ignore-column,.qa-ignore-column,[data-column="ignore"]') ||
        (row.querySelector('td:last-child svg,td:last-child button') ? row.lastElementChild : null);
      const mark=explicit || cell?.querySelector('button,[role="button"],svg,use') || cell;
      const descriptions=[explicit,cell,mark,mark?.querySelector('use'),row.querySelector('[aria-label*="ignore" i],[title*="ignore" i]')].filter(Boolean)
        .flatMap(el=>['aria-label','title','data-icon','data-qa-ignore-state','class','href','xlink:href'].map(key=>el.getAttribute(key)||'')).join(' ');
      const ignored=Boolean(row.querySelector('.qa-ignored')) || /is-ignored|remove ignore|unignore|eye[-_ ]?(?:slash|off)|visibility[_-]off/i.test(descriptions);
      const blocked=/unignorable|cannot be ignored|can.t be ignored|not ignorable|ignore-disabled/i.test(descriptions) ||
        [cell,mark].some(el=>el?.matches('[disabled],[aria-disabled="true"],.disabled')) || mark?.closest('[disabled],[aria-disabled="true"]');
      const control=explicit || row.querySelector('[aria-label="Ignore" i],[title="Ignore" i]') ||
        (/\bignore\b|\beye\b|visibility/i.test(descriptions) ? mark : null);
      return {ignored,control:!ignored && !blocked && enabled(control) ? control : null};
    }

    function qaEntries(panel) {
      const rows = Array.from(panel.querySelectorAll('#qa-results-table tr')).filter(row => row.querySelector('.type-column'));
      let groupId='', groupEnd=0, section;
      return rows.map((row, index) => {
        // A tr's seq-no numbers the QA findings. The segment number is printed in
        // the first cell of its group and can span several warnings.
        if (section!==row.parentElement) {section=row.parentElement;groupId='';groupEnd=0;}
        const cell=row.querySelector('.seq-no');
        const printed=cell?.textContent.trim();
        if (printed) {
          groupId=/^[1-9]\d*$/.test(printed)?printed:'';
          groupEnd=cell.rowSpan===0?Infinity:row.sectionRowIndex+cell.rowSpan;
        } else if (!cell && row.sectionRowIndex>=groupEnd) {
          groupId='';
        }
        const type = row.querySelector('.type-column')?.textContent.trim() ?? '';
        const info = row.querySelector('.info-column')?.textContent.trim() ?? '';
        const message = info && info !== type ? type + ' · ' + info : type;
        const state=qaIgnoreState(row);
        return {row, issue:{index,id:groupId,type,message:message.slice(0,600),ignored:state.ignored,canIgnore:Boolean(groupId && state.control)}};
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
      const table = panel.querySelector('#qa-results-table');
      const declared = Number(table?.getAttribute('aria-rowcount') || 0);
      const missing = Number.isSafeInteger(declared) ? Math.max(0,declared-(table?.rows?.length || 0)) : 0;
      return {
        issues: entries.map(entry => entry.issue), listed: entries.length+missing,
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
        const resultsSelector='.qa-panel-body,#qa-results-table';
        const observer = new doc.defaultView.MutationObserver(records => {
          if (records.some(record=>record.target.parentElement?.closest(resultsSelector) || record.target.closest?.(resultsSelector) ||
              [...record.addedNodes,...record.removedNodes].some(el=>el.matches?.(resultsSelector) || el.querySelector?.(resultsSelector)))) lastUpdate=Date.now();
        });
        // A second run can produce the same rows. Phrase may report completion
        // through a newly posted notification without replacing the results table.
        const completionSelector='[role="status"],[role="alert"],.toast,.toast-message,.notification';
        const notified=new doc.defaultView.MutationObserver(records=>{
          for (const record of records) for (const added of record.addedNodes) {
            const el=added.nodeType===1 ? added : added.parentElement;
            const notice=el?.closest(completionSelector) || el?.querySelector(completionSelector);
            if (notice && /^QA completed\b/i.test(notice.textContent.trim())) lastUpdate=Date.now();
          }
        });
        notified.observe(doc.body,{childList:true,subtree:true});
        observer.observe(panel, {childList:true, subtree:true, characterData:true, attributes:true,
          attributeFilter:['aria-busy','hidden','aria-hidden']});
        try {
          run.click();
          const result = await waitFor(() => {
            requireQAPanel(panel);
            if (!lastUpdate || Date.now() - lastUpdate < 300 || !enabled(panel.querySelector('#qa-run-button'))) return null;
            const results = qa();
            return results.ready ? results : null;
          }, 90000);
          if (!result) throw Error('Phrase has not verified this QA run. Check the editor and retry QA.');
          return result;
        } finally {
          observer.disconnect();
          notified.disconnect();
        }
      });
    }

    function loadMoreQA() {
      return handleQA(async () => {
        const panel = qaPanel();
        const button = panel && moreQAButton(panel);
        if (!button) throw Error('Phrase has no available Show more control.');
        const before = qa().issues.length;
        button.click();
        const results = await waitFor(() => {
          requireQAPanel(panel);
          const current = qa();
          return current.issues.length > before ? current : null;
        }, 10000);
        if (!results) throw Error('Phrase did not show additional warnings. Use Read QA list to refresh.');
        return results;
      });
    }

    function ignoreVerifiedIssue(expected) {
      return handleQA(async () => {
        const panel=qaPanel();
        const writable = nativeCommand ? (await stateView(currentView(doc)))?.snap.readOnly === false : currentView(doc).jobStatus === 'Accepted';
        if (!panel || !writable) throw Error('Open QA in a writable Phrase job.');
        const matching=()=>qaEntries(panel).filter(entry=>entry.issue.id===expected.id && entry.issue.message===expected.message);
        const entries=matching();
        const entry=entries[0];
        if (!expected.id || entries.length!==1 || entry.issue.index!==expected.index || entry.issue.ignored) throw Error('The Phrase warning changed. Run QA again.');
        const {control}=qaIgnoreState(entry.row);
        if (!control) throw Error('Phrase does not offer Ignore for this warning.');
        if (typeof control.click==='function') control.click();
        else control.dispatchEvent(new doc.defaultView.MouseEvent('click',{bubbles:true,cancelable:true}));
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
      snapshot: () => {
        const view = currentView(doc);
        const fromDom = () => snapshot(safeDom(mounted(view).map(entry => entry.row)),view);
        return nativeCommand ? stateView(view).then(live=>live?.snap || fromDom()) : fromDom();
      },
      row: (id,position) => nativeCommand ? readNativeRow(id,position) : reveal(id,position),
      scan,
      discover, discoveryProgress: () => discoveryProgress,
      stop: () => { cancelled = true; revealRequest=null; return {stopped: scanning || discovering || writing || handlingQA}; },
      reveal, clearReveal, applyTarget, restoreTarget,
      saveDraft:before=>nativeWrite('saveDraft',before,{}), confirmSegment: (before,peers) => setConfirmation(before,true,peers),
      qa, runQA, loadMoreQA, goToQAIssue, ignoreVerifiedIssue,
    };
  }

  root.CATPhrase = {editorIdentity, shellJobId, hasPhraseParent, openDocument};
})(globalThis);
