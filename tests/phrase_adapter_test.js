// Reusable editor fixture with invented segments and formatting markers.
function mountPhraseFixture({count=95, persist=false, cat=false, staleAt=null, jobTotal=count,
  title='Winter shop-en-da_dk-MTP.mxliff', chip='MT Post-Editing', status='Accepted', data=null}={}) {
  // `data` replaces the invented rows with plain ones and turns off the special rows below.
  const special = !data;
  if (data) count = jobTotal = data.length;
  document.title = title + ' - CAT web editor';
  document.body.innerHTML = `
    <header id="navbar-header-container">${chip ? `<div class="wf-chip">${chip}</div>` : ''}</header>
    <button id="job-status-button">${status}</button>
    <div id="status-bar-segments"></div>
    <input id="filter-text-source" placeholder="Filter source (en)"><input id="filter-text-target" placeholder="Filter target (da-dk)">
    <div role="table" id="twe_translation_table" aria-rowcount="${count}">
      <div id="translation-table-virtual-scroll" style="height:180px;overflow-y:scroll">
        <div id="virtual-content" style="height:${count*30}px;position:relative"></div>
      </div>
    </div>
    <div id="qa-tab"><button aria-label="QA">QA</button></div>
    <div id="qa-panel" hidden>
      <button id="qa-run-button">Run all checks</button>
      <div class="qa-panel-body">Run selected QA checks via the button above</div>
    </div>${cat ? `<div id="right-panel-navigation-tabs"><button aria-label="CAT">CAT</button></div>
      <div id="cat-panel-content" hidden><p>Select a segment to see matches and suggestions from your resources</p></div>
      <button id="context-note-tab" role="tab" aria-selected="false">Context note</button>
      <button id="in-ctx-preview-tab" role="tab" aria-selected="true">Preview</button>
      <div id="context-note-content" hidden></div>` : ''}`;
  const scroller = document.getElementById('translation-table-virtual-scroll');
  const canvas = document.getElementById('virtual-content');
  const segmentStatus = document.getElementById('status-bar-segments');
  // QWebEngine can run this fixture without a compositor or a visible viewport.
  const hiddenViewport = innerWidth === 0 || innerHeight === 0;
  let revealedTarget = null;
  if (hiddenViewport) {
    Object.defineProperty(window, 'innerWidth', {configurable: true, value: 900});
    Object.defineProperty(window, 'innerHeight', {configurable: true, value: 600});
    scroller.getBoundingClientRect = () => ({left: 0, right: 900, top: 0, bottom: 180});
    document.elementFromPoint = () => revealedTarget;
  }
  const rows = Array.from({length: 95}, (_, index) => ({
    source: 'Example source ' + (index + 1), target: 'Eksempel ' + (index + 1),
  }));
  rows[0] = {source: ' Exact space\u00a0before this. ', target: ' Præcis luft\u00a0her. '};
  rows[2] = {source: 'Save up to 50% today.', target: 'Spar op til 50 % i dag.'};
  rows[6].target = '';
  rows[7].partialSelection = true;
  rows[8].ignorePaste = true;
  rows[9].trimPaste = true;
  if (data) rows.splice(0, rows.length, ...data.map(row => ({...row})));
  rows.length=count;
  const isConfirmed = index => Boolean(rows[index]?.confirmed || (special && index === 4));
  const isLocked = index => special && index === 3;
  const threads = [];
  const writes = [];
  const storageKey='catbridge-test-job';
  if (persist) {
    const saved=JSON.parse(localStorage.getItem(storageKey)??'null');
    if (saved) rows.splice(0,rows.length,...saved);
  }
  function save() {
    if (persist) localStorage.setItem(storageKey,JSON.stringify(rows));
  }
  const pastes = [];
  const blurs = [];
  const confirmations = [];
  let editorSelection = new Set();
  let activeSource = null;
  let catRequest = 0;
  let statusClicks = 0;
  const catPane = document.getElementById('cat-panel-content');
  const notePane = document.getElementById('context-note-content');
  if (cat) {
    document.querySelector('#right-panel-navigation-tabs button').onclick = () => { catPane.hidden = false; };
    const noteTab = document.getElementById('context-note-tab');
    const previewTab = document.getElementById('in-ctx-preview-tab');
    const showNotes = open => {
      notePane.hidden = !open;
      noteTab.setAttribute('aria-selected', String(open));
      previewTab.setAttribute('aria-selected', String(!open));
    };
    noteTab.onclick = () => showNotes(true);
    previewTab.onclick = () => showNotes(false);
  }
  document.getElementById('job-status-button').addEventListener('click', () => statusClicks++);
  function showCAT(index) {
    activeSource = index;
    for (const row of canvas.querySelectorAll('.twe_segment')) {
      row.classList.toggle('twe_active', Number(row.dataset.position) === index);
    }
    notePane.textContent = index === 0 ? 'Use the approved Danish wording.' : '';
    const request = ++catRequest;
    if (index + 1 === staleAt) return;
    catPane.innerHTML = '<p>No matches or suggestions for this segment</p>';
    if (index === 2) return;
    setTimeout(() => {
      if (request !== catRequest) return;
      catPane.innerHTML = `<table class="twe_cat_table"><tbody>
        <tr data-type="TM"><td class="memory-result-text">Example ${index+1}</td>
        <td class="memory-result">101</td><td class="memory-result-text">TM target ${index+1}</td></tr>
        ${index === 0 ? '<tr data-type="TB"><td class="memory-result-text">Memory</td><td class="memory-result">TB</td><td class="memory-result-text">Oversættelseshukommelse</td></tr>' : ''}
      </tbody></table>`;
    }, 255);
  }
  function populate() {
    const confirmedCount=rows.filter((row,index)=>isConfirmed(index)).length;
    segmentStatus.setAttribute('aria-label',`Confirmed ${confirmedCount} segments out of ${jobTotal}`);
    const first = Math.max(0, Math.floor(scroller.scrollTop / 30) - 2);
    const nodes = [];
    for (let index = first; index < Math.min(rows.length, first + 12); index++) {
      const el = document.createElement('div');
      el.className = editorSelection.has(index) ? 'twe_segment twe_selected' : 'twe_segment';
      if (index === activeSource) el.classList.add('twe_active');
      el.dataset.position = String(index);
      el.style.cssText = 'height:30px;width:100%;display:grid;align-items:center;grid-template-columns:30px 1fr 1fr 20px 20px;position:absolute;top:' + (index * 30) + 'px';
      el.innerHTML = `<span class="twe_position">${index+1}</span>
        <div class="text-area-source-container"><div class="te_text_container"></div></div>
        <div class="twe_target ${special&&index===1?'read-only':''}"><div class="te_text_container" style="min-height:20px;white-space:pre-wrap"></div><input class="twe-main-input" style="position:absolute;width:1px;height:1px;opacity:0;pointer-events:none"></div>
        <span class="lock_icon" aria-label="${isLocked(index)?'Locked':special&&index===5?'Unknown':'Unlocked'}"></span>
        <div class="twe_confirm_icon"><button aria-label="${isConfirmed(index)?'Confirmed':'Not confirmed'}"></button></div>`;
      const source = el.querySelector('.text-area-source-container .te_text_container');
      const target = el.querySelector('.twe_target .te_text_container');
      const input = el.querySelector('input.twe-main-input');
      el.querySelector('.twe_position').onclick = () => {
        if (rows[index].rejectSelection) return;
        editorSelection = new Set([index]);
        for (const selected of canvas.querySelectorAll('.twe_selected')) selected.classList.remove('twe_selected');
        el.classList.add('twe_selected');
      };
      const confirm = el.querySelector('.twe_confirm_icon button');
      el.addEventListener('keydown', event => {
        const platformModifier = /mac/i.test(navigator.platform) ? event.metaKey : event.ctrlKey;
        if (event.code !== 'Enter' || !platformModifier || !event.shiftKey
          || editorSelection.size !== 1 || !editorSelection.has(index) || !rows[index].confirmed) return;
        rows[index].confirmed = false;
        save();
        populate();
      });
      confirm.onclick = () => {
        confirmations.push({id:index+1, selected:[...editorSelection].map(position=>position+1)});
        // A scroll can replace the mounted row while confirmation is pending.
        populate();
        setTimeout(() => {
          rows[index].confirmed = true;
          if (Number.isInteger(rows[index].repeatTo)) {
            const repeated=rows[rows[index].repeatTo];
            repeated.target=rows[index].target;
            repeated.confirmed=true;
          }
          save();
          populate();
          if (rows[index].hideAfterConfirmation) {
            document.getElementById('twe_translation_table').setAttribute('aria-rowcount','94');
            canvas.querySelector(`[data-position="${index}"]`)?.remove();
          }
        }, 75);
      };
      if (hiddenViewport) {
        target.getBoundingClientRect = () => ({left: 200, right: 500, top: 30, bottom: 50, width: 300, height: 20});
        el.scrollIntoView = () => { revealedTarget = target; };
      }
      source.textContent = rows[index].source;
      if (cat) source.addEventListener('mousedown', () => showCAT(index));
      function renderTarget() {
        const run = document.createElement('span');
        run.className = 'te_txt';
        run.textContent = rows[index].target;
        target.textContent = '';
        target.append(run);
      }
      renderTarget();
      target.addEventListener('mousedown', () => input.focus({preventScroll:true}));
      input.addEventListener('keydown', event => {
        if (event.code === 'Backspace' && target.querySelector('.te_highlight_selection')) {
          event.preventDefault();
          rows[index].target = '';
          renderTarget();
          return;
        }
        if (!(event.ctrlKey || event.metaKey) || event.code !== 'KeyA') return;
        event.preventDefault();
        const span = target.firstElementChild;
        if (rows[index].partialSelection) {
          const rest = span.cloneNode(true);
          rest.textContent = span.textContent.slice(1);
          span.textContent = span.textContent.slice(0,1);
          span.after(rest);
        }
        span.classList.add('te_highlight_selection');
      });
      input.addEventListener('paste', event => {
        pastes.push(index+1);
        event.preventDefault();
        if (rows[index].ignorePaste) return;
        const text = event.clipboardData.getData('text/plain');
        rows[index].target = rows[index].trimPaste ? text.trim() : text;
        renderTarget();
      });
      const nativeBlur = input.blur.bind(input);
      input.blur=()=>{blurs.push(index+1);nativeBlur();};
      input.addEventListener('blur',save);
      if (rows[index].nativeTagged) {
        const inline=(kind,token)=>{
          const tag=document.createElement('span');
          tag.className='te_tag te_tag_'+kind;
          tag.dataset.tagId='1';tag.dataset.tagContent=token;
          tag.contentEditable='false';tag.textContent='1';return tag;
        };
        for (const [container,value] of [[source,rows[index].source],[target,rows[index].target]]) {
          const text=document.createElement('span');
          text.className='te_txt';text.textContent=value;
          container.replaceChildren(inline('open','{1>'),text,inline('close','<1}'));
        }
        target.contentEditable='true';
        target.addEventListener('mousedown',event=>{event.stopImmediatePropagation();target.focus();},true);
        target.addEventListener('input',()=>{rows[index].target=target.querySelector('.te_txt').textContent;});
      }
      if (special && index === 2) {
        source.innerHTML = `<span class="te_tag te_tag_open" data-tag-id="1" data-tag-content="{1&gt;" data-tag-type="Font" title='Type: Font Content: &lt;Font html:Color="#FF0000"&gt;'>1<span>private label</span></span><span class="te_txt">Save up to </span><span class="te_tag te_tag_close" data-tag-id="1" data-tag-content="&lt;1}">1</span><span class="te_txt">50% today.</span>`;
      }
      nodes.push(el);
    }
    canvas.textContent = '';
    canvas.append(...nodes);
  }
  scroller.addEventListener('scroll', populate);
  // Keep the fixture's virtualizer deterministic in hidden browser test views.
  const nativeScroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
  Object.defineProperty(scroller, 'scrollTop', {
    get() { return nativeScroll.get.call(this); },
    set(value) { nativeScroll.set.call(this, value); populate(); },
  });
  populate();
  return {
    canvas, scroller, rows, pastes, blurs, confirmations, populate, save, isConfirmed, isLocked, threads, writes,
    activeDisplay: () => activeSource === null ? null : activeSource + 1,
    activate(display) { activeSource = display - 1; populate(); },
    select(positions) { editorSelection=new Set(positions); populate(); },
    get catRequests() { return catRequest; },
    get statusClicks() { return statusClicks; },
  };
}

