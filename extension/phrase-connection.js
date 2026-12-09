/* Extension-page connection to the authorized, cross-origin editor frame. */
(function (root) {
  const access = {origins: ['https://editor.memsource.com/*']};
  const scripts = ['core.js', 'phrase.js', 'content.js'];

  function locateFrame(tabId, jobId) {
    const nonce = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const candidates = new Map();
      const probe = () => chrome.tabs.sendMessage(tabId, {cat:true, op:'locatePhrase', jobId, nonce}).catch(() => {});
      // A newly opened shell can finish loading before its editor frame installs the listener.
      const retry = jobId ? setInterval(probe, 400) : null;
      const settlement = setTimeout(() => {
        clearInterval(retry);
        chrome.runtime.onMessage.removeListener(identify);
        if (candidates.size === 1) {
          resolve(candidates.values().next().value);
        } else if (candidates.size > 1) {
          reject(Error('More than one Phrase editor responded. Open a single job in its own tab and attach again.'));
        } else {
          reject(Error('No Phrase editor responded in the active tab. Reload the open job and attach again.'));
        }
      }, jobId ? 12000 : 2000);
      function identify(message, sender) {
        const identity = root.CATPhrase.editorIdentity(sender.url);
        if (sender.id !== chrome.runtime.id || sender.tab?.id !== tabId || !sender.documentId
          || !identity || message?.cat !== true || message.op !== 'phraseFrame'
          || message.jobId !== identity.jobId || message.nonce !== nonce) return;
        const connection = {jobId: identity.jobId, target: {documentId: sender.documentId}};
        if (!jobId) {
          if (message.phraseParent !== true || !(sender.frameId > 0)) return;
          if (sender.tab.url && root.CATPhrase.shellJobId(sender.tab.url) !== identity.jobId) return;
          candidates.set(sender.documentId, connection);
          return;
        }
        if (identity.jobId !== jobId) return;
        clearTimeout(settlement);
        clearInterval(retry);
        chrome.runtime.onMessage.removeListener(identify);
        resolve(connection);
      }
      chrome.runtime.onMessage.addListener(identify);
      probe();
    });
  }

  async function connect(tab) {
    const direct = root.CATPhrase.editorIdentity(tab.url);
    const wrapped = root.CATPhrase.shellJobId(tab.url);
    if (wrapped || !tab.url) {
      if (!(await chrome.permissions.contains(access))) throw Error('Allow Phrase editor access in Chrome’s extension site settings, then reload the job.');
      return locateFrame(tab.id, wrapped);
    }
    await chrome.scripting.executeScript({target: {tabId: tab.id, frameIds: [0]}, files: scripts});
    // The state bridge runs in the page's own world so it can read Phrase's editor state.
    await chrome.scripting.executeScript({target: {tabId: tab.id, frameIds: [0]}, files: ['phrase-state.js'], world: 'MAIN'}).catch(() => {});
    return {jobId: direct?.jobId, target: {frameId: 0}};
  }

  function matchesTab(attachment, tab) {
    if (attachment.id !== tab.id) return false;
    if (!tab.url) return Boolean(attachment.target.documentId);
    if (attachment.url) return tab.url === attachment.url;
    return root.CATPhrase.shellJobId(tab.url) === attachment.jobId;
  }

  root.CATPhraseConnection = {connect, matchesTab};
})(globalThis);
