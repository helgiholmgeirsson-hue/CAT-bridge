/* Only read the open Phrase Jobs page. Navigation never touches the status controls. */
(function (root) {
  const home = 'https://cloud.memsource.com/web/job2/list';

  function isList(value) {
    try {
      const url = new URL(value);
      return url.origin === new URL(home).origin && ['/web/job2/list','/tms/job2/listManager'].includes(url.pathname.replace(/\/$/, ''));
    } catch { return false; }
  }

  // Runs in the web page's isolated world. Chrome serializes this function.
  function readRows() {
    if (location.origin !== 'https://cloud.memsource.com' || !['/web/job2/list','/tms/job2/listManager'].includes(location.pathname.replace(/\/$/,''))) {
      throw Error('The Phrase job list is no longer open.');
    }
    const table = document.querySelector('#job-list') || document.querySelector('tr[id^="jobPart-"]')?.closest('table')
      || document.querySelector('a[href*="/web/job/"][href*="/translate"]')?.closest('table,[role="table"],[role="grid"]');
    if (!table) throw Error('Open the jobs table in Phrase, then refresh the list.');
    const jobs = [];
    const seen=new Set();
    for (const row of table.querySelectorAll('tr,[role="row"]')) {
      const link=row.querySelector('a[href*="/web/job/"][href*="/translate"]');
      const linked=link && new URL(link.href,location.href);
      const id=/^jobPart-([A-Za-z0-9]+)$/.exec(row.id)?.[1] ||
        (linked?.origin===location.origin && /^\/web\/job\/([A-Za-z0-9]+)\/translate\/?$/.exec(linked.pathname)?.[1]);
      const status=row.querySelector('.jlc--job-status,.jobStatus,[data-column="status"]')?.textContent.trim();
      const name=(row.querySelector('.jlc--file-info a.twe,.jlc--file-info a') || link)?.textContent.trim();
      if (id && name && !seen.has(id) && (/^(Accepted|New|Assigned|In progress)$/i.test(status || '') || !status && linked)) {
        seen.add(id);
        jobs.push({id,name,project:row.querySelector('.jlc--project')?.textContent.trim() || ''});
      }
    }
    return jobs;
  }

  async function load(list) {
    const [{result} = {}] = await chrome.scripting.executeScript({target: {tabId:list.id, frameIds:[0]}, func:readRows});
    if (!Array.isArray(result)) throw Error('Could not read the open Phrase job table.');
    return result;
  }

  async function open(list, id) {
    const active = await chrome.tabs.get(list.id);
    if (!active.active || !isList(active.url) || !(await load(active)).some(item => item.id === id)) {
      throw Error('The job list changed. Refresh it and select the intended job.');
    }
    const url = new URL('/web/job/' + encodeURIComponent(id) + '/translate', home).href;
    const tabs = await chrome.tabs.query({windowId:active.windowId});
    const editor = tabs.find(item => root.CATPhrase.shellJobId(item.url) === id);
    if (editor) return chrome.tabs.update(editor.id, {active:true});
    return chrome.tabs.create({url, active:true, windowId:active.windowId, openerTabId:list.id});
  }

  async function returnToList(original, windowId) {
    const tabs = await chrome.tabs.query(Number.isInteger(windowId) ? {windowId} : {currentWindow:true});
    const lists = tabs.filter(item => isList(item.url));
    const list = lists.find(item => item.id === original?.id) || lists[0];
    if (list) return chrome.tabs.update(list.id, {active:true});
    return chrome.tabs.create({url:home, active:true, ...(Number.isInteger(windowId) ? {windowId} : {})});
  }

  root.CATJobList = {isList, readRows, load, open, returnToList};
})(globalThis);