// Stands in for phrase-state.js in the extension tests: Phrase's state is the fixture rows. Reads
// and writes follow the bridge protocol, including the checks the adapter makes before writing.
function installFixtureBridge(fixture, {readOnly = false, status = 'ACCEPTED', steps = null, notes = {},
  lookups = display => ({tm: [{score: 1.01, source: 'Example ' + display, target: 'TM target ' + display, memory: 'Practice TM'}], tb: []})} = {}) {
  window.__catBridgeStateLoaded = true; // keep the extension's own bridge out of the fixture
  const norm = value => String(value ?? '').replace(/[\s\u00a0\u202f]+/g, ' ').trim();
  const fail = (code, message) => Object.assign(Error(message), {code});
  const segment = display => {
    const row = fixture.rows[display - 1];
    if (!row) throw fail('NO_SEGMENT', 'Segment not found: ' + display);
    return row;
  };
  const guard = (display, source, expected) => {
    if (readOnly) throw fail('READ_ONLY', 'Phrase opened this job read-only.');
    const row = segment(display);
    if (fixture.isLocked(display - 1)) throw fail('LOCKED', 'Segment is locked.');
    if (source != null && norm(row.source) !== norm(source)) throw fail('WRONG_SEGMENT', 'The segment source in Phrase differs from the reviewed source.');
    if (expected != null && row.target !== expected) throw fail('CONFLICT', 'Target changed in Phrase since it was reviewed.');
    return row;
  };
  const state = () => fixture.rows.map((row, index) => ({target: row.target, confirmed: fixture.isConfirmed(index)}));
  const methods = {
    health: () => ({ok: true}),
    capabilities: () => ({readOnly, jobStatus: status, workflowSteps: steps, unsaved: 0,
      repetitions: {propagate: true, confirm: true, toLocked: false}}),
    lookups: ({displays}) => ({segments: displays.map(display => ({display, plainSource: segment(display).source,
      notes: notes[display] || [], ...lookups(display)}))}),
    rows: () => fixture.rows.map((row, index) => ({display: index + 1, source: row.source, target: row.target,
      confirmed: fixture.isConfirmed(index), locked: fixture.isLocked(index)})),
    saved: () => ({unsaved: 0}),
    selection: () => ({active: fixture.activeDisplay(), unsaved: 0,
      threads: fixture.threads.filter(thread => thread.display === fixture.activeDisplay() && thread.state !== 'resolved')}),
    applyPlain: ({display, source, expected, target}) => {
      const row = guard(display, source, expected);
      if (row.target === target) return {display, changed: false, saved: false, target, affected: [], unexpected: []};
      row.target = target;
      fixture.writes.push(display);
      fixture.save();
      fixture.populate();
      return {display, changed: true, saved: true, prefilled: false, target, affected: [display], unexpected: []};
    },
    confirm: ({display, source, expected, confirmed}) => {
      const row = guard(display, source, expected);
      const before = state();
      row.confirmed = confirmed === true;
      if (row.confirmed && Number.isInteger(row.repeatTo)) {
        const repeated = fixture.rows[row.repeatTo];
        repeated.target = row.target;
        repeated.confirmed = true;
      }
      fixture.confirmations.push({id: display, selected: [display], via: 'state'});
      fixture.save();
      fixture.populate();
      const after = state();
      const changed = after.map((now, index) => ({display: index + 1, textChanged: now.target !== before[index].target,
        levelChanged: now.confirmed !== before[index].confirmed})).filter(item => item.textChanged || item.levelChanged);
      const others = changed.filter(item => item.display !== display);
      return {display, confirmed: fixture.isConfirmed(display - 1), changed,
        propagated: others.filter(item => item.textChanged).map(item => item.display),
        alsoConfirmed: others.filter(item => item.levelChanged).map(item => item.display)};
    },
    resolveComment: ({threadId}) => {
      const thread = fixture.threads.find(item => item.threadId === threadId);
      if (!thread) throw Error('That comment thread is not part of this job.');
      thread.state = 'resolved';
      return {threadId, display: thread.display, state: 'resolved'};
    },
  };
  window.addEventListener('message', event => {
    const data = event.data;
    if (event.source !== window || data?.catBridgeState !== 'request') return;
    const reply = payload => window.postMessage({catBridgeState: 'response', id: data.id, ...payload}, '*');
    const run = methods[data.method];
    if (!run) return reply({ok: false, error: 'Unsupported in this fixture.'});
    Promise.resolve().then(() => run(data.args || {})).then(value => reply({ok: true, value}),
      error => reply({ok: false, error: error.message, code: error.code || null}));
  });
  document.documentElement.dataset.catBridgeState = 'ready';
}

