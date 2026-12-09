/* Isolated-world adapter. No cookies, network requests or page-script injection. */
(()=>{
if(globalThis.__catBridgeLoaded)return;globalThis.__catBridgeLoaded=true;
const C=globalThis.CATCore;
const demo=location.origin==='http://127.0.0.1:8765'&&location.pathname==='/demo';
const phraseIdentity=globalThis.CATPhrase?.editorIdentity(location.href);
async function stateCommand(method,args = {}) {
  const result = await chrome.runtime.sendMessage({cat:true,op:'phraseStateCommand',method,args,jobId:phraseIdentity.jobId});
  if (!result?.ok) throw Error(result?.error || 'Phrase editor state is unavailable.');
  return result.value;
}
const phrase=phraseIdentity?globalThis.CATPhrase.openDocument(document,location.href,stateCommand):null;
const demoMap={row:'.seg',id:'.num',source:'.src',target:'.tgt',locked:'[data-locked="true"]',unlocked:'[data-locked="false"]',confirmed:'[data-confirmed="true"]',unconfirmed:'[data-confirmed="false"]',workflow:'#workflow',job:'#job',sourceLang:'#sl',targetLang:'#tl',sourceFilter:'#sf',targetFilter:'#tf',clearFilter:'#clear',runQA:'#qaRun',qaIssue:'.issue',qaId:'.qa-id',qaIgnore:'.ignore',qaMore:'#qaMore',qaDone:'#qaDone',confirm:'.confirm',editor:'.tgt',cat:'#cat',filterUnconfirmed:'#unconfirmed'};
let map=demo?demoMap:{};
const q=(s,r=document)=>{if(!s)return null;return r.querySelector(s)};const all=(s,r=document)=>s?[...r.querySelectorAll(s)]:[];
const t=e=>e?('value' in e&&/^(INPUT|TEXTAREA)$/.test(e.tagName)?e.value:e.innerText??e.textContent??'').trim():'';
const within=(r,s)=>s?(r.matches(s)?r:q(s,r)):null;
const tri=(r,a,b)=>{const x=!!within(r,map[a]),y=!!within(r,map[b]);return x===y?null:x};
function rowId(r){return t(within(r,map.id));}
function read(r){const s=within(r,map.source),d=within(r,map.target);if(!s||!d)return null;return {id:rowId(r),source:t(s),target:t(d),locked:tri(r,'locked','unlocked'),confirmed:tri(r,'confirmed','unconfirmed'),tagged:!!(s.querySelector('img,svg,[data-tag],[contenteditable="false"],.tag')||d.querySelector('img,svg,[data-tag],[contenteditable="false"],.tag')||C.hasTags(t(s))||C.hasTags(t(d)))};}
function rows(){return all(map.row).map(r=>({r,s:read(r)})).filter(x=>x.s&&x.s.id&&/^\d+$/.test(x.s.id));}
function find(id){const matches=rows().filter(x=>x.s.id===String(id));if(matches.length!==1)throw Error('Segment not uniquely mounted. Use the editor filter or navigate to it.');return matches[0];}
function snapshot(){const list=rows();const ids=new Set(list.map(x=>x.s.id));if(ids.size!==list.length)throw Error('Duplicate segment IDs. Fix the mapping.');return {demo,workflow:C.workflow(t(q(map.workflow))),job:t(q(map.job)),sourceLang:t(q(map.sourceLang)),targetLang:t(q(map.targetLang)),segments:list.slice(0,200).map(x=>x.s),mounted:list.length,cat:t(q(map.cat)).slice(0,2000),mappingReady:!!(map.row&&map.id&&map.source&&map.target)};}
function safeSelector(e){const path=[];while(e&&e.nodeType===1&&path.length<7){const tag=e.tagName.toLowerCase();const siblings=e.parentElement?[...e.parentElement.children].filter(x=>x.tagName===e.tagName):[];path.unshift(tag+(siblings.length>1?`:nth-of-type(${siblings.indexOf(e)+1})`:''));if(tag==='body'||tag==='html')break;e=e.parentElement;}return path.join(' > ');}
function diagnostic(){const root=document.body;const counts={};const examples=[];for(const e of root.querySelectorAll('*')){const tag=e.tagName.toLowerCase();const role=e.getAttribute('role');const key=tag+(role&&/^(grid|row|gridcell|cell|table|button|textbox|list|listitem|columnheader|dialog|tab|toolbar|checkbox|status)$/.test(role)?':'+role:'');counts[key]=(counts[key]||0)+1;if(examples.length<150&&(e.matches('input,textarea,button,[contenteditable],[role="row"],[role="grid"],[role="gridcell"],[role="button"],[role="textbox"]'))){examples.push({selector:safeSelector(e),tag,attributes:[...e.attributes].map(a=>a.name).filter(a=>/^(role|class|id|type|aria-[a-z-]+|contenteditable|data-[a-z-]+)$/.test(a)).map(a=>a.startsWith('data-')?'data-*':a),editable:e.isContentEditable,children:e.children.length});}}
return {version:1,demo,origin:demo?'local demo':'Phrase approved host',counts,examples,frames:all('iframe').length,notes:'No text, URLs, attribute values, cookies, HTML, or screenshots. Selectors are positional; review before sharing.'};}
function setValue(e,value){if(!e)throw Error('Control not mapped.');if(e.disabled||e.readOnly||e.getAttribute('aria-disabled')==='true')throw Error('Control disabled.');e.focus();if(e instanceof HTMLInputElement||e instanceof HTMLTextAreaElement){const proto=e instanceof HTMLInputElement?HTMLInputElement.prototype:HTMLTextAreaElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(e,value);e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));}else if(e.isContentEditable){const sel=getSelection(),range=document.createRange();range.selectNodeContents(e);sel.removeAllRanges();sel.addRange(range);if(!document.execCommand('insertText',false,value))throw Error('Browser refused text insertion.');}else throw Error('Mapped control is not editable.');}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function click(e){if(!e||e.disabled||e.getAttribute('aria-disabled')==='true')throw Error('Control not mapped or disabled.');e.click();}
async function update(a){if(!demo)throw Error('Live target writes require the built-in Phrase editor layout.');const {r,s}=find(a.before.id);C.checkUpdate(a.before,s,a.text);const ed=within(r,map.editor);setValue(ed,a.text);ed.blur();await wait(100);const after=find(s.id).s;if(after.target!==a.text.trim()||after.locked!==false)throw Error('Read-back failed. Inspect editor before continuing.');return after;}
async function confirm(a){if(!demo)throw Error('Confirmation requires the built-in Phrase editor or demo.');const {r,s}=find(a.before.id);if(!C.same(a.before,s))throw Error('Segment changed. Refresh first.');C.checkConfirm(s);click(within(r,map.confirm));await wait(80);const candidates=rows().filter(x=>x.s.id===s.id);if(candidates.length!==1||candidates[0].s.confirmed!==true)throw Error('Confirmation not verifiable; refresh or clear filter.');return candidates[0].s;}
function qa(){return {issues:all(map.qaIssue).slice(0,200).map((e,i)=>({index:i,id:t(within(e,map.qaId)),message:t(e).slice(0,500)})),more:!!q(map.qaMore)&&!q(map.qaMore).hidden,done:!!q(map.qaDone)&&!q(map.qaDone).hidden};}
async function runQA(){if(!demo)throw Error('Running QA requires the built-in Phrase editor or demo.');click(q(map.runQA));await wait(100);return qa();}
async function qaClick(a){if(!demo)throw Error('Live QA actions disabled.');const e=all(map.qaIssue)[a.index];if(!e||t(within(e,map.qaId))!==a.id||t(e).slice(0,500)!==a.message)throw Error('QA list changed. Rerun QA.');if(a.ignore){if(!a.reason||a.reason.trim().length<5)throw Error('Justification required.');const id=String(a.id);const s=find(id).s;if(s.locked!==false)throw Error('Locked/unknown segment cannot be ignored in prototype.');click(within(e,map.qaIgnore));}else click(e);await wait(80);return qa();}
async function filter(a){if(!demo)throw Error('Use Phrase native filters manually in this build.');if(a.clear)click(q(map.clearFilter));else if(a.unconfirmed!==undefined){const e=q(map.filterUnconfirmed);if(e.checked!==a.unconfirmed)click(e);}else {if(a.source!==undefined)setValue(q(map.sourceFilter),a.source);if(a.target!==undefined)setValue(q(map.targetFilter),a.target);}await wait(80);return snapshot();}
function picker(){return new Promise(resolve=>{let done=false;const finish=v=>{if(done)return;done=true;document.removeEventListener('click',handler,true);document.removeEventListener('keydown',key,true);resolve(v);};const handler=e=>{e.preventDefault();e.stopImmediatePropagation();const el=e.target;const ancestors=[];let p=el;for(let i=0;p&&i<6;i++,p=p.parentElement){ancestors.push({selector:safeSelector(p),tag:p.tagName.toLowerCase(),children:p.children.length,editable:p.isContentEditable,role:p.getAttribute('role')&&/^(grid|row|gridcell|cell|table|button|textbox|list|listitem|columnheader|dialog|tab|toolbar|checkbox|status)$/.test(p.getAttribute('role'))?p.getAttribute('role'):null});}finish({ancestors});};const key=e=>{if(e.key==='Escape')finish({cancelled:true});};document.addEventListener('click',handler,true);document.addEventListener('keydown',key,true);setTimeout(()=>finish({cancelled:true}),25000);});}
function applyMapping(requested) {
  if (demo) return {demo:true, map:demoMap};
  const next = {};
  for (const key of C.fields) {
    const selector = requested?.[key];
    if (typeof selector !== 'string' || !selector.trim() || selector.length >= 500) continue;
    try { document.querySelector(selector); } catch { throw Error('Invalid selector: ' + key); }
    next[key] = selector;
  }
  map = next;
  return {demo:false, map};
}

