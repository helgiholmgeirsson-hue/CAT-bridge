/* No browser or network authority here. Shared, testable validation. */
(function(root){
  const fields=['row','id','source','target','locked','unlocked','confirmed','unconfirmed','workflow','job','sourceLang','targetLang','sourceFilter','targetFilter','clearFilter','runQA','qaIssue','qaId','qaIgnore','qaMore','qaDone','confirm','editor','cat','next','first','filterUnconfirmed'];
  function same(a,b){return Boolean(a&&b&&a.id===b.id&&a.source===b.source&&a.target===b.target&&a.locked===b.locked&&a.confirmed===b.confirmed&&a.tagged===b.tagged&&a.position===b.position&&a.readOnly===b.readOnly&&JSON.stringify(a.sourceTags)===JSON.stringify(b.sourceTags)&&JSON.stringify(a.targetTags)===JSON.stringify(b.targetTags));}
  function hasTags(t){return /<\/?[a-z][^>]*>|\{\d+[^}]*\}|\{[^}]+\}|\[\[.+?\]\]|%\d*\$?[sdif]|%[A-Z_]+%|\$\{[^}]+\}/i.test(t||'');}
  function validateReplacement(text) {
    if (typeof text !== 'string' || !text.trim() || text.length > 20000) throw Error('Invalid replacement.');
    if (hasTags(text) || /<\d+\}/.test(text)) throw Error('Replacement contains an inline tag or placeholder.');
  }
  function changeRange(original, target) {
    const oldChars = Array.from(original), newChars = Array.from(target);
    let left = 0, right = 0;
    while (left < oldChars.length && left < newChars.length && oldChars[left] === newChars[left]) left++;
    while (right < oldChars.length - left && right < newChars.length - left
      && oldChars[oldChars.length - 1 - right] === newChars[newChars.length - 1 - right]) right++;
    const start = oldChars.slice(0, left).join('').length;
    return {start, end: original.length - oldChars.slice(oldChars.length - right).join('').length,
      insert: newChars.slice(left, newChars.length - right).join('')};
  }
  function protectedText(row) {
    if (!row.tagged) return hasTags(row.source) || hasTags(row.target);
    const source = row.sourceTags, target = row.targetTags;
    if (!Array.isArray(source) || !Array.isArray(target) || !source.length || source.length !== target.length
      || hasTags(row.source) || hasTags(row.target)) return true;
    const identity = tag => JSON.stringify([tag.id, tag.kind, tag.token]);
    return source.some((tag, i) => !tag.id || tag.kind === 'unknown' || identity(tag) !== identity(target[i]));
  }
  function expectedTarget(row, target) {
    if (protectedText(row)) throw Error('Review the inline tags or placeholders in Phrase.');
    const change = changeRange(row.target, target);
    if (!row.targetTags?.length || row.target === target) return {...row, target};
    const delta = target.length - row.target.length;
    const targetTags = row.targetTags.map(tag => {
      if (tag.offset > change.start && tag.offset < change.end ||
        change.start === change.end && tag.offset === change.start) throw Error('This change crosses an inline tag. Review it in Phrase.');
      return {...tag, offset: tag.offset >= change.end ? tag.offset + delta : tag.offset};
    });
    return {...row, target, targetTags};
  }
  function checkUpdate(before, now, text) {
    if (!same(before, now)) throw Error('Segment changed or no longer available. Refresh before editing.');
    if (now.locked !== false || now.confirmed !== false) throw Error('Choose an unlocked, unconfirmed segment.');
    validateReplacement(text);
    expectedTarget(now, text);
    if (!now.source.trim()) throw Error('Empty source.');
    return true;
  }
  // One answer to "what may CAT Bridge do in this editor?", shared by every part of the panel.
  // `state` comes from Phrase's own editor state (phrase-state.js); `page` from the visible editor.
  const statusNames = {NEW: 'New', EMAILED: 'Emailed', ACCEPTED: 'Accepted', DECLINED: 'Declined', REJECTED: 'Rejected',
    DELIVERED: 'Delivered', COMPLETED: 'Completed', COMPLETED_BY_LINGUIST: 'Completed by linguist', CANCELLED: 'Cancelled'};
  function statusLabel(value) {
    const text = String(value ?? '').trim();
    return statusNames[text.toUpperCase()] || text;
  }
  const openStatuses = new Set(['New', 'Emailed', 'Accepted']);
  function editorCapabilities(state, page = {}) {
    const status = statusLabel(page.jobStatus) || statusLabel(state?.jobStatus);
    const known = value => typeof value === 'boolean' ? value : null;
    const common = {
      readable: true, status,
      workflowSteps: Number.isInteger(state?.workflowSteps) ? state.workflowSteps : null,
      repetitions: {propagate: known(state?.repetitions?.propagate), confirm: known(state?.repetitions?.confirm),
        toLocked: known(state?.repetitions?.toLocked)},
      unsaved: Number.isInteger(state?.unsaved) ? state.unsaved : null,
    };
    if (state && typeof state === 'object') {
      if (typeof state.readOnly === 'boolean') {
        return {...common, source: 'phrase', writable: !state.readOnly,
          reason: state.readOnly ? 'Phrase opened this job read-only.' : ''};
      }
      return {...common, source: 'phrase', writable: false, reason: 'Phrase did not report whether this job can be edited.'};
    }
    // Without Phrase's state, only an open job with a visible status is treated as editable.
    const writable = openStatuses.has(status) && status !== 'Emailed';
    return {...common, source: 'page', writable,
      reason: writable ? '' : status ? 'Phrase shows this job as ' + status + '.' : 'CAT Bridge could not read the job status.'};
  }
  // A workflow label in the editor wins. A project without workflow steps is a translation job;
  // the file-name step (-T, -MTP, -R1) is the fallback. Unknown work is handled as
  // "translate empty targets, review filled ones" by the caller.
  function resolveWorkflow({label = '', step = '', steps = null} = {}) {
    if (label) {
      // A step the editor names but CAT Bridge does not recognise stays unknown; the file name
      // of a custom step is not evidence of a standard workflow.
      const named = workflow(label);
      return {workflow: named, basis: named === 'Unknown' ? 'unknown' : 'label'};
    }
    if (steps === 0) return {workflow: 'Translation', basis: 'no-steps'};
    const code = String(step || '').toUpperCase();
    if (/^(?:T|TR|TRA|TRANSLATION)$/.test(code)) return {workflow: 'Translation', basis: 'file'};
    if (/^(?:MTP|MTPE|PE|MTPOST)$/.test(code)) return {workflow: 'MTPE', basis: 'file'};
    if (/^(?:R\d*|REV\d*|REVISION)$/.test(code)) return {workflow: 'Revision', basis: 'file'};
    return {workflow: 'Unknown', basis: 'unknown'};
  }
  function phraseEditable(row, editor) {
    return editor?.writable === true && row?.readOnly === false && row.locked === false && row.confirmed === false;
  }
  // A row CAT Bridge can review and preview, whether or not Phrase lets it write.
  function phraseReviewable(row) {
    return Boolean(row && row.locked === false && row.confirmed === false && !protectedText(row) && row.source.trim());
  }
  function phraseDraftable(row, editor) {
    return phraseEditable(row, editor) && !protectedText(row) && Boolean(row.source.trim());
  }
  function phraseConfirmable(row, editor) {
    return phraseEditable(row, editor) && Boolean(row.target.trim() || row.targetTags?.length);
  }
  // Rows with the same source text and the same inline tags are repetitions in Phrase.
  function repetitionKey(row) {
    return JSON.stringify([row.source, (row.sourceTags || []).map(tag => [tag.id, tag.kind, tag.token])]);
  }
  function checkConfirm(now){if(!now||now.locked!==false||now.confirmed!==false||!now.target.trim()||now.tagged||hasTags(now.source)||hasTags(now.target))throw Error('Segment is locked, confirmed, empty, tagged, or status is unknown.');}
  function workflow(t){if(/\b(mtpe|mt post[- ]?edit(?:ing)?|machine translation post[- ]?editing|post[- ]?editing)\b/i.test(t))return 'MTPE';if(/\b(revision|review|proofreading)\b/i.test(t))return 'Revision';if(/\btranslation\b/i.test(t))return 'Translation';return 'Unknown';}
  function allowedURL(s){try{const u=new URL(s);return (u.protocol==='https:'&&/(^|\.)(phrase\.com|memsource\.com)$/i.test(u.hostname))||(u.origin==='http://127.0.0.1:8765'&&u.pathname==='/demo');}catch{return false;}}
  const api={fields,same,hasTags,changeRange,expectedTarget,protectedText,validateReplacement,checkUpdate,phraseDraftable,phraseConfirmable,phraseReviewable,editorCapabilities,statusLabel,resolveWorkflow,repetitionKey,checkConfirm,workflow,allowedURL}; if(typeof module!=='undefined')module.exports=api;else root.CATCore=api;
})(globalThis);