// A minimal stand-in for phrase-state.js: answers the bridge protocol from the fixture rows.
function installStateBridge(fixture, {disagree = () => false, delay = 0, writable = true, onRequest = () => {}} = {}) {
  const calls = [];
  const answer = event => {
    const data = event.data;
    if (event.source !== window || data?.catBridgeState !== 'request') return;
    calls.push(data.method);
    onRequest(data.method);
    const reply = value => setTimeout(() => window.postMessage({catBridgeState: 'response', id: data.id, ok: true, value}, '*'), delay);
    if (data.method === 'health') return reply({ok: true});
    if (data.method === 'capabilities') return reply({readOnly: !writable, jobStatus: 'NEW', workflowSteps: 0, unsaved: 0,
      repetitions: {propagate: true, confirm: true, toLocked: false}});
    if (data.method === 'lookups') return reply({segments: data.args.displays.map(display => ({
      display, notes: display === 1 ? ['Client note.'] : [],
      plainSource: disagree(display) ? 'Another source' : fixture.rows[display - 1].source,
      tm: display === 2 ? [{score: 0.8, source: 'Older source', target: 'Fuzzy from state', memory: 'Client TM'},
        {score: 1.01, source: 'Same', target: 'TM from state', memory: 'Client TM'}] : [],
      tb: display === 3 ? [{source: 'premium', termBase: 'Client terms', targets: [{text: 'premium', forbidden: true, preferred: false, note: 'Do not use.'}]}] : [],
    }))});
    window.postMessage({catBridgeState: 'response', id: data.id, ok: false, error: 'Unsupported in this fixture.'}, '*');
  };
  window.addEventListener('message', answer);
  document.documentElement.dataset.catBridgeState = 'ready';
  return {calls, remove() { window.removeEventListener('message', answer); delete document.documentElement.dataset.catBridgeState; }};
}

