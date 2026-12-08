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
  async function readRows(openKey) {
    if (location.origin !== 'https://cloud.memsource.com' || !['/web/job2/list','/tms/job2/listManager'].includes(location.pathname.replace(/\/$/,''))) {
      return {error:'The Phrase job list is no longer open.'};
    }
    const label = el => (el?.innerText ?? el?.textContent ?? '').replace(/\s+/g,' ').trim();
    const tables='table,[role="grid"],[role="table"]';
    const rows='tr,[role="row"]';
    const available = /^(accepted|new|assigned|in progress)$/i;
    const closed = /^(completed|delivered|declined|cancelled|canceled|rejected)$/i;
    function inspect() {
      const docs=[document];
      for (const frame of document.querySelectorAll('iframe')) {
        try { if (frame.contentDocument) docs.push(frame.contentDocument); } catch { /* Cross-origin content is outside this list. */ }
      }
      let loaded=false, unreadable=false;
      const entries=[];
      for (const doc of docs) for (const table of doc.querySelectorAll(tables)) {
        if (!table.getClientRects().length) continue;
        const headers=[...table.querySelectorAll('thead th,[role="columnheader"],tr:first-child th')].filter(cell=>cell.closest(tables)===table);
        const header = pattern => headers.findIndex(el=>pattern.test(label(el)));
        const nameAt=header(/^(name|file|file name|filename|job|job name|job file)$/i);
        const statusAt=header(/^(job )?status$/i);
        const projectAt=header(/^project$/i);
        if (table.id!=='job-list' && nameAt<0 && !table.querySelector('tr[id^="jobPart-"],a[href*="/translate"]')) continue;
        for (const row of table.querySelectorAll(rows)) {
          if (row.closest(tables)!==table || !row.getClientRects().length) continue;
          const cells=[...row.querySelectorAll('td,[role="cell"],[role="gridcell"]')].filter(cell=>cell.closest(rows)===row);
          if (!cells.length) continue;
          const nameCell=row.querySelector('.jlc--file-info,[data-field="name"],[data-column="name"]') || cells[nameAt];
          const link=[...row.querySelectorAll('a[href*="/web/job/"][href*="/translate"]')].find(a=>a.closest(rows)===row && a.getClientRects().length);
          const file=link || nameCell?.querySelector('a.twe') || nameCell?.querySelector('a,[role="link"],button') || nameCell;
          const statusCell=row.querySelector('.jlc--job-status,.jobStatus,[data-column="status"],[data-field="status"]') || cells[statusAt];
          const status=label(statusCell?.querySelector('.statusName') || statusCell);
          if (closed.test(status)) { loaded=true; continue; }
          if (!available.test(status) && !(link && !status && statusAt<0)) continue;
          loaded=true;
          const url=link && new URL(link.href,location.href);
          const id=(url?.origin===location.origin && /^\/web\/job\/([A-Za-z0-9_-]+)\/translate\/?$/.exec(url.pathname)?.[1]) ||
            /^jobPart-([A-Za-z0-9_-]+)$/.exec(row.id)?.[1];
          const name=label(file?.querySelector('.fileName') || file);
          if (!name || !file) {unreadable=true;continue;}
          const projectCell=row.querySelector('.jlc--project,[data-field="project"]') || cells[projectAt];
          const project=label(projectCell?.querySelector('a.project-name') || projectCell);
          const identityCells=headers.flatMap((heading,index)=>/^(source|target|created|project #|job #)$/i.test(label(heading)) ? [label(cells[index])] : []);
          const key=id || 'row:'+JSON.stringify([name,project,row.getAttribute('data-id')||'',...identityCells]);
          entries.push({job:{id:key,name,project,native:!id},file});
        }
        if (/\b(no jobs(?: found)?|no matching jobs|no results found|no rows)\b/i.test(label(table))) loaded=true;
      }
      return {loaded,unreadable,entries};
    }
    const until=Date.now()+10000;
    let state=inspect();
    while (!state.loaded && Date.now()<until && !openKey) {
      await new Promise(resolve=>setTimeout(resolve,200));
      state=inspect();
    }
    if (!state.loaded || state.unreadable) return {error:'Could not identify the job rows and their statuses on this page. Refresh the list after Phrase finishes loading.'};
    const ids=state.entries.map(({job})=>job.id);
    if (new Set(ids).size!==ids.length) return {error:'Phrase shows indistinguishable job rows. Narrow the list and refresh.'};
    if (openKey) {
      const entry=state.entries.find(({job})=>job.id===openKey);
      if (!entry || !entry.job.native) return {error:'The job list changed. Refresh and choose the job again.'};
      entry.file.click();
      return true;
    }
    return state.entries.map(entry=>entry.job);
  }

  async function load(list) {
    const [{result} = {}] = await chrome.scripting.executeScript({target:{tabId:list.id,frameIds:[0]},func:readRows});
    if (result?.error) throw Error(result.error);
    if (!Array.isArray(result)) throw Error('Could not read the open Phrase job table. Refresh after it loads.');
    return result;
  }

  async function open(list, id) {
    const active = await chrome.tabs.get(list.id);
    if (!active.active || !isList(active.url)) throw Error('Switch back to the Phrase jobs list.');
    const selected=(await load(active)).find(item=>item.id===id);
    if (!selected) throw Error('The job list changed. Refresh it and select the intended job.');
    if (selected.native) {
      const before=await chrome.tabs.query({windowId:active.windowId});
      const prior=new Map(before.map(t=>[t.id,t]));
      let clickError;
      try {
        const [{result}={}] = await chrome.scripting.executeScript({target:{tabId:list.id,frameIds:[0]},func:readRows,args:[id]});
        if (result?.error) throw Error(result.error);
        if (result!==true) clickError='The filename control could not be activated.';
      } catch (error) {
        // Same-tab navigation can destroy the document before Chrome returns the click result.
        clickError=error.message;
      }
      const until=Date.now()+10000;
      do {
        const tabs=await chrome.tabs.query({windowId:active.windowId});
        const editors=tabs.filter(t=>(root.CATPhrase.shellJobId(t.url) || root.CATPhrase.editorIdentity(t.url)) &&
          (t.id===list.id || !prior.has(t.id) && t.openerTabId===list.id));
        if (editors.length===1) {
          const editor=editors[0];
          if (editor.active) return editor;
          if (tabs.some(t=>t.active && t.id===list.id)) return chrome.tabs.update(editor.id,{active:true});
        }
        if (editors.length>1) break;
        await new Promise(resolve=>setTimeout(resolve,200));
      } while (Date.now()<until);
      throw Error(clickError || 'Could not verify which editor Phrase opened for '+selected.name+'. Select its tab or refresh the job list.');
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
