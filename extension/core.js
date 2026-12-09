/* No browser or network authority here. Shared, testable validation. */
(function(root){
  const fields=['row','id','source','target','locked','unlocked','confirmed','unconfirmed','workflow','job','sourceLang','targetLang','sourceFilter','targetFilter','clearFilter','runQA','qaIssue','qaId','qaIgnore','qaMore','qaDone','confirm','editor','cat','next','first','filterUnconfirmed'];
  function same(a,b){return Boolean(a&&b&&a.id===b.id&&a.nativeId===b.nativeId&&a.source===b.source&&a.target===b.target&&a.locked===b.locked&&a.confirmed===b.confirmed&&a.tagged===b.tagged&&a.position===b.position&&a.readOnly===b.readOnly&&JSON.stringify(a.sourceTags)===JSON.stringify(b.sourceTags)&&JSON.stringify(a.targetTags)===JSON.stringify(b.targetTags));}
  function hasTags(t){return /<\/?[a-z][^>]*>|\{\d+[^}]*\}|\{[^}]+\}|\[\[.+?\]\]|%\d*\$?[sdif]|%[A-Z_]+%|\$\{[^}]+\}/i.test(t||'');}
  const modelTag = /\{\d+(?:>|\})|<\d+\}/g;
  const tagSequence = text => String(text).match(modelTag) || [];
  const sameTags = (a,b) => JSON.stringify(tagSequence(a)) === JSON.stringify(tagSequence(b));
  function validateReplacement(text, row) {
    if (typeof text !== 'string' || !text.trim() || text.length > 20000) throw Error('Invalid replacement.');
    // Keep literal examples in technical copy. An escape or broken glyph between a
    // number and a unit in a new suggestion is not a usable spacing character.
    const brokenSpace=/\d(\s*(?:\\u00a0|\\xa0|\uFFFD(?:a0)?|□a0)\s*)(?=[%‰])/gi;
    for (const match of text.matchAll(brokenSpace)) {
      if (![row?.source,row?.target].some(value=>value?.includes(match[1])))
        throw Error('The proposed spacing contains an encoding artifact. Replace it with the intended characters.');
    }
    if (row?.nativeId && row.tagged && sameTags(row.target,text)) {
      text = text.replace(modelTag, '');
    }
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
    if (row.nativeId && row.tagged) {
      return !tagSequence(row.source).length || !sameTags(row.source,row.target) ||
        [row.source,row.target].some(text => hasTags(text.replace(modelTag,'')));
    }
    if (!row.tagged) return hasTags(row.source) || hasTags(row.target);
    const source = row.sourceTags, target = row.targetTags;
    if (!Array.isArray(source) || !Array.isArray(target) || !source.length || source.length !== target.length
      || hasTags(row.source) || hasTags(row.target)) return true;
    const identity = tag => JSON.stringify([tag.id, tag.kind, tag.token]);
    return source.some((tag, i) => !tag.id || tag.kind === 'unknown' || identity(tag) !== identity(target[i]));
  }
  function expectedTarget(row, target) {
    if (protectedText(row)) throw Error('Review the inline tags or placeholders in Phrase.');
    if (row.nativeId) {
      if (!sameTags(row.target,target)) throw Error('Keep each Phrase tag in its original order.');
      return {...row,target};
    }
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
    validateReplacement(text, now);
    expectedTarget(now, text);
    if (!now.source.trim()) throw Error('Empty source.');
    return true;
  }
  function phraseEditable(row, jobStatus) {
    return (row?.nativeId || jobStatus === 'Accepted') && row?.readOnly === false && row.locked === false
      && row.confirmed === false;
  }
  function phraseReviewable(row, includeConfirmed=false) {
    return Boolean(row && row.locked === false && (row.confirmed === false || row.confirmed === true && (includeConfirmed || row.readOnly === true)) && row.source.trim());
  }
  function repetitionPeers(row, rows) {
    if (!row.nativeId || (!row.repetition && !row.firstRepetition && row.repetitionGroup==null) || row.repException) return [];
    return rows.filter(other => other.id !== row.id && other.nativeId && !other.repException &&
      (row.repetitionGroup != null && other.repetitionGroup != null
        ? row.repetitionGroup === other.repetitionGroup
        : (other.repetition || other.firstRepetition) && other.source === row.source));
  }
  function phraseDraftable(row, jobStatus) {
    return phraseEditable(row, jobStatus) && !protectedText(row) && Boolean(row.source.trim());
  }
  function phraseConfirmable(row, jobStatus) {
    return phraseEditable(row, jobStatus) && Boolean(row.target.trim() || row.targetTags?.length);
  }
  function checkConfirm(now){if(!now||now.locked!==false||now.confirmed!==false||!now.target.trim()||now.tagged||hasTags(now.source)||hasTags(now.target))throw Error('Segment is locked, confirmed, empty, tagged, or status is unknown.');}
  function workflow(t){if(/\b(mtpe|mt post[- ]?edit(?:ing)?|machine translation post[- ]?editing|post[- ]?editing)\b/i.test(t))return 'MTPE';if(/\b(revision|review|proofreading)\b/i.test(t))return 'Revision';if(/\btranslation\b/i.test(t))return 'Translation';return 'Unknown';}
  function editorIdentity(url) {
    try {
      const {origin, pathname, username, password} = new URL(url);
      if (username || password || origin !== 'https://editor.memsource.com') return null;
      const match = pathname.match(/^\/twe\/translation\/job\/([a-zA-Z0-9]+):([a-zA-Z0-9]+)\/?$/);
      return match && {projectId: match[1], jobId: match[2]};
    } catch {
      return null;
    }
  }

  function allowedURL(s){try{const u=new URL(s);return (u.protocol==='https:'&&/(^|\.)(phrase\.com|memsource\.com)$/i.test(u.hostname))||(u.origin==='http://127.0.0.1:8765'&&u.pathname==='/demo');}catch{return false;}}
  const api={fields,same,hasTags,changeRange,expectedTarget,protectedText,validateReplacement,checkUpdate,phraseReviewable,repetitionPeers,phraseDraftable,phraseConfirmable,checkConfirm,workflow,editorIdentity,allowedURL}; if(typeof module!=='undefined')module.exports=api;else root.CATCore=api;
})(globalThis);