async function testPhraseDiscovery() {
  const url = 'https://editor.memsource.com/twe/translation/job/Project1:Discovery';
  const fixture = mountPhraseFixture({count: 13, cat: true});
  const adapter = CATPhrase.openDocument(document, url);
  const before = JSON.stringify(fixture.rows);
  fixture.canvas.querySelector('.twe-main-input').focus();
  const blocked = await adapter.discover();
  if (!blocked.reason?.includes('active target edit') || blocked.checked || fixture.blurs.length) {
    throw Error('Discovery must leave an active target edit alone.');
  }
  document.getElementById('context-note-tab').focus();
  const requests = fixture.catRequests;
  const passive = await adapter.discover(false);
  if (passive.read !== 13 || passive.checked || passive.complete || !passive.reason.includes('lookups are off')) {
    throw Error('Discovery with lookups off reads the rows and claims no terminology: ' + JSON.stringify(passive));
  }
  // Without Phrase's state, Discovery reads the rows and says so. It never opens a segment.
  const plain = await adapter.discover();
  if (plain.read !== 13 || plain.checked || plain.complete || plain.records.length || !plain.reason.includes('not available')) {
    throw Error('Discovery must not fall back to selecting rows: ' + JSON.stringify(plain));
  }
  if (fixture.catRequests !== requests || JSON.stringify(fixture.rows) !== before || fixture.pastes.length || fixture.blurs.length
    || fixture.confirmations.length || fixture.statusClicks || fixture.scroller.scrollTop !== 0
    || document.getElementById('in-ctx-preview-tab').getAttribute('aria-selected') !== 'true') {
    throw Error('Discovery must preserve content, selection, status, scroll and preview.');
  }

  mountPhraseFixture({count: 4, cat: true, jobTotal: 7});
  document.getElementById('job-status-button').textContent = 'Completed';
  const filtered = CATPhrase.openDocument(document, url);
  const partial = await filtered.discover();
  if (partial.complete || partial.total !== 7 || partial.read !== 4 || !partial.reason.includes('covers part of the job')
    || document.getElementById('job-status-button').textContent !== 'Completed') {
    throw Error('A filtered job must report incomplete coverage: ' + JSON.stringify(partial));
  }

  // With the state bridge, TM, termbase and notes come from Phrase's own state without selecting rows.
  const bridged = mountPhraseFixture({count: 5, cat: true});
  let disagreeAt = 0;
  const bridge = installStateBridge(bridged, {disagree: display => display === disagreeAt});
  try {
    const selections = bridged.catRequests;
    const viaState = await CATPhrase.openDocument(document, url).discover();
    const [note, memory, term] = viaState.records;
    if (!viaState.complete || viaState.checked !== 5 || bridged.catRequests !== selections
      || memory.matches[0]?.target !== 'TM from state' || memory.matches[0]?.score !== '101' || memory.matches[1]?.score !== '80'
      || memory.matches[0]?.resource !== 'Client TM' || term.matches[0]?.resource !== 'Client terms'
      || term.matches[0]?.type !== 'TB' || term.matches[0]?.score !== 'TB forbidden · Do not use.' || note.note !== 'Client note.'
      || viaState.snapshot.editor?.writable !== true || viaState.snapshot.workflow !== 'MTPE') {
      throw Error('Discovery must use the state bridge without selecting rows: ' + JSON.stringify(viaState));
    }
    disagreeAt = 2;
    const mismatch = await CATPhrase.openDocument(document, url).discover();
    if (mismatch.complete || mismatch.checked !== 4 || mismatch.records[1].checked || mismatch.records[1].matches.length
      || bridged.catRequests !== selections || !mismatch.reason.includes('4 of 5')) {
      throw Error('A segment the bridge cannot match stays unchecked, without falling back to clicks: ' + JSON.stringify(mismatch));
    }
  } finally {
    bridge.remove();
  }
  const slow = mountPhraseFixture({count: 5, cat: true});
  let reader = null;
  const delayed = installStateBridge(slow, {delay: 50, onRequest: method => { if (method === 'lookups') reader.stop(); }});
  try {
    reader = CATPhrase.openDocument(document, url);
    const stopped = await reader.discover();
    if (stopped.complete || stopped.reason !== 'Discovery stopped.') throw Error('Stop must cancel the lookups: ' + JSON.stringify(stopped));
  } finally {
    delayed.remove();
  }
  return 'Phrase Discovery passed: no row selection, no click fallback, scope, cancellation and state-bridge lookups with resource names.';
}