async function dispatch(message) {
  const builtin = phrase && !Object.keys(map).length;
  switch (message.op) {
    case 'diagnostic': return diagnostic();
    case 'pick': return picker();
    case 'map': return applyMapping(message.map);
    case 'snapshot': return builtin ? phrase.snapshot() : snapshot();
    case 'qa': return builtin ? phrase.qa() : qa();
    case 'update': return builtin ? phrase.applyTarget(message.before, message.text) : update(message);
    case 'confirm': return builtin ? phrase.confirmSegment(message.before,message.peers) : confirm(message);
    case 'runQA': return builtin ? phrase.runQA() : runQA();
    case 'qaMore': {
      if (builtin) return phrase.loadMoreQA();
      if (!demo) throw Error('Load additional native warnings in Phrase.');
      const e = q(map.qaMore);
      if (!e || e.hidden) return qa();
      click(e);
      await wait(80);
      return qa();
    }
    case 'qaIgnoreVerified':
      if (!builtin || !message.reason?.trim()) throw Error('A verified Phrase exception is required.');
      return phrase.ignoreVerifiedIssue(message);
    case 'qaClick': return builtin && !message.ignore ? phrase.goToQAIssue(message) : qaClick(message);
    case 'filter': return filter(message);
  }
  if (builtin) {
    switch (message.op) {
      case 'row': return phrase.row(message.id, message.position);
      case 'openComments': return stateCommand('openComments');
      case 'comments': return stateCommand('comments',{id:message.id});
      case 'resolveComment': return stateCommand('resolveComment',{before:message.before,threadId:message.threadId,expectedThread:message.expectedThread});
      case 'scan': return phrase.scan();
      case 'discover': return phrase.discover(message.visitSegments !== false);
      case 'discoveryProgress': return phrase.discoveryProgress();
      case 'stopScan': return phrase.stop();
      case 'reveal': return phrase.reveal(message.id, message.position, message.highlight === true, message.viewSignature, message.qaIssue);
      case 'clearReveal': return phrase.clearReveal(message.id);
      case 'saveDraft': return phrase.saveDraft(message.before);
      case 'restoreTarget': return phrase.restoreTarget(message.before,message.text,message.confirmed,message.peers);
    }
  }
  throw Error('This action requires the built-in Phrase editor layout.');
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !C.allowedURL(location.href) || message?.cat !== true) return;
  if (phraseIdentity && globalThis.CATPhrase.editorIdentity(location.href)?.jobId !== phraseIdentity.jobId) return;
  if (message.op === 'locatePhrase') {
    if (!phraseIdentity || typeof message.nonce !== 'string') return;
    if (message.jobId && phraseIdentity.jobId !== message.jobId) return;
    const phraseParent = window !== window.top && window.parent === window.top
      && globalThis.CATPhrase.hasPhraseParent(location.ancestorOrigins, document.referrer);
    if (!message.jobId && !phraseParent) return;
    chrome.runtime.sendMessage({
      cat: true, op: 'phraseFrame', nonce: message.nonce, jobId: phraseIdentity.jobId, phraseParent,
    }).catch(() => {});
    return;
  }
  if (phraseIdentity && message.jobId !== phraseIdentity.jobId) {
    reply({ok:false,error:'The attached Phrase job changed. Reattach.'});
    return;
  }
  dispatch(message).then(value => reply({ok:true,value}), e => reply({ok:false,error:String(e.message||e)}));
  return true;
});
})();
