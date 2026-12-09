/* Read the translator's selected references in the extension. */
(function (root) {
  const maxFileBytes = 6 * 1024 * 1024;
  const maxText = 80000;
  const formats = /\.(?:txt|md|csv|tsv|json|xml|tmx|tbx|xlf|xliff|mxliff|sdlxliff|docx|xlsx|odt)$/i;
  const decode = bytes => {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
    return new TextDecoder().decode(bytes);
  };

  function httpsUrl(value, base) {
    try {
      const url = new URL(value, base);
      if (url.protocol !== 'https:' || url.username || url.password || url.port || url.href.length > 2048) return null;
      url.hash = '';
      return url;
    } catch { return null; }
  }

  function sourceUrl(value) {
    const url = httpsUrl(value);
    if (!url) return null;
    const raw = new URL(value);
    url.search = '';
    if (['docs.google.com','drive.google.com'].includes(url.hostname)) {
      const key = raw.searchParams.get('resourcekey');
      if (/^[A-Za-z0-9_-]{1,200}$/.test(key || '')) url.searchParams.set('resourcekey', key);
    }
    if (url.hostname === 'mail.google.com' && /^\/mail\/u\/[^/]+\/$/.test(url.pathname)
        && /^#all\/[a-z\d_-]{1,120}$/i.test(raw.hash)) url.hash = raw.hash;
    return url;
  }

  function textLinks(text) {
    const links = new Set();
    for (const match of text.matchAll(/https:\/\/[^\s<>"'\])]+/gi)) {
      const url = httpsUrl(match[0].replace(/[.,;!?]+$/, ''));
      if (url) links.add(url.href);
      if (links.size >= 25) break;
    }
    return [...links];
  }

  function xmlDocument(value) {
    if (/<!DOCTYPE|<!ENTITY/i.test(value)) throw Error('External XML declarations are unsupported.');
    const doc = new DOMParser().parseFromString(value, 'application/xml');
    if (doc.querySelector('parsererror')) throw Error('The reference contains invalid XML.');
    return doc;
  }

  const children = (node, name) => Array.from(node.getElementsByTagNameNS('*', name));
  const words = nodes => nodes.map(node => node.textContent).join('');

  function xmlText(value) {
    const doc = xmlDocument(value);
    const type = doc.documentElement.localName.toLowerCase();
    if (type === 'tmx') return children(doc, 'tu').map(unit => children(unit, 'tuv').map(variant => {
      const lang = variant.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'lang') || variant.getAttribute('lang');
      return [lang, words(children(variant, 'seg'))].filter(Boolean).join(' ');
    }).join('\t')).join('\n');
    if (type === 'xliff') return children(doc, 'source').map(source => {
      const target = source.parentElement && children(source.parentElement, 'target')[0];
      return [source.textContent, target?.textContent].filter(Boolean).join('\t');
    }).join('\n');
    if (type === 'tbx' || type === 'martif') return [...children(doc, 'conceptEntry'), ...children(doc, 'termEntry')]
      .map(entry => children(entry, 'term').map(term => term.textContent).join('\t')).join('\n');
    return Array.from(doc.documentElement.children).map(element => element.textContent.trim()).filter(Boolean).join('\n')
      || doc.documentElement.textContent;
  }

  function officeEntries(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let end = bytes.length - 22;
    for (; end >= Math.max(0, bytes.length - 65557); end--) {
      if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === bytes.length) break;
    }
    if (end < Math.max(0, bytes.length - 65557) || view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) {
      throw Error('The Office document could not be opened.');
    }
    const count = view.getUint16(end + 10, true);
    let offset = view.getUint32(end + 16, true);
    if (count > 1500 || offset + view.getUint32(end + 12, true) > end) throw Error('Unsupported Office archive.');
    const parts = new Map();
    for (let i = 0; i < count; i++) {
      if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50) throw Error('Invalid Office archive.');
      const length = view.getUint16(offset + 28, true);
      const next = offset + 46 + length + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
      if (next > end) throw Error('Invalid Office archive entry.');
      const name = decode(bytes.subarray(offset + 46, offset + 46 + length));
      if (parts.has(name)) throw Error('Duplicate Office archive entry.');
      parts.set(name, {flags: view.getUint16(offset + 8, true), method: view.getUint16(offset + 10, true),
        compressed: view.getUint32(offset + 20, true), size: view.getUint32(offset + 24, true),
        start: view.getUint32(offset + 42, true)});
      offset = next;
    }
    let remaining = maxFileBytes;
    async function read(name) {
      const part = parts.get(name);
      if (!part) return '';
      if (part.flags & 1 || part.size > remaining || part.start + 30 > end
        || view.getUint32(part.start, true) !== 0x04034b50) throw Error('Unsupported Office document part.');
      remaining -= part.size;
      const start = part.start + 30 + view.getUint16(part.start + 26, true) + view.getUint16(part.start + 28, true);
      if (start + part.compressed > end) throw Error('Invalid Office document part.');
      const data = bytes.subarray(start, start + part.compressed);
      if (part.method === 0 && data.length === part.size) return decode(data);
      if (part.method !== 8) throw Error('Unsupported Office compression.');
      const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      const output = new Uint8Array(part.size);
      let written = 0;
      try {
        for (;;) {
          const {value, done} = await reader.read();
          if (done) break;
          if (written + value.length > output.length) throw Error('An Office document part exceeds its declared size.');
          output.set(value, written);
          written += value.length;
        }
      } finally { await reader.cancel().catch(() => {}); }
      if (written !== output.length) throw Error('Incomplete Office document part.');
      return decode(output);
    }
    return {parts, read};
  }

  async function officeText(bytes, format) {
    const zip = officeEntries(bytes);
    if (format === 'docx' || format === 'odt') {
      const xml = await zip.read(format === 'docx' ? 'word/document.xml' : 'content.xml');
      if (!xml) throw Error('The document body was missing.');
      const paragraphs = children(xmlDocument(xml), 'p');
      return paragraphs.map(p => format === 'docx' ? words(children(p, 't')) : p.textContent).join('\n');
    }
    const shared = await zip.read('xl/sharedStrings.xml');
    const values = shared ? children(xmlDocument(shared), 'si').map(el => words(children(el, 't'))) : [];
    const sheets = [...zip.parts.keys()].filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).slice(0, 20);
    const lines = [];
    let length = 0;
    for (const sheet of sheets) {
      const doc = xmlDocument(await zip.read(sheet));
      for (const row of children(doc, 'row')) {
        const cells = children(row, 'c').map(cell => {
          const value = children(cell, 'v')[0]?.textContent || '';
          return cell.getAttribute('t') === 's' ? values[Number(value)] || ''
            : cell.getAttribute('t') === 'inlineStr' ? words(children(cell, 't')) : value;
        });
        const line = cells.join('\t');
        if (line.trim()) { lines.push(line); length += line.length; }
        if (length >= maxText) return lines.join('\n');
      }
    }
    return lines.join('\n');
  }

  function cleanText(value) {
    return value.replace(/\r\n?/g, '\n').replace(/[\u0000\u0001-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, maxText);
  }

  // Capture handles before the drop event returns; browsers clear DataTransfer afterwards.
  function captureDrop(transfer) {
    const items = Array.from(transfer.items || []).filter(item => item.kind === 'file');
    if (!items.length) return Array.from(transfer.files || [], file => ({file}));
    return items.map(item => {
      const entry = item.webkitGetAsEntry?.();
      return entry ? {entry} : {file:item.getAsFile()};
    });
  }

  async function* droppedFiles(items, signal, issue) {
    async function* visit(entry) {
      signal.throwIfAborted();
      try {
        if (entry.isFile) {
          const file = await new Promise((ok, fail) => entry.file(ok, fail));
          yield {file, path:entry.fullPath?.replace(/^\//, '') || file.name};
        } else if (entry.isDirectory) {
          const reader = entry.createReader();
          for (;;) {
            signal.throwIfAborted();
            const batch = await new Promise((ok, fail) => reader.readEntries(ok, fail));
            if (!batch.length) break;
            for (const child of batch) yield* visit(child);
          }
        }
      } catch (error) {
        signal.throwIfAborted();
        issue(entry.name + ' · Could not read this item.');
      }
    }
    for (const item of items) {
      signal.throwIfAborted();
      if (item.entry) yield* visit(item.entry);
      else if (item.file) yield item;
      else issue('One dropped item could not be read. Try Choose files or Choose folder.');
    }
  }

  async function readFile(file) {
    if (!formats.test(file.name)) throw Error('Unsupported file type.');
    if (!file.size) throw Error('The file is empty.');
    const format = file.name.split('.').pop().toLowerCase();
    const plain=['txt','md','csv','tsv','json'].includes(format);
    if (!plain && file.size>maxFileBytes) throw Error('This structured file exceeds the 6 MB parser limit.');
    if (file.size>384*1024*1024) throw Error('This file exceeds the active reference budget of 384 MB.');
    const inputFile=plain && file.size>4*maxText ? file.slice(0,4*maxText) : file;
    const bytes = new Uint8Array(await inputFile.arrayBuffer());
    const input = ['docx', 'xlsx', 'odt'].includes(format) ? await officeText(bytes, format) : decode(bytes);
    const text = cleanText(/^(xml|tmx|tbx|xlf|xliff|mxliff|sdlxliff)$/.test(format) ? xmlText(input) : input);
    if (!text) throw Error('The file contains no extractable reference text.');
    const name = (file.webkitRelativePath || file.name).split('/').slice(-2).join('/').slice(0, 180);
    return {title:name,text,bytes:file.size,kind:'file',links:textLinks(input),partial:inputFile!==file || input.length>maxText};
  }

  const tokens = value => new Set((value.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []).slice(0, 500));

  function evidence(sources, rows) {
    const wordsInJob = tokens(rows.map(row => row.source + ' ' + row.target).join(' '));
    const output = [];
    let budget = 26000;
    const priority = source => ['file','attachment','drive'].includes(source.kind) ? 1 : source.kind === 'website' ? 3 : 2;
    const latestMail = sources.find(item => item.kind === 'assignment');
    const ranked = [...sources].sort((a,b) => (a === latestMail ? 0 : priority(a)) - (b === latestMail ? 0 : priority(b)));
    for (const source of ranked.slice(0, 20)) {
      const lines = source.text.split('\n').flatMap((line, index) => {
        if (!line.trim()) return [];
        const parts = line.match(/.{1,440}(?:\s|$)|.{1,440}/gu) || [];
        return parts.map(part => {
          const value = part.trim();
          const related = [...tokens(value)].filter(token => wordsInJob.has(token)).length;
          const rule = /\b(keep|avoid|never|always|use|translate|style guide|terminology|må ikke|brug|behold)\b/i.test(value);
          return {line: index + 1, text: value, rank: related + (rule && source.kind !== 'website' ? 4 : 0)};
        }).filter(part => part.text);
      });
      const quota = Math.min(budget, Math.max(1300, Math.floor(24000 / sources.length)));
      let remaining = quota;
      const passages = [];
      const best = lines.sort((a, b) => b.rank - a.rank || a.line - b.line).slice(0, 18);
      for (const {line, text} of best) {
        const size = JSON.stringify({line, text}).length + 1;
        if (size > remaining) continue;
        passages.push({line, text});
        remaining -= size;
      }
      if (passages.length) {
        const item = {id: source.id, title: source.title, kind: source.kind, passages};
        budget -= JSON.stringify(item).length + 1;
        if (budget < 0) break;
        output.push(item);
      }
    }
    return output;
  }

  root.CATReferences = {formats, maxFileBytes, cleanText, httpsUrl, sourceUrl, textLinks, readFile, evidence, captureDrop, droppedFiles};
})(globalThis);
