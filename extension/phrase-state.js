/* Phrase editor state, scoped to one job. Chrome executes this function in the
   attached editor frame. Page messages expose only health and read-only lookups. */
(function (root) {
async function phraseStateCommand(method, args, expectedJob) {
  'use strict';
  try {
  const VERSION = '0.9.9';
  class PhraseAdapterError extends Error {
    constructor(code, message, details) {
      super(message); this.name = 'PhraseAdapterError'; this.code = code;
      if (details) this.details = details;
    }
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const raw = (o) => (o && o.__v_raw) || o;
  const safe = (fn, fb) => { try { return fn(); } catch (e) { return fb; } };
  const get = (o, path) => path.split('.').reduce((a, k) => (a == null ? a : a[k]), o);

  // ---------- internals ----------
  function pinia() {
    const p = get(document, 'body.__vue_app__.config.globalProperties.$pinia');
    if (!p) throw new PhraseAdapterError('NO_PINIA', 'Phrase editor state not found.');
    return p;
  }
  function storeState(name) {
    const st = pinia().state.value[name];
    if (!st) throw new PhraseAdapterError('NO_STORE', 'Phrase store missing: ' + name);
    return st;
  }
  function segs() { return storeState('translationTable').segments.map(raw); }
  function seg(display) {
    const s = segs().find((x) => x.model && x.model.displayPosition === display);
    if (!s) throw new PhraseAdapterError('NO_SEGMENT', 'Segment not found: ' + display);
    return s;
  }
  function table() {
    const s = segs().find((x) => x && x._translationTable);
    if (!s) throw new PhraseAdapterError('NO_TABLE', 'Translation table not available.');
    return s._translationTable;
  }
  function twe() {
    if (!window.TWE || !window.TWE.webApi) throw new PhraseAdapterError('NO_TWE', 'Phrase editor API not found.');
    return window.TWE;
  }
  function ids() {
    const projectUid = storeState('services').projectUid;
    const parts = twe().jobParts.getOpenedJobParts();
    const jobUid = parts?.length === 1 ? parts[0].uid : null;
    if (!projectUid || !jobUid) throw new PhraseAdapterError('NO_IDS', 'Project or job id not found.');
    return { projectUid, jobUid };
  }
  const textModel = (s) => s.getTargetTextModel();
  const targetText = (s) => textModel(s).getText(); // tag notation
  const isLocked = (s) => !!(s.locked || (s.model && s.model.locked));

  // ---------- tags ----------
  function graphemes(tm, text) {
    const r = safe(() => tm.splitGraphemes(text), null); // Phrase's own grapheme splitter
    return r && Array.isArray(r.graphemes) ? r.graphemes : Array.from(text);
  }
  // One token per model position: a tag is one position, text one position per grapheme.
  function modelTokens(tm) {
    const out = [];
    for (const n of tm.getTextModelNodes()) {
      const node = raw(n);
      if (node.isTag && node.isTag()) out.push({ tag: true, s: node.getText() });
      else for (const g of graphemes(tm, node.getText())) out.push({ tag: false, s: g });
    }
    return out;
  }
  const tagStrings = (tokens) => tokens.filter((t) => t.tag).map((t) => t.s);
  const TAG_LIKE = /\{[^{}<>\s]{1,12}[>}]|<[^{}<>\s]{1,12}\}/g;
  function sourceTags(s) {
    const fromModel = safe(() => tagStrings(modelTokens(s.getSourceTextModel())), null);
    return fromModel || (String(s.model.sourceText || '').match(TAG_LIKE) || []);
  }
  // Split a text in tag notation into tokens, recognising only tags known for this segment.
  function textTokens(tm, text, knownTags) {
    const tags = [...new Set(knownTags)].sort((a, b) => b.length - a.length);
    const out = []; let i = 0, buf = '';
    const flush = () => { if (buf) { for (const g of graphemes(tm, buf)) out.push({ tag: false, s: g }); buf = ''; } };
    while (i < text.length) {
      const t = tags.find((x) => text.startsWith(x, i));
      if (t) { flush(); out.push({ tag: true, s: t }); i += t.length; } else { buf += text[i]; i++; }
    }
    flush();
    return out;
  }
  function runs(tokens) {
    const out = [[]];
    for (const t of tokens) { if (t.tag) out.push([]); else out[out.length - 1].push(t.s); }
    return out;
  }
  const strayTags = (tokens) => runs(tokens).reduce((n, r) => n + (r.join('').match(TAG_LIKE) || []).length, 0);
  // Edits that turn `cur` into `des` without touching tags. Returned last-first, so that
  // applying them in order keeps the positions of the remaining edits valid.
  function planEdits(cur, des) {
    const a = tagStrings(cur), b = tagStrings(des);
    if (a.length !== b.length || a.some((t, i) => t !== b[i])) {
      throw new PhraseAdapterError('TAGS_CHANGED', 'Tags may not be added, removed or moved.', { current: a, desired: b });
    }
    if (strayTags(des) > strayTags(cur)) {
      throw new PhraseAdapterError('UNKNOWN_TAG', 'The new text contains tag-like text that is not a tag of this segment.');
    }
    const cr = runs(cur), dr = runs(des);
    let pos = 0;
    const starts = cr.map((r) => { const st = pos; pos += r.length + 1; return st; });
    const edits = [];
    for (let i = cr.length - 1; i >= 0; i--) {
      const x = cr[i], y = dr[i];
      if (x.join('') === y.join('')) continue;
      let p = 0; while (p < x.length && p < y.length && x[p] === y[p]) p++;
      let q = 0; while (q < x.length - p && q < y.length - p && x[x.length - 1 - q] === y[y.length - 1 - q]) q++;
      edits.push({ from: starts[i] + p, to: starts[i] + x.length - q, insert: y.slice(p, y.length - q).join('') });
    }
    return edits;
  }
  function applyPlan(s, edits) {
    const tm = textModel(s), ed = s._textEditor;
    for (const e of edits) {
      tm.setSelection(e.from, e.to);
      if (e.insert) ed.handleInputText(e.insert, true); // true = no automatic quote conversion
      else if (e.to > e.from) ed.removeSelectedText();
    }
  }
  async function restoreText(s, text) {
    const tm = textModel(s), ed = s._textEditor;
    try {
      if (text === '') {
        const n = tm.getTextLength();
        if (n > 0) { tm.setSelection(0, n); ed.removeSelectedText(); }
      } else {
        const cur = modelTokens(tm);
        applyPlan(s, planEdits(cur, textTokens(tm, text, tagStrings(cur).concat(sourceTags(s)))));
      }
      await sleep(150);
      return tm.getText() === text;
    } catch (e) { return false; }
  }

  // ---------- read ----------
  function pendingEdits() {
    const list = safe(() => {
      const entries=table().getUnsavedSegments();
      return entries && typeof entries!=='string' && typeof entries[Symbol.iterator]==='function' ? Array.from(entries) : null;
    }, null);
    if (!list) return {unsavedSegments:null, pendingIds:null};
    const known = segs();
    const pending = new Set();
    for (const entry of list) {
      const item = raw(entry);
      const model = item?.model || item;
      const match = known.find(s => s === item || s.model === model ||
        (model?.id != null && s.model.id === model.id) || s.model.id === item);
      if (!match) return {unsavedSegments:list.length, pendingIds:null};
      pending.add(String(match.model.displayPosition));
    }
    return {unsavedSegments:list.length, pendingIds:[...pending]};
  }

  function projectClient(cfg) {
    const service = storeState('services');
    const project = safe(() => storeState('project').project, null) || service.project || cfg.project;
    const client = project?.client || cfg.client;
    const uid = client?.uid || project?.clientUid || cfg.clientUid;
    const name = client?.name || project?.clientName || cfg.clientName;
    return typeof uid === 'string' && typeof name === 'string' && name.trim()
      ? {id:uid.slice(0,200),name:name.trim().slice(0,160)} : null;
  }

  function getJob() {
    const tt = storeState('translationTable');
    const cfg = raw(storeState('services').tweConfig) || {};
    const all = segs();
    return {
      adapterVersion: VERSION,
      phraseBuild: cfg.buildVersion || null,
      totalSegments: Number.isInteger(tt.totalSegments) ? tt.totalSegments : null,
      confirmedSegments: all.filter((s) => safe(() => s.is_confirmed(), false)).length,
      readOnly: safe(() => {
        const value = storeState('readOnlyMode').isReadOnlyMode;
        return typeof value === 'boolean' ? value : null;
      }, null),
      steps: Number.isInteger(cfg.projectWorkflowStepsCount) ? cfg.projectWorkflowStepsCount : null,
      workflow: safe(() => twe().jobParts.getOpenedJobParts()[0].workflowStep.name, '') || cfg.workflowStepName || '',
      jobStatus: safe(() => storeState('jobStatus').jobStatusState, null),
      ...pendingEdits(), client:projectClient(cfg),
      activeId:safe(()=>String(table().getActiveSegment().model.displayPosition),null),
      settings: {
        autoPropagateRepetitions: get(cfg, '_repetitionSettings.autoPropagateRepetitions'),
        confirmRepetitions: get(cfg, '_repetitionSettings.confirmRepetitions'),
        linguistMayCompleteJobWithQaWarnings: cfg._linguistMayCompleteJobWithQaWarnings,
        strictWorkflowFinish: cfg._strictWorkflowFinish,
        editingOfSourceAllowed: cfg.isEditingOfSourceOfSegmentsByLinguistEnabled,
        editingOfLockedSegmentsAllowed: cfg.isEditingOfLockedSegmentsByLinguistEnabled,
        linguistsMayEditTagContent: cfg.linguistsMayEditTagContent,
        tmEnabled: cfg.isTMEnabled, tbEnabled: cfg.isTBEnabled,
        catScoreThreshold: get(cfg, 'settings.cat.scoreThreshold'),
        preTranslateAfterJump: get(cfg, 'settings.cat.preTranslateAfterJump.isChecked'),
        afterConfirmJump: get(cfg, 'settings.cat.afterConfirmJump'),
      },
    };
  }

  function notesOf(m) {
    return (m.contextGroup || [])
      .filter((c) => /note/i.test(String(c.contextType || '')))
      .map((c) => String(c.value || '').replace(/\s*\(annotates: [^)]*\)\s*$/, ''));
  }
  function getSegments() {
    const open = unresolvedBySegment();
    return segs().map((s) => {
      const m = s.model || {};
      return {
        id: m.id, display: m.displayPosition, position: m.position, rowReadOnly:s.readOnly===true || m.readOnly===true,
        group: m.repetitionGroupId ?? m.repetitionGroup?.id ?? null,
        exception: m.repetitionException === true || m.isRepetitionException === true,
        context: safe(() => s.getContextKey(), '') || '',
        source: m.sourceText, target: safe(() => targetText(s), m.targetText),
        hasTags: !!safe(() => textModel(s).containsTags(), false),
        confirmed: safe(() => s.is_confirmed(), null),
        locked: isLocked(s) ? true : s.locked === false || m.locked === false ? false : null, repetition: !!m.repetition, firstRepetition: !!m.firstRepetition,
        score: m.score, origin: m.latestOrigin || m.pretranslateOrigin || null,
        notes: notesOf(m), unresolvedComments: open.get(m.id) || 0,
      };
    });
  }

  // TM + TB for one segment through the editor's own API. No navigation, no writes.
  async function getResources(display, opts = {}) {
    const { projectUid, jobUid } = ids();
    const all = segs();
    const i = all.findIndex((s) => s.model.displayPosition === display);
    if (i < 0) throw new PhraseAdapterError('NO_SEGMENT', 'Segment not found: ' + display);
    const s = all[i];
    const threshold = opts.scoreThreshold != null ? opts.scoreThreshold : (getJob().settings.catScoreThreshold || 0.6);
    const body = {
      segment: s.model.sourceText,
      workflowLevel: s.workflow_step || 1,
      scoreThreshold: threshold,
      previousSegment: all[i - 1] ? all[i - 1].model.sourceText : null,
      nextSegment: all[i + 1] ? all[i + 1].model.sourceText : null,
      contextKey: safe(() => s.getContextKey(), null),
      tagMetadata: [],
    };
    const api = twe().webApi;
    const resultOf = async request => {
      const action=await request();
      return action?.lastCallPromise ? await action.lastCallPromise : action;
    };
    const [memory,terms]=await Promise.allSettled([
      resultOf(()=>api.getTranslationMemoryResults(projectUid,jobUid,body)),
      resultOf(()=>api.searchInTextByJob(projectUid,jobUid,{text:s.model.sourceText})),
    ]);
    const tmRes=memory.value, tbRes=terms.value;
    const complete=Array.isArray(tmRes?.searchResults) && Array.isArray(tbRes?.searchResults);
    const tm = ((tmRes && tmRes.searchResults) || []).map((r) => ({
      score: r.score, grossScore: r.grossScore, subSegment: !!r.subSegment,
      source: get(r, 'source.text'), target: get(r, 'translations.0.text'),
      memory: get(r, 'transMemory.name') || null,
      createdAt: get(r, 'source.createdAt') || null, modifiedAt: get(r, 'source.modifiedAt') || null,
    }));
    const tb = ((tbRes && tbRes.searchResults) || []).map((r) => ({
      source: get(r, 'sourceTerm.text'), termBase: get(r, 'termBase.name') || null,
      targets: (r.translationTerms || []).map((t) => ({ text: t.text, lang: t.lang, preferred: !!t.preferred, forbidden: !!t.forbidden, required: t.mandatory === true || t.required === true, status: t.status || null, caseSensitive: t.caseSensitive === true, note: t.note || null })),
    }));
    return { display, tm, tb, complete };
  }

  function threadsFlat() {
    const conv = storeState('comment').conversations;
    const list = conv instanceof Map ? [...conv.values()] : Object.values(conv || {});
    const out = []; list.forEach((c) => (c.threads || []).forEach((t) => out.push(t)));
    return out;
  }
  function unresolvedBySegment() {
    const m = new Map();
    safe(() => threadsFlat(), []).forEach((t) => {
      const sid = get(t, 'references.segmentId'); const st = String(get(t, 'status.state') || get(t, 'status.name') || '').toLowerCase();
      if (sid && !t.deleted && st !== 'resolved') m.set(sid, (m.get(sid) || 0) + 1);
    });
    return m;
  }
  // Server view of the comments (the store above can lag behind writes made through the API).
  function conversationOut(c, byId) {
    if (!c) return null;
    return {
      threadId: c.id, type: c.type,
      display: byId ? byId.get(get(c, 'references.segmentId')) || null : null,
      state: String(get(c, 'status.name') || get(c, 'status.state') || '').toLowerCase(),
      deleted: !!c.deleted,
      comments: (c.comments || []).filter(x=>!x.deleted).map(x=>({id:x.id??null,text:String(x.text??''),created:x.dateCreated??null})),
    };
  }
  async function fetchComments() {
    const byId = new Map(segs().map((s) => [s.model.id, s.model.displayPosition]));
    const action = await twe().webApi.getConversationsForJobParts([ids().jobUid]);
    const response = action?.lastCallPromise ? await action.lastCallPromise : action;
    const list = Array.isArray(response) ? response : response?.conversations;
    if (!Array.isArray(list)) throw Error('Phrase did not return a verifiable discussion list.');
    return list.map((c) => conversationOut(c, byId)).filter((c) => c && !c.deleted);
  }

  async function setCommentResolved(threadId, resolved) {
    const want = resolved ? 'resolved' : 'unresolved';
    const action = await twe().webApi.updateConversations({ items: [{ correlation: null, jobPart: { uid: ids().jobUid }, conversation: { id: threadId }, status: want }] });
    const res = action?.lastCallPromise ? await action.lastCallPromise : action;
    const list = Array.isArray(res) ? res : res?.conversations;
    const change = Array.isArray(list) ? conversationOut(list.find(c=>c.id===threadId)) : null;
    if (!change || change.state !== want) throw new PhraseAdapterError('COMMENT_STATE_FAILED', 'Phrase did not accept the comment state.', { state: change?.state });
    // The update answers 202 and is applied a moment later; confirm it from the server.
    return waitForThread(threadId, (t) => t.state === want, 'COMMENT_STATE_UNCONFIRMED');
  }
  async function waitForThread(threadId, ok, code, timeoutMs = 15000) {
    const t0 = Date.now(); let last = null;
    while (Date.now() - t0 < timeoutMs) {
      last = (await fetchComments()).find((t) => t.threadId === threadId) || null;
      if (last && ok(last)) return last;
      await sleep(1000);
    }
    throw new PhraseAdapterError(code, 'The change was accepted by Phrase but is not visible yet.', { last });
  }

  // ---------- navigation (target only) ----------
  async function goTo(display, opts = {}) {
    const tt = table();
    tt.goToDisplayPosition(display); // isCursorInSource defaults to false
    const t0 = Date.now();
    // Generous timeout: in a hidden tab Chrome throttles timers to about 1 s each.
    while (Date.now() - t0 < (opts.timeoutMs || 20000)) {
      await sleep(100);
      const a = safe(() => tt.getActiveSegment(), null);
      if (a && a.model.displayPosition === display) break;
    }
    const a = safe(() => tt.getActiveSegment(), null);
    if (!a || a.model.displayPosition !== display) throw new PhraseAdapterError('NAV_FAILED', 'Could not open segment ' + display);
    const inSource = safe(() => tt.isSourceActive(), false) || safe(() => seg(display)._textEditor.getTextArea().isSource(), false);
    if (inSource) throw new PhraseAdapterError('IN_SOURCE', 'Cursor is in the source; refusing to continue.');
    return true;
  }

  function snapshot() {
    return segs().map(s=>({display:s.model.displayPosition,level:s.level,
      confirmed:safe(()=>s.is_confirmed(),null),locked:isLocked(s),target:safe(()=>targetText(s),s.model.targetText)}));
  }
  function diffSnapshots(a, b) {
    const A = new Map(a.map((x) => [x.display, x]));
    return b.filter((x) => { const y = A.get(x.display); return !y || y.level !== x.level || y.confirmed !== x.confirmed || y.target !== x.target || y.locked !== x.locked; })
      .map((x) => { const y = A.get(x.display) || {}; return { display: x.display, levelChanged: y.level !== x.level, textChanged: y.target !== x.target, lockChanged: y.locked !== x.locked }; });
  }

  // ---------- write ----------
  // Replace the target of one segment with `desired` (tag notation). Only the text between
  // tags that differs is retyped. `expected` is the target the user or AI reviewed; if
  // Phrase holds something else, nothing is written.
  async function applyEdit({ display, expected, desired, save = true }) {
    if (typeof desired !== 'string') throw new PhraseAdapterError('BAD_INPUT', 'desired must be a string in tag notation.');
    const s = seg(display);
    if (isLocked(s)) throw new PhraseAdapterError('LOCKED', 'Segment is locked.');
    const before = snapshot();
    checked();
    const wasEmpty = safe(() => targetText(s), '') === '';
    await goTo(display);
    if (isLocked(s) || getJob().readOnly !== false || s.is_confirmed() !== old.confirmed) throw Error('Phrase access changed. Refresh Discovery.');
    const tm = textModel(s);
    const current = tm.getText();
    const prefilled = wasEmpty && current !== ''; // Phrase pre-translated on jump
    if (expected != null && current !== expected && !(prefilled && expected === '')) {
      if (prefilled) await restoreText(s, '');
      throw new PhraseAdapterError('CONFLICT', 'Target changed in Phrase since it was reviewed.', { current });
    }
    if (current === desired) return { display, changed: false, saved: false, prefilled, affected: [], unexpected: [] };
    const curTok = modelTokens(tm);
    let edits;
    try {
      edits = planEdits(curTok, textTokens(tm, desired, tagStrings(curTok).concat(sourceTags(s))));
    } catch (e) {
      if (prefilled) await restoreText(s, '');
      throw e;
    }
    let completed=false;
    try { applyPlan(s,edits); await sleep(150); completed=tm.getText()===desired; }
    catch { /* Restore the exact target if applying multiple text runs stopped midway. */ }
    if (!completed) {
      const back = prefilled ? '' : current;
      const restored = await restoreText(s, back);
      throw new PhraseAdapterError(restored ? 'VERIFY_FAILED' : 'VERIFY_FAILED_NOT_RESTORED',
        restored ? 'Phrase did not end up with the approved text; the original text was put back.'
                 : 'Phrase did not end up with the approved text and the original could not be put back. Do not leave the segment; reload the editor.',
        { desired, got: tm.getText() });
    }
    if (save) { await table().saveCurrentSegment(); await sleep(1200); }
    const saved = save && getJob().unsavedSegments === 0 && targetText(s) === desired;
    const affected = diffSnapshots(before, snapshot());
    const unexpected = affected.filter(change=>change.display!==display);
    return { display, changed: true, edits, saved, prefilled, affected, unexpected };
  }

  // Toggle confirmation through the row icon, as a user would. Returns which segments
  // changed (repetitions may follow when confirmRepetitions is on).
  async function setConfirmed(display, confirmed) {
    const s = seg(display);
    if (isLocked(s)) throw new PhraseAdapterError('LOCKED', 'Segment is locked.');
    if (safe(() => s.is_confirmed(), false) === confirmed) return { display, changed: [] };
    const before = snapshot();
    checked();
    await goTo(display);
    checked();
    verifyRepetitions();
    const selector='#segment-position-'+s.model.position;
    const exclusive=()=>{
      const rows=document.querySelectorAll('#twe_translation_table .twe_segment.twe_selected');
      return rows.length===1 && rows[0]===document.querySelector(selector);
    };
    if (!exclusive()) {
      document.querySelector(selector+' .twe_position')?.click();
      const until=Date.now()+1500;
      while (!exclusive() && Date.now()<until) await sleep(50);
    }
    if (!exclusive()) throw Error('Phrase did not select only the requested segment.');
    checked();
    verifyRepetitions();
    const row=document.querySelector(selector+' .twe_confirm_icon button');
    if (!row || row.disabled || row.getAttribute('aria-disabled')==='true')
      throw new PhraseAdapterError('NO_ROW','Phrase has no active confirmation control for this segment.');
    if (confirmed) row.click();
    else {
      const mac=/mac/i.test(navigator.userAgentData?.platform || navigator.platform || '');
      document.querySelector(selector+' .twe_position').dispatchEvent(new KeyboardEvent('keydown',{
        key:'Enter',code:'Enter',keyCode:13,which:13,ctrlKey:!mac,metaKey:mac,shiftKey:true,bubbles:true,cancelable:true,composed:true,
      }));
    }
    const t0 = Date.now();
    while (Date.now() - t0 < 20000 && safe(() => s.is_confirmed(), null) !== confirmed) await sleep(100);
    await sleep(800);
    const after = snapshot();
    if (safe(() => s.is_confirmed(), null) !== confirmed) throw new PhraseAdapterError('CONFIRM_FAILED', 'Phrase did not change the confirmation.');
    return { display, changed: diffSnapshots(before, after) };
  }

  function health() {
    const c = {};
    c.editorPage = location.hostname === 'editor.memsource.com' && location.pathname.startsWith('/twe/');
    c.visible = document.visibilityState === 'visible'; // hidden tab = throttled timers, slow writes
    c.state = safe(() => !!pinia(), false);
    c.segments = safe(() => segs().length, 0);
    c.navigation = safe(() => typeof table().goToDisplayPosition === 'function', false);
    c.textModel = safe(() => typeof textModel(segs()[0]).getTextModelNodes === 'function', false);
    c.api = safe(() => typeof twe().webApi.getTranslationMemoryResults === 'function', false);
    c.ok = c.editorPage && c.state && c.segments > 0 && c.navigation && c.textModel && c.api;
    return c;
  }

const TAGS = /\{[^{}<>\s]{1,12}[>}]|<[^{}<>\s]{1,12}\}/g;
const plain = (text) => String(text || '').replace(TAGS, '');

// TM, termbase and notes for the requested segment numbers, three lookups at a time.
async function lookups(args) {
  const wanted = Array.isArray(args && args.displays)
    ? args.displays.filter((value) => Number.isInteger(value) && value > 0).slice(0, 50) : [];
  const segments = new Map(getSegments().map((segment) => [segment.display, segment]));
  const threshold = getJob().settings.catScoreThreshold || 0.6;
  const out = new Array(wanted.length);
  let next = 0;
  async function worker() {
    while (next < wanted.length) {
      const k = next++;
      const display = wanted[k];
      const segment = segments.get(display);
      if (!segment) { out[k] = { display, error: 'NO_SEGMENT' }; continue; }
      try {
        const found = await getResources(display, { scoreThreshold: threshold });
        out[k] = {
          display, complete:found.complete, plainSource: plain(segment.source), notes: segment.notes, locked: segment.locked,
          tm: found.tm.map((match) => ({ score: match.score, source: plain(match.source), target: plain(match.target), memory: match.memory })),
          tb: found.tb,
        };
      } catch (error) {
        out[k] = { display, error: (error && error.code) || 'LOOKUP_FAILED' };
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  return { segments: out };
}

  if (method === 'health') return health();
  const identity = ids();
  if (identity.jobUid !== expectedJob) throw Error('The active Phrase job changed. Reattach the intended job.');
  if (method === 'lookups') return lookups(args);
  if (method === 'snapshot') return {job: getJob(), rows: getSegments()};
  if (method === 'openComments') return (await fetchComments()).filter(t=>t.state!=='resolved');
  const job = getJob();
  const display = Number(args?.before?.id || args?.id);
  if (!Number.isSafeInteger(display) || display < 1) throw Error('Choose a specific segment.');
  if (method === 'comments') return (await fetchComments()).filter(t => t.display === display && t.state !== 'resolved');
  if (job.readOnly !== false) throw Error('Phrase has not granted write access to this job.');
  if (method === 'saveDraft') {
    const active = raw(table().getActiveSegment());
    const before = args.before;
    if (!before || !job.pendingIds?.includes(String(display)) || active?.model?.displayPosition !== display ||
        String(active.model.id) !== before.nativeId || active.model.sourceText !== before.source ||
        active.is_confirmed() !== before.confirmed || isLocked(active) || targetText(active) !== before.target)
      throw Error('The active draft changed. Refresh review to read it again.');
    await table().saveCurrentSegment();
    const after = getSegments().find(row => row.display === display);
    if (pendingEdits().pendingIds?.includes(String(display)) !== false ||
        after?.target !== before.target || after.confirmed !== before.confirmed)
      throw Error('Phrase has not verified the saved draft. Your review can resume when it is saved.');
    return after;
  }
  if (job.unsavedSegments !== 0) throw Error(job.unsavedSegments == null ? 'Phrase could not verify the save state. Refresh review.' :
    'Phrase has an unsaved draft. Save the draft to continue editing.');
  const native = seg(display);
  const old = args.before;
  const checked = () => {
    const row = getSegments().find(r => r.display === display);
    if (!old || !row || String(row.id) !== old.nativeId || row.source !== old.source ||
        row.target !== old.target || row.confirmed !== old.confirmed || row.locked !== false || row.rowReadOnly ||
        getJob().readOnly !== false) throw Error('The segment changed in Phrase. Refresh Discovery.');
    return row;
  };
  function verifyRepetitions() {
    const row=checked();
    if (args.confirmed!==true || getJob().settings.autoPropagateRepetitions===false || row.exception ||
        !(row.repetition || row.firstRepetition || row.group!=null)) return;
    if (getJob().totalSegments!==getSegments().length) throw Error('Load all repetitions before confirming.');
    for (const other of getSegments()) {
      if (other.display===display || other.exception) continue;
      const peer=row.group!=null && other.group!=null ? row.group===other.group :
        (other.repetition || other.firstRepetition) && other.source===row.source;
      if (!peer) continue;
      const approved=(args.peers || []).find(p=>p.nativeId===String(other.id));
      if (!approved || other.target!==approved.target || other.source!==approved.source ||
          other.confirmed!==approved.confirmed || other.locked!==false || other.rowReadOnly || other.source!==row.source || row.context!==other.context ||
          JSON.stringify(row.notes)!==JSON.stringify(other.notes) || other.confirmed && other.target!==row.target)
        throw Error('A repetition is outside the chosen scope or changed in Phrase. Refresh Discovery.');
    }
  }
  if (method === 'resolveComment') {
    checked();
    const thread = (await fetchComments()).find(t => t.display === display && t.threadId === args.threadId && t.state !== 'resolved');
    const expected=args.expectedThread;
    // Chrome can reorder object keys when passing data between the panel and editor.
    const messagesOf = t => Array.isArray(t?.comments) ? JSON.stringify(t.comments.map(c=>[c.id,c.text,c.created])) : null;
    if (!thread || !expected || thread.state!==expected.state ||
        !['unresolved','open'].includes(thread.state) || expected.threadId!==thread.threadId ||
        messagesOf(thread)!==messagesOf(expected))
      throw Error('The Phrase discussion changed. Review the latest comment before resolving it.');
    checked();
    const resolved=await setCommentResolved(thread.threadId, true);
    if (messagesOf(resolved)!==messagesOf(thread) || resolved.display!==display)
      throw Error('The discussion changed while Phrase was resolving it. Check the thread in Phrase.');
    return resolved;
  }
  if (method !== 'update' && method !== 'confirm') throw Error('Unsupported Phrase action.');
  checked();
  if (method === 'update') {
    if (old.confirmed !== false || typeof args.text !== 'string' || args.text.length > 20000)
      throw Error('Choose an unconfirmed target.');
    const result = await applyEdit({display, expected: old.target, desired: args.text});
    if (result.unexpected.length || targetText(native) !== args.text || getJob().unsavedSegments !== 0)
      throw Error('Phrase could not verify the saved edit and its effects. Refresh Discovery.');
  } else {
    if (typeof args.confirmed !== 'boolean') throw Error('Choose a confirmation state.');
    verifyRepetitions();
    const confirmation=await setConfirmed(display, args.confirmed);
    const permitted=new Set([display,...(args.peers || []).map(p=>Number(p.id))]);
    if (confirmation.changed.some(change=>!permitted.has(change.display))) throw Error('An unexpected segment changed. Refresh Discovery before continuing.');
  }
  return getSegments().find(row => row.display === display);
  } catch (error) { return {adapterError:String(error?.message || error)}; }
}

if (typeof document === 'undefined') {
  root.phraseStateCommand = phraseStateCommand;
  return;
}
if (document.documentElement.dataset.catBridgeState === 'ready') return;
const jobKey = location.pathname.match(/\/([^/:]+)$/)?.[1] || location.pathname.split(':').pop().replace(/\/$/,'');
window.addEventListener('message', event => {
  const d = event.data;
  if (event.source !== window || event.origin !== location.origin || d?.catBridgeState !== 'request' ||
      typeof d.id !== 'string' || !['health','lookups'].includes(d.method)) return;
  const reply = data => window.postMessage({catBridgeState:'response', id:d.id, ...data}, location.origin);
  phraseStateCommand(d.method, d.args, jobKey).then(value => reply(value?.adapterError ? {ok:false,error:value.adapterError} : {ok:true,value}),
    err => reply({ok:false,error:String(err.message || err)}));
});
document.documentElement.dataset.catBridgeState = 'ready';
})(globalThis);