function mountFixtureQA(scroller, editableWarning = false) {
  const qaPanel = document.getElementById('qa-panel');
  const qaRun = document.getElementById('qa-run-button');
  const qaBody = qaPanel.querySelector('.qa-panel-body');
  let runs = 0;
  document.querySelector('#qa-tab button').onclick = () => {
    qaPanel.hidden = false;
    qaPanel.classList.add('active');
  };
  qaRun.onclick = () => {
    runs++;
    qaRun.disabled = false;
    qaBody.innerHTML = '<table id="qa-results-table"><tr><th>Warnings</th></tr></table>';
    setTimeout(() => {
      const target = scroller.querySelector('[data-position="6"] .twe_target .te_text_container')?.textContent;
      const warning = editableWarning && (target === '' ? 'Empty target' : target === 'Test typo.' ? 'Spelling' : '');
      qaBody.innerHTML = `
        <table id="qa-results-table">
          <tr><td class="seq-no-col">#</td><td>Type</td></tr>
          <tr><td class="seq-no">3</td><td class="type-column">Tags</td><td class="info-column">Formatting</td><td aria-label="Ignore"></td></tr>
          <tr><td class="seq-no"></td><td class="type-column qa-ignored">Spelling</td><td class="info-column">example</td></tr>
          ${warning ? `<tr><td class="seq-no">7</td><td class="type-column">${warning}</td></tr>` : ''}
        </table><button>Show more</button>`;
      qaBody.querySelector('.type-column').onclick = () => {
        scroller.scrollTop = 30;
        scroller.querySelector('[data-position="2"]').classList.add('twe_active');
      };
      qaBody.querySelector('button').onclick = event => {
        event.currentTarget.remove();
        qaBody.querySelector('tbody').insertAdjacentHTML('beforeend',
          '<tr><td class="seq-no">4</td><td class="type-column">Punctuation</td></tr>');
      };
      qaRun.disabled = false;
    }, 450);
  };
  return {qaRun,qaBody,get runs(){return runs;}};
}

