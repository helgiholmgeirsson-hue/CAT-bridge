chrome.sidePanel.setPanelBehavior({openPanelOnActionClick:true}).catch(console.error);

importScripts('core.js', 'phrase-state.js');
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.op !== 'phraseStateCommand' || sender.id !== chrome.runtime.id || !sender.tab) return;
  const identity = CATCore.editorIdentity(sender.url);
  const allowed = ['snapshot','lookups','update','confirm','saveDraft','comments','openComments','resolveComment'];
  if (!identity || identity.jobId !== message.jobId || !allowed.includes(message.method)) return;
  if (['update','confirm','saveDraft','resolveComment'].includes(message.method) && !sender.tab.active) {
    reply({ok:false,error:'Switch to the attached Phrase tab.'}); return;
  }
  const target = sender.documentId ? {tabId:sender.tab.id,documentIds:[sender.documentId]}
    : {tabId:sender.tab.id,frameIds:[sender.frameId]};
  chrome.scripting.executeScript({target,world:'MAIN',func:phraseStateCommand,
    args:[message.method,message.args || {},message.jobId]}).then(([result]) => {
    if (!result || result.result == null) throw Error('Phrase did not return a verified result.');
    if (result.result.adapterError) throw Error(result.result.adapterError);
    reply({ok:true,value:result.result});
  }).catch(error => reply({ok:false,error:error.message}));
  return true;
});
