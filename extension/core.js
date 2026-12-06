/* No browser or network authority here. Shared, testable validation. */
(function(root){
  const fields=['row','id','source','target','locked','unlocked','confirmed','unconfirmed','workflow','job','sourceLang','targetLang','sourceFilter','targetFilter','clearFilter','runQA','qaIssue','qaId','qaIgnore','qaMore','qaDone','confirm','editor','cat','next','first','filterUnconfirmed'];
  function same(a,b){return a&&b&&a.id===b.id&&a.source===b.source&&a.target===b.target&&a.locked===b.locked&&a.confirmed===b.confirmed&&a.tagged===b.tagged;}
  function hasTags(t){return /<\/?[a-z][^>]*>|\{\d+[^}]*\}|\{[^}]+\}|\[\[.+?\]\]|%\d*\$?[sdif]|%[A-Z_]+%|\$\{[^}]+\}/i.test(t||'');}
  function validateReplacement(text) {
    if (typeof text !== 'string' || !text.trim() || text.length > 20000) throw Error('Invalid replacement.');
    if (hasTags(text) || /<\d+\}/.test(text)) throw Error('Replacement contains an inline tag or placeholder.');
  }
  function checkUpdate(before, now, text) {
    if (!same(before, now)) throw Error('Segment changed or no longer available. Refresh before editing.');
    if (now.locked !== false || now.confirmed !== false) throw Error('Choose an unlocked, unconfirmed segment.');
    if (now.tagged || hasTags(now.source) || hasTags(now.target)) throw Error('Edit tagged or placeholder content in the CAT editor.');
    validateReplacement(text);
    if (!now.source.trim()) throw Error('Empty source.');
    return true;
  }
  function phraseEditable(row, jobStatus) {
    return jobStatus === 'Accepted' && row?.readOnly === false && row.locked === false
      && row.confirmed === false;
  }
  function phraseDraftable(row, jobStatus) {
    return phraseEditable(row, jobStatus) && row.tagged === false && Boolean(row.source.trim());
  }
  function phraseConfirmable(row, jobStatus) {
    return phraseEditable(row, jobStatus) && Boolean(row.target.trim() || row.targetTags?.length);
  }
  function checkConfirm(now){if(!now||now.locked!==false||now.confirmed!==false||!now.target.trim()||now.tagged||hasTags(now.source)||hasTags(now.target))throw Error('Segment is locked, confirmed, empty, tagged, or status is unknown.');}
  function workflow(t){if(/\b(mtpe|mt post[- ]?edit(?:ing)?|machine translation post[- ]?editing|post[- ]?editing)\b/i.test(t))return 'MTPE';if(/\b(revision|review|proofreading)\b/i.test(t))return 'Revision';if(/\btranslation\b/i.test(t))return 'Translation';return 'Unknown';}
  function allowedURL(s){try{const u=new URL(s);return (u.protocol==='https:'&&/(^|\.)(phrase\.com|memsource\.com)$/i.test(u.hostname))||(u.origin==='http://127.0.0.1:8765'&&u.pathname==='/demo');}catch{return false;}}
  const api={fields,same,hasTags,validateReplacement,checkUpdate,phraseDraftable,phraseConfirmable,checkConfirm,workflow,allowedURL}; if(typeof module!=='undefined')module.exports=api;else root.CATCore=api;
})(globalThis);