async function testPhraseAdapter() {
  const check = (condition, label) => { if (!condition) throw Error(label); };
  const reject = async (action, label) => {
    try { await action(); } catch { return; }
    throw Error(label);
  };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const jobURL = 'https://editor.memsource.com/twe/translation/job/Project1:Job99?unread=query';
  const fixture=mountPhraseFixture();
  const {scroller,rows,pastes,blurs,confirmations,populate}=fixture;
  const adapter = CATPhrase.openDocument(document, jobURL);
  const mounted = await adapter.snapshot();
  check(mounted.workflow === 'MTPE' && mounted.workflowLabel === 'MT Post-Editing'
    && mounted.sourceLang === 'en' && mounted.targetLang === 'da-dk', 'Read native Phrase metadata');
  const workflowLabel = document.querySelector('.wf-chip');
  workflowLabel.textContent = 'Translation';
  document.querySelector('#filter-text-target').placeholder = 'Filter target (de-de)';
  const relabelled = await adapter.snapshot();
  check(relabelled.workflow === 'Translation' && relabelled.targetLang === 'de-de',
    'Use the displayed workflow and language instead of the filename');
  workflowLabel.textContent = 'Custom QA step';
  check((await adapter.snapshot()).workflow === 'Unknown', 'Avoid guessing an unknown workflow from the file name');
  workflowLabel.textContent = 'MT Post-Editing';
  document.querySelector('#filter-text-target').placeholder = 'Filter target (da-dk)';
  check(mounted.coverage === 'mounted' && mounted.segments.length < 95, 'Distinguish mounted rows');
  const first = mounted.segments[0];
  const special = mounted.segments[2];
  check(first.target === ' Præcis luft\u00a0her. ', 'Preserve spaces and NBSP');
  check(special.source === 'Save up to 50% today.' && special.tagged, 'Exclude tag badges from copy');
  check(special.sourceTags.length === 2 && special.sourceTags[0].color === '#FF0000'
    && special.sourceTags[1].offset === 11, 'Record the inline formatting range');
  for (const index of [1, 2, 3, 4, 5]) {
    await reject(() => adapter.applyTarget(mounted.segments[index], 'Nyt'), 'Reject protected row ' + index);
  }
  document.getElementById('job-status-button').textContent = 'Completed';
  await reject(() => adapter.applyTarget(first, 'Nyt'), 'Reject a noneditable job state');
  document.getElementById('job-status-button').textContent = 'Accepted';
  const draft = ' Ny tekst\u00a0her. ';
  rows[0].target = 'changed concurrently';
  populate();
  await reject(() => adapter.applyTarget(first, draft), 'Reject stale target');
  check(!pastes.length, 'Protected and stale rows must stop before dispatch');
  rows[0].target = first.target;
  populate();
  const firstWrite = await adapter.applyTarget(first, draft);
  check(firstWrite.target === draft && rows[0].target === draft && blurs.includes(1),
    'Replace and verify exact target automatically: ' + JSON.stringify({
      exact:firstWrite.target === draft, stored:rows[0].target === draft, blurred:blurs.includes(1),
    }));
  check((await adapter.applyTarget(first, draft)).target === draft
    && pastes.filter(n=>n===1).length===1, 'Avoid reapplying a verified replacement');
  const row = async id => (await adapter.snapshot()).segments.find(segment => segment.id === String(id));
  const blank = await row(7);
  check((await adapter.applyTarget(blank, 'Første måltekst')).target === 'Første måltekst', 'Fill a blank target');
  await reject(async () => adapter.applyTarget(await row(8), draft), 'Reject an incomplete selection');
  check(!pastes.includes(8), 'Incomplete selection skips paste entirely');
  await reject(async () => adapter.applyTarget(await row(9), draft), 'Report an edit ignored by Phrase');
  check(rows[8].target === 'Eksempel 9', 'An ignored edit preserves the original text');
  await reject(async () => adapter.applyTarget(await row(10), draft), 'Report a read-back mismatch');
  check(rows[9].target !== draft, 'Do not count a normalized target as verified');
  const pendingEdit = adapter.applyTarget(await row(11), 'This must not be applied.');
  adapter.stop();
  await reject(() => pendingEdit, 'Cancel an edit before dispatching input');
  check(!pastes.includes(11), 'Cancelled edit skips paste entirely');
  scroller.scrollTop = 90;
  await wait(90);
  const all = await adapter.scan();
  check(all.coverage === 'view' && all.segments.length === 95 && all.segments[94].id === '95',
    'Inventory virtualized rows: ' + JSON.stringify({
      coverage: all.coverage, captured: all.segments.length, last: all.segments[all.segments.length - 1]?.id, reason: all.reason,
    }));
  check(scroller.scrollTop === 90, 'Restore editor scroll after scan');
  check((await adapter.reveal('95', 94)).id === '95', 'Reveal row from captured viewport offset');
  document.getElementById('twe_translation_table').setAttribute('aria-rowcount', '100');
  const partial = await adapter.scan();
  check(partial.coverage === 'partial' && partial.segments.length === 95, 'Mark count mismatch as partial');
  const cancelledPromise = adapter.scan();
  adapter.stop();
  check((await cancelledPromise).reason === 'Scan stopped.', 'Cancel the scan');

  document.getElementById('twe_translation_table').setAttribute('aria-rowcount','95');
  scroller.scrollTop = 0;
  rows[10].target = '';
  fixture.select([0,3]);
  const toConfirm = await row(1);
  await reject(() => adapter.confirmSegment({...toConfirm,target:'Out of date'}), 'Reject an outdated target before clicking Confirm');
  for (const id of [2,4,5,6,11]) {
    await reject(async () => adapter.confirmSegment(await row(id)), 'Reject an unavailable confirmation for #' + id);
  }
  document.getElementById('job-status-button').textContent = 'Completed';
  await reject(() => adapter.confirmSegment(toConfirm), 'Reject confirmation in a completed job');
  document.getElementById('job-status-button').textContent = 'Accepted';
  const stoppedConfirmation = adapter.confirmSegment(toConfirm);
  adapter.stop();
  await reject(() => stoppedConfirmation, 'Cancel confirmation before dispatch');
  check(!confirmations.length, 'Unavailable or cancelled rows must not click Confirm');
  const confirmed = await adapter.confirmSegment(toConfirm);
  check(confirmed.confirmed && confirmed.target===draft && JSON.stringify(confirmations)==='[{"id":1,"selected":[1]}]',
    'Select one intended row, confirm it, and verify exact text');
  check((await adapter.confirmSegment(toConfirm)).confirmed && confirmations.length===1,
    'A retry must leave a previously confirmed row confirmed');
  const stopRestore = event => {
    if (event.code==='Enter' && event.metaKey && event.shiftKey) adapter.stop();
  };
  const navigatorPlatform=Object.getOwnPropertyDescriptor(navigator,'platform');
  Object.defineProperty(navigator,'platform',{configurable:true,value:'MacIntel'});
  document.addEventListener('keydown',stopRestore);
  try {
    await reject(() => adapter.restoreTarget(confirmed,first.target,false), 'Stop restoration after unconfirming');
  } finally {
    document.removeEventListener('keydown',stopRestore);
    if (navigatorPlatform) Object.defineProperty(navigator,'platform',navigatorPlatform);
    else delete navigator.platform;
  }
  const afterStop=await row(1);
  check(!afterStop.confirmed && afterStop.target===draft, 'A stopped restore leaves the verified draft text in Phrase');
  const restored=await adapter.restoreTarget(afterStop,first.target,false);
  check(!restored.confirmed && restored.target===first.target, 'Retry restores the original exactly');
  const confirmedTagged = await adapter.confirmSegment(await row(3));
  check(confirmedTagged.confirmed && confirmedTagged.sourceTags.length===2, 'Confirm a reviewed segment while preserving its tags');
  rows[7].rejectSelection = true;
  fixture.select([6,7]);
  await reject(async () => adapter.confirmSegment(await row(8)), 'Reject a native multi-selection that did not collapse');
  check(confirmations.length===2, 'Never click Confirm while multiple editor rows are selected');
  rows[8].hideAfterConfirmation = true;
  await reject(async () => adapter.confirmSegment(await row(9)), 'Report confirmation if the row disappears from a filter');
  check(confirmations[confirmations.length-1]?.id===9 && rows[8].confirmed, 'A hidden row receives one confirmation click');
  document.getElementById('twe_translation_table').setAttribute('aria-rowcount','95');
  populate();
  const qaFixture=mountFixtureQA(scroller);
  check(!adapter.qa().panelOpen, 'Start with QA closed');
  const runningQA = adapter.runQA();
  await wait(100);
  check(adapter.qa().ready === false, 'An empty result table still loading is not a clean QA result');
  const qa = await runningQA;
  check(qa.issues.length === 2 && qa.issues[0].id === '3' && qa.issues[1].id === '3'
    && !qa.issues[0].ignored && qa.issues[1].ignored && qa.more && qaFixture.runs===1,
    'Open QA, run it, and wait for fresh warnings');
  await reject(() => adapter.goToQAIssue({...qa.issues[0], message:'Stale warning'}), 'Reject an outdated warning');
  await adapter.goToQAIssue(qa.issues[0]);
  check(scroller.querySelector('.twe_active .twe_position')?.textContent === '3', 'Open the warning’s segment');
  const allQA = await adapter.loadMoreQA();
  check(allQA.issues.length === 3 && !allQA.more, 'Load additional warnings via Phrase');
  const ignore=qaFixture.qaBody.querySelector('[aria-label="Ignore"]');
  ignore.onclick=()=>ignore.closest('tr').querySelector('.type-column').classList.add('qa-ignored');
  await reject(()=>adapter.ignoreVerifiedIssue({...qa.issues[0],message:'Changed'}),'Reject an altered exception');
  check((await adapter.ignoreVerifiedIssue(qa.issues[0])).issues[0].ignored,'Verify the exact native ignore action');
  qaFixture.qaBody.innerHTML='<p role="status">No QA warnings found.</p>';
  check(adapter.qa().ready && !adapter.qa().issues.length, 'Recognize a native zero-warning result');

  rows[10].nativeTagged=true;
  rows[10].target='Keep the client’s original tone and '+('every supporting word '.repeat(16))+'intact.';
  rows[10].source='Preserve the complete text.';
  populate();
  const tagged=await row(11);
  const updated=await adapter.applyTarget(tagged,tagged.target.replace('original','approved'));
  check(updated.target===tagged.target.replace('original','approved') && updated.targetTags.length===2
    && updated.targetTags[1].offset===updated.target.length,'Edit a long tagged target and read back its complete text and tag positions');
  const restoredTagged=await adapter.restoreTarget(updated,tagged.target,false);
  check(CATCore.same(tagged,restoredTagged),'Restore the entire long target and its inline tags');
  qaFixture.qaRun.onclick = () => { qaFixture.qaBody.textContent = 'No warnings found'; };
  const emptyQA = await adapter.runQA();
  check(emptyQA.ready && emptyQA.issues.length === 0, 'Recognize a finished QA run with no warnings');
  check(!fixture.statusClicks && document.getElementById('job-status-button').textContent === 'Accepted', 'Keep the job status untouched');
  return 'Phrase DOM test passed: exact edits, guarded segment confirmation, tags, virtual scan, and native QA.';
}
