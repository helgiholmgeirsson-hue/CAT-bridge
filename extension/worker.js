chrome.sidePanel.setPanelBehavior({openPanelOnActionClick:true}).catch(console.error);

importScripts('phrase-state.js');
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.op !== 'phraseStateCommand' || sender.id !== chrome.runtime.id || !sender.tab) return;
  const match = /^https:\/\/editor\.memsource\.com\/twe\/translation\/job\/[A-Za-z0-9]+:([A-Za-z0-9]+)\/?$/.exec(sender.url || '');
  const allowed = ['snapshot','lookups','update','confirm','comments','resolveComment'];
  if (!match || match[1] !== message.jobId || !allowed.includes(message.method)) return;
  if (['update','confirm','resolveComment'].includes(message.method) && !sender.tab.active) {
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
