// Content script for NotebookLM Exporter — chat & studio export
// Adds an "Export" pill in the Chat panel header (left of NotebookLM's own
// tune/kebab icons), styled like NotebookLM's M3 tonal buttons, with a
// format menu: PDF, Markdown, DOCX, HTML, JSON, TXT, Screenshot.
// Labels follow the language chosen in the extension settings.

(function() {
  'use strict';

  let exportBtn = null;
  let exportLabel = null;
  let menu = null;
  let scope = 'chat'; // 'chat' | 'studio' | 'all'
  let observer = null;
  let debounceTimer = null;

  // Follows the LANGUAGE CHOSEN IN THE EXTENSION SETTINGS via NLMI18n,
  // falling back to the browser UI language.
  function t(key, subs) {
    if (window.NLMI18n) return window.NLMI18n.t(key, subs);
    try { return browser.i18n.getMessage(key, subs) || key; } catch (e) { return key; }
  }

  function getNotebookId() {
    const m = window.location.pathname.match(/\/notebook\/([a-f0-9-]+)/i);
    return m ? m[1] : null;
  }

  function notebookTitle() {
    const el = document.querySelector('.notebook-title, [class*="notebook-title"], h1');
    const raw = (el && el.textContent.trim()) ||
      document.title.replace(/\s*[-–|]\s*NotebookLM.*$/i, '').trim() ||
      'notebook';
    return raw.slice(0, 80);
  }

  function safeFilename(s) {
    return s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim()
      .replace(/ /g, '_').slice(0, 100) || 'export';
  }

  function stamp() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}`;
  }

  // ════════════════════════════════════════
  // EXTRACTION
  // ════════════════════════════════════════

  // Tags that must never survive into an exported document
  const FORBIDDEN_TAGS = 'script, style, svg, iframe, frame, frameset, object, embed, ' +
    'link, meta, base, form, input, textarea, select, button, video, audio, source, ' +
    'track, template, noscript, dialog, slot, canvas, applet, math';

  // Attributes kept per tag; everything else (on* handlers, style, data-*,
  // srcdoc, class, …) is stripped. Only http(s)/mailto URLs survive on <a>.
  const KEEP_ATTRS = { a: ['href'], td: ['colspan', 'rowspan'], th: ['colspan', 'rowspan'] };
  const SAFE_URL_RE = /^(https?:|mailto:)/i;

  // Deep-sanitize a detached clone: exported HTML is opened locally and in a
  // print window, so no active content, event handlers or javascript: URLs
  // may survive — even ones injected into the page by other extensions.
  function sanitizeTree(root) {
    root.querySelectorAll(FORBIDDEN_TAGS).forEach(n => n.remove());
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const el of nodes) {
      const keep = KEEP_ATTRS[el.tagName.toLowerCase()] || [];
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase();
        if (!keep.includes(name)) { el.removeAttribute(attr.name); continue; }
        if (name === 'href' && !SAFE_URL_RE.test(attr.value.trim())) {
          el.removeAttribute(attr.name);
        }
      }
    }
    return root;
  }

  // Clone a message node and strip UI chrome, keeping only content markup
  function cleanClone(el) {
    const c = el.cloneNode(true);
    c.querySelectorAll(
      'button, [role="button"], mat-icon, .mat-icon, ' +
      '[class*="actions"], [class*="toolbar"], [class*="feedback"], ' +
      '[class*="citation-chip"], [aria-hidden="true"]'
    ).forEach(n => n.remove());
    return sanitizeTree(c);
  }

  // Collect chat messages. NotebookLM's DOM shifts between releases, so
  // several selector generations are tried, most specific first.
  function collectChat() {
    const out = [];

    let nodes = document.querySelectorAll('chat-message');
    if (!nodes.length) nodes = document.querySelectorAll('[class*="chat-message"]');

    nodes.forEach(node => {
      const isUser =
        !!node.querySelector('.from-user-container, [class*="from-user"]') ||
        /(^|\s)from-user/.test(node.className || '');
      const contentEl =
        node.querySelector('.message-text-content, .to-user-message-card-content, ' +
          '[class*="message-content"], .paragraph, mat-card-content') || node;
      const clean = cleanClone(contentEl);
      const text = clean.textContent.replace(/\n{3,}/g, '\n\n').trim();
      if (!text) return;
      out.push({ role: isUser ? 'user' : 'assistant', el: clean, text });
    });

    return out;
  }

  // Collect studio items (notes). Same multi-generation selector approach.
  function collectStudio() {
    const out = [];
    const seen = new Set();
    const selectors = [
      'labs-tailwind-note', '.note-card', '[class*="note-card"]',
      '.notes-list [class*="note"]', 'mat-card[class*="note"]'
    ];
    for (const sel of selectors) {
      document.querySelectorAll(sel).forEach(node => {
        if ([...seen].some(s => s.contains(node) || node.contains(s))) return;
        const clean = cleanClone(node);
        const text = clean.textContent.replace(/\n{3,}/g, '\n\n').trim();
        if (!text || text.length < 2) return;
        seen.add(node);
        const titleEl = node.querySelector('[class*="title"], h1, h2, h3');
        out.push({
          title: titleEl ? titleEl.textContent.trim().slice(0, 200) : '',
          el: clean,
          text
        });
      });
      if (out.length) break;
    }
    return out;
  }

  function collect() {
    const data = { title: notebookTitle(), exportedAt: new Date().toISOString(), chat: [], studio: [] };
    if (scope === 'chat' || scope === 'all') data.chat = collectChat();
    if (scope === 'studio' || scope === 'all') data.studio = collectStudio();
    return data;
  }

  // ════════════════════════════════════════
  // HTML → MARKDOWN
  // ════════════════════════════════════════

  function htmlToMarkdown(root) {
    function esc(text) {
      return text.replace(/\s+/g, ' ');
    }

    function walk(node, ctx) {
      if (node.nodeType === Node.TEXT_NODE) return esc(node.textContent);
      if (node.nodeType !== Node.ELEMENT_NODE) return '';

      const tag = node.tagName.toLowerCase();
      const kids = () => [...node.childNodes].map(n => walk(n, ctx)).join('');

      switch (tag) {
        case 'br': return '\n';
        case 'hr': return '\n\n---\n\n';
        case 'strong': case 'b': { const s = kids().trim(); return s ? `**${s}**` : ''; }
        case 'em': case 'i': { const s = kids().trim(); return s ? `*${s}*` : ''; }
        case 'code':
          if (node.parentElement && node.parentElement.tagName.toLowerCase() === 'pre') return kids();
          return '`' + kids().trim() + '`';
        case 'pre': return '\n\n```\n' + node.textContent.replace(/\n$/, '') + '\n```\n\n';
        case 'a': {
          const href = node.getAttribute('href') || '';
          const s = kids().trim();
          return href && s ? `[${s}](${href})` : s;
        }
        case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6':
          return '\n\n' + '#'.repeat(+tag[1]) + ' ' + kids().trim() + '\n\n';
        case 'p': case 'div': case 'section': case 'article': {
          const s = kids();
          return s.trim() ? '\n\n' + s.trim() + '\n\n' : '';
        }
        case 'blockquote':
          return '\n\n' + kids().trim().split('\n').map(l => '> ' + l).join('\n') + '\n\n';
        case 'ul': case 'ol': {
          const ordered = tag === 'ol';
          let idx = 0;
          const items = [...node.children]
            .filter(li => li.tagName.toLowerCase() === 'li')
            .map(li => {
              idx += 1;
              const bullet = ordered ? `${idx}. ` : '- ';
              const inner = walk(li, { depth: (ctx.depth || 0) + 1 }).trim()
                .split('\n').map((l, i) => (i === 0 ? bullet + l : '  ' + l)).join('\n');
              return '  '.repeat(ctx.depth || 0) + inner;
            });
          return '\n\n' + items.join('\n') + '\n\n';
        }
        case 'li': return kids();
        case 'table': {
          const rows = [...node.querySelectorAll('tr')].map(tr =>
            [...tr.children].map(td => esc(td.textContent).trim()).join(' | ')
          );
          if (!rows.length) return '';
          const header = rows[0];
          const sep = header.split('|').map(() => '---').join(' | ');
          return '\n\n| ' + header + ' |\n| ' + sep + ' |' +
            rows.slice(1).map(r => '\n| ' + r + ' |').join('') + '\n\n';
        }
        default: return kids();
      }
    }

    return walk(root, { depth: 0 })
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  // ════════════════════════════════════════
  // FORMAT BUILDERS
  // ════════════════════════════════════════

  function roleName(role) {
    return role === 'user' ? t('export_you') : 'NotebookLM';
  }

  function buildTxt(data) {
    const parts = [`${data.title}`, `${new Date(data.exportedAt).toLocaleString()}`, ''];
    if (data.chat.length) {
      data.chat.forEach(m => {
        parts.push(`[${roleName(m.role)}]`, m.text, '');
      });
    }
    if (data.studio.length) {
      parts.push('═══ ' + t('export_studio') + ' ═══', '');
      data.studio.forEach(n => {
        if (n.title) parts.push(`── ${n.title} ──`);
        parts.push(n.text, '');
      });
    }
    return parts.join('\n');
  }

  function buildMarkdown(data) {
    const parts = [`# ${data.title}`, '', `> ${new Date(data.exportedAt).toLocaleString()}`, ''];
    data.chat.forEach(m => {
      parts.push(`### ${roleName(m.role)}`, '', htmlToMarkdown(m.el), '');
    });
    if (data.studio.length) {
      parts.push('---', '', `## ${t('export_studio')}`, '');
      data.studio.forEach(n => {
        if (n.title) parts.push(`### ${n.title}`, '');
        parts.push(htmlToMarkdown(n.el), '');
      });
    }
    return parts.join('\n');
  }

  function escXml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function buildHtml(data) {
    const msg = m => `
    <div class="msg ${m.role}">
      <div class="role">${escXml(roleName(m.role))}</div>
      <div class="body">${m.el.innerHTML}</div>
    </div>`;
    const note = n => `
    <div class="note">
      ${n.title ? `<div class="note-title">${escXml(n.title)}</div>` : ''}
      <div class="body">${n.el.innerHTML}</div>
    </div>`;

    const lang = (document.documentElement.lang || 'en').slice(0, 5);
    return `<!DOCTYPE html>
<html lang="${escXml(lang)}">
<head>
<meta charset="UTF-8">
<title>${escXml(data.title)}</title>
<style>
  body { font-family: 'Google Sans', Roboto, 'Segoe UI', sans-serif; max-width: 760px;
         margin: 0 auto; padding: 32px 20px; color: #1f1f1f; line-height: 1.6; }
  h1 { font-size: 24px; margin-bottom: 4px; }
  .meta { color: #575b5f; font-size: 13px; margin-bottom: 28px; }
  .msg { margin-bottom: 20px; border-radius: 14px; padding: 14px 18px; }
  .msg.user { background: #c2e7ff; margin-left: 15%; }
  .msg.assistant { background: #f0f4f9; margin-right: 15%; }
  .role { font-weight: 700; font-size: 12px; text-transform: uppercase;
          letter-spacing: .05em; color: #0b57d0; margin-bottom: 6px; }
  .msg.user .role { color: #001d35; }
  .note { border: 1px solid #e0e3e7; border-radius: 14px; padding: 14px 18px; margin-bottom: 16px; }
  .note-title { font-weight: 700; margin-bottom: 8px; }
  h2.section { margin-top: 36px; border-top: 2px solid #e0e3e7; padding-top: 20px; }
  pre { background: #f0f4f9; border-radius: 8px; padding: 12px; overflow-x: auto; }
  code { background: #f0f4f9; border-radius: 4px; padding: 1px 5px; }
  table { border-collapse: collapse; } td, th { border: 1px solid #cfd4da; padding: 6px 10px; }
  @media print { .msg.user { background: #e8f0fe; } body { padding: 0; } }
</style>
</head>
<body>
<h1>${escXml(data.title)}</h1>
<div class="meta">${escXml(new Date(data.exportedAt).toLocaleString())} · NotebookLM Exporter</div>
${data.chat.map(msg).join('\n')}
${data.studio.length ? `<h2 class="section">${escXml(t('export_studio'))}</h2>` : ''}
${data.studio.map(note).join('\n')}
</body>
</html>`;
  }

  function buildJson(data) {
    return JSON.stringify({
      title: data.title,
      exportedAt: data.exportedAt,
      url: location.href,
      chat: data.chat.map(m => ({ role: m.role, text: m.text, markdown: htmlToMarkdown(m.el) })),
      studio: data.studio.map(n => ({ title: n.title, text: n.text, markdown: htmlToMarkdown(n.el) }))
    }, null, 2);
  }

  // ── Minimal DOCX (real OOXML package via a tiny stored-zip writer) ──

  const CRC_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      tbl[n] = c >>> 0;
    }
    return tbl;
  })();

  function crc32(bytes) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  // Store-only ZIP (no compression) — valid for docx consumers
  function makeZip(files) {
    const enc = new TextEncoder();
    const chunks = [];
    const central = [];
    let offset = 0;

    const u16 = v => new Uint8Array([v & 0xFF, (v >> 8) & 0xFF]);
    const u32 = v => new Uint8Array([v & 0xFF, (v >> 8) & 0xFF, (v >> 16) & 0xFF, (v >> 24) & 0xFF]);

    for (const [name, content] of files) {
      const nameB = enc.encode(name);
      const dataB = typeof content === 'string' ? enc.encode(content) : content;
      const crc = crc32(dataB);

      const local = [
        u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(0), u16(0),
        u32(crc), u32(dataB.length), u32(dataB.length), u16(nameB.length), u16(0),
        nameB, dataB
      ];
      const localLen = local.reduce((s, a) => s + a.length, 0);

      central.push([
        u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(0), u16(0),
        u32(crc), u32(dataB.length), u32(dataB.length), u16(nameB.length),
        u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), nameB
      ]);

      chunks.push(...local);
      offset += localLen;
    }

    const centralStart = offset;
    let centralLen = 0;
    for (const rec of central) {
      chunks.push(...rec);
      centralLen += rec.reduce((s, a) => s + a.length, 0);
    }

    chunks.push(
      u32(0x06054b50), u16(0), u16(0), u16(central.length), u16(central.length),
      u32(centralLen), u32(centralStart), u16(0)
    );

    return new Blob(chunks, { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  }

  function docxParagraph(text, opts = {}) {
    const lines = String(text).split('\n');
    const runs = lines.map((line, i) =>
      (i > 0 ? '<w:r><w:br/></w:r>' : '') +
      `<w:r><w:rPr>${opts.bold ? '<w:b/>' : ''}${opts.color ? `<w:color w:val="${opts.color}"/>` : ''}` +
      `${opts.size ? `<w:sz w:val="${opts.size}"/>` : ''}</w:rPr><w:t xml:space="preserve">${escXml(line)}</w:t></w:r>`
    ).join('');
    return `<w:p>${runs}</w:p>`;
  }

  function buildDocx(data) {
    const body = [];
    body.push(docxParagraph(data.title, { bold: true, size: 40 }));
    body.push(docxParagraph(new Date(data.exportedAt).toLocaleString(), { color: '575B5F' }));
    body.push('<w:p/>');

    data.chat.forEach(m => {
      body.push(docxParagraph(roleName(m.role), { bold: true, color: m.role === 'user' ? '001D35' : '0B57D0' }));
      body.push(docxParagraph(m.text));
      body.push('<w:p/>');
    });

    if (data.studio.length) {
      body.push(docxParagraph(t('export_studio'), { bold: true, size: 32 }));
      data.studio.forEach(n => {
        if (n.title) body.push(docxParagraph(n.title, { bold: true }));
        body.push(docxParagraph(n.text));
        body.push('<w:p/>');
      });
    }

    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>${body.join('')}<w:sectPr/></w:body></w:document>`;

    const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

    const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

    return makeZip([
      ['[Content_Types].xml', contentTypes],
      ['_rels/.rels', rels],
      ['word/document.xml', documentXml]
    ]);
  }

  // ════════════════════════════════════════
  // DOWNLOAD / ACTIONS
  // ════════════════════════════════════════

  function download(filename, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.documentElement.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  function baseName(data) {
    return safeFilename(data.title) + '_' + stamp();
  }

  async function doExport(format) {
    const data = collect();
    if (!data.chat.length && !data.studio.length) {
      alert(t('export_empty'));
      return;
    }
    const name = baseName(data);

    switch (format) {
      case 'txt':
        download(name + '.txt', new Blob([buildTxt(data)], { type: 'text/plain;charset=utf-8' }));
        break;
      case 'md':
        download(name + '.md', new Blob([buildMarkdown(data)], { type: 'text/markdown;charset=utf-8' }));
        break;
      case 'html':
        download(name + '.html', new Blob([buildHtml(data)], { type: 'text/html;charset=utf-8' }));
        break;
      case 'json':
        download(name + '.json', new Blob([buildJson(data)], { type: 'application/json;charset=utf-8' }));
        break;
      case 'docx':
        download(name + '.docx', buildDocx(data));
        break;
      case 'pdf': {
        // Print-ready document → browser's "Save as PDF".
        // A blob: URL avoids document.write and keeps the window inert —
        // the sanitized markup contains no scripts to execute anyway.
        const blob = new Blob([buildHtml(data)], { type: 'text/html;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const win = window.open(url, '_blank');
        if (!win) { URL.revokeObjectURL(url); alert(t('export_popupBlocked')); return; }
        setTimeout(() => {
          try { win.focus(); win.print(); } catch (e) { /* window closed */ }
          URL.revokeObjectURL(url);
        }, 500);
        break;
      }
      case 'screenshot': {
        try {
          const resp = await browser.runtime.sendMessage({ cmd: 'capture-screenshot' });
          if (resp && resp.dataUrl) {
            const bin = atob(resp.dataUrl.split(',')[1]);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            download(name + '.png', new Blob([bytes], { type: 'image/png' }));
          } else {
            alert('Error: ' + ((resp && resp.error) || 'capture failed'));
          }
        } catch (e) {
          alert('Error: ' + e.message);
        }
        break;
      }
    }
    hideMenu();
  }

  // ════════════════════════════════════════
  // UI
  // ════════════════════════════════════════

  function isDarkPage() {
    try {
      const bg = getComputedStyle(document.body).backgroundColor;
      const m = bg.match(/(\d+),\s*(\d+),\s*(\d+)/);
      if (m) return (0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3]) < 128;
    } catch (e) {}
    return true;
  }

  function palette() {
    return isDarkPage()
      ? { btnBg: '#A8C7FA', btnBgHover: '#C2D7FB', btnFg: '#062E6F',
          menuBg: '#28292A', menuFg: '#E3E3E3', menuMuted: '#9AA0A6',
          hover: '#333438', line: 'rgba(255,255,255,0.10)',
          segActive: '#004A77', segActiveFg: '#C2E7FF' }
      : { btnBg: '#0B57D0', btnBgHover: '#0842A0', btnFg: '#FFFFFF',
          menuBg: '#FFFFFF', menuFg: '#1F1F1F', menuMuted: '#575B5F',
          hover: '#F0F4F9', line: 'rgba(0,0,0,0.10)',
          segActive: '#C2E7FF', segActiveFg: '#001D35' };
  }

  const EXPORT_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 15.575q-.2 0-.375-.062-.175-.063-.325-.213l-3.6-3.6 1.425-1.425 1.875 1.875V4h2v8.15l1.875-1.875L16.3 11.7l-3.6 3.6q-.15.15-.325.213-.175.062-.375.062ZM6 20q-.825 0-1.412-.587Q4 18.825 4 18v-3h2v3h12v-3h2v3q0 .825-.587 1.413Q18.825 20 18 20Z"/></svg>';

  // ── Positioning: anchor the pill in the Chat panel header, to the left
  //    of NotebookLM's own header icons (tune / kebab), like a native
  //    header action. The button stays position:fixed (outside Angular's
  //    DOM), only its coordinates are derived from the page.
  //
  //    Tier 1: the "tune" icon button in the chat header
  //    Tier 2: top-right corner of the chat panel
  //    Tier 3: bottom-right of the viewport (legacy fallback)
  let menuOpensDownward = false;

  let cachedAnchor = null;

  function findHeaderAnchor() {
    // Reuse the previously found anchor while it's still attached & visible —
    // NotebookLM mutates the DOM constantly (streaming answers), and scanning
    // every icon on each observer tick is the hottest path in this script.
    if (cachedAnchor && cachedAnchor.isConnected) {
      const r = cachedAnchor.getBoundingClientRect();
      if (r.width > 0 && r.top < window.innerHeight * 0.4) return cachedAnchor;
    }
    cachedAnchor = null;

    const icons = document.querySelectorAll('mat-icon, .mat-icon, .material-symbols-outlined, .google-symbols');
    for (const ic of icons) {
      const name = (ic.getAttribute('data-mat-icon-name') || ic.getAttribute('fonticon') || ic.textContent || '').trim();
      if (name === 'tune') {
        const btn = ic.closest('button') || ic;
        const r = btn.getBoundingClientRect();
        // Must be visible and in the upper part of the page (a header)
        if (r.width > 0 && r.top < window.innerHeight * 0.4) {
          cachedAnchor = btn;
          return btn;
        }
      }
    }
    return null;
  }

  function findChatPanel() {
    return document.querySelector('chat-panel, [class*="chat-panel"], [class*="chatPanel"]');
  }

  function positionButton() {
    if (!exportBtn) return;
    const BTN_H = 34;

    const anchor = findHeaderAnchor();
    if (anchor) {
      const r = anchor.getBoundingClientRect();
      exportBtn.style.top = Math.round(r.top + r.height / 2 - BTN_H / 2) + 'px';
      exportBtn.style.right = Math.round(window.innerWidth - r.left + 8) + 'px';
      exportBtn.style.bottom = 'auto';
      menuOpensDownward = true;
      return;
    }

    const chat = findChatPanel();
    if (chat) {
      const r = chat.getBoundingClientRect();
      if (r.width > 0) {
        exportBtn.style.top = Math.round(r.top + 12) + 'px';
        exportBtn.style.right = Math.round(window.innerWidth - r.right + 16) + 'px';
        exportBtn.style.bottom = 'auto';
        menuOpensDownward = true;
        return;
      }
    }

    // Legacy fallback
    exportBtn.style.top = 'auto';
    exportBtn.style.right = '24px';
    exportBtn.style.bottom = '24px';
    menuOpensDownward = false;
  }

  const FORMATS = [
    ['pdf', 'PDF'],
    ['md', 'Markdown'],
    ['docx', 'DOCX'],
    ['html', 'HTML'],
    ['json', 'JSON'],
    ['txt', 'TXT'],
    ['screenshot', null] // label from i18n
  ];

  function createButton() {
    document.querySelectorAll('#nlm-export-btn, #nlm-export-menu').forEach(el => {
      if (el !== exportBtn && el !== menu) el.remove();
    });
    if (exportBtn) return;

    exportBtn = document.createElement('button');
    exportBtn.id = 'nlm-export-btn';
    exportBtn.type = 'button';
    exportBtn.style.cssText = `
      display: none;
      position: fixed;
      bottom: auto;
      top: 12px;
      right: 24px;
      z-index: 2147483646;
      align-items: center;
      gap: 6px;
      height: 34px;
      border: none;
      border-radius: 100px;
      padding: 0 16px 0 12px;
      font-family: 'Google Sans', 'Google Sans Text', Roboto, sans-serif;
      font-size: 13px;
      font-weight: 500;
      letter-spacing: 0.1px;
      cursor: pointer;
      transition: background .15s, box-shadow .15s;
      white-space: nowrap;
      line-height: 1;
    `;

    const icon = document.createElement('span');
    icon.style.cssText = 'display:flex;align-items:center;';
    icon.appendChild(new DOMParser().parseFromString(EXPORT_SVG, 'image/svg+xml').documentElement);
    exportLabel = document.createElement('span');
    exportLabel.textContent = t('export_button');
    exportBtn.append(icon, exportLabel);

    exportBtn.addEventListener('mouseenter', () => { exportBtn.style.background = palette().btnBgHover; });
    exportBtn.addEventListener('mouseleave', () => { exportBtn.style.background = palette().btnBg; });
    exportBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(); });

    applyButtonPalette();
    document.documentElement.appendChild(exportBtn);

    document.addEventListener('click', (e) => {
      if (!menu) return;
      // composedPath() reflects the DOM at dispatch time, so this stays
      // correct even if NotebookLM re-renders nodes mid-click.
      const path = e.composedPath ? e.composedPath() : [e.target];
      const inside = path.some(el =>
        el && el.id && (el.id === 'nlm-export-menu' || el.id === 'nlm-export-btn'));
      if (!inside) hideMenu();
    });
  }

  function applyButtonPalette() {
    if (!exportBtn) return;
    const p = palette();
    exportBtn.style.background = p.btnBg;
    exportBtn.style.color = p.btnFg;
  }

  function buildMenu() {
    if (menu) menu.remove();
    const p = palette();

    menu = document.createElement('div');
    menu.id = 'nlm-export-menu';
    menu.style.cssText = `
      position: fixed;
      z-index: 2147483647;
      width: 218px;
      background: ${p.menuBg};
      color: ${p.menuFg};
      border: 1px solid ${p.line};
      border-radius: 16px;
      padding: 6px;
      font-family: 'Google Sans', 'Google Sans Text', Roboto, sans-serif;
      box-shadow: 0 4px 8px rgba(0,0,0,0.25), 0 12px 32px rgba(0,0,0,0.35);
    `;

    // Scope segmented control: Chat | Studio | All.
    // Switching updates styles IN PLACE — the menu is never rebuilt on a
    // tab click. Rebuilding used to destroy the DOM node under the pointer,
    // which made the menu vanish (the fresh node had no coordinates) and
    // broke click hit-testing.
    const seg = document.createElement('div');
    seg.style.cssText = `display:flex; gap:0; background:${p.hover}; border-radius:100px; padding:2px; margin:2px 2px 6px; pointer-events:auto;`;
    const segButtons = [];

    function styleSegButton(b) {
      const active = scope === b.dataset.scope;
      b.style.cssText = `flex:1; min-width:0; border:none; cursor:pointer; border-radius:100px;
        padding:7px 2px; position:relative; z-index:1; pointer-events:auto; touch-action:manipulation;
        font-family:inherit; font-size:11.5px; font-weight:${active ? 700 : 500};
        background:${active ? p.segActive : 'transparent'};
        color:${active ? p.segActiveFg : p.menuMuted};`;
    }

    [['chat', t('export_chat')], ['studio', t('export_studio')], ['all', t('export_all')]].forEach(([val, lbl]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = lbl;
      b.dataset.scope = val;
      styleSegButton(b);
      b.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        scope = val;
        segButtons.forEach(styleSegButton); // restyle in place, menu stays open
      });
      segButtons.push(b);
      seg.appendChild(b);
    });
    menu.appendChild(seg);

    FORMATS.forEach(([fmt, lbl]) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.style.cssText = `
        display:flex; align-items:center; width:100%; gap:10px;
        border:none; background:none; cursor:pointer; text-align:left;
        border-radius:10px; padding:8px 10px; color:${p.menuFg};
        font-family:inherit; font-size:13px;`;
      const name = document.createElement('span');
      name.textContent = lbl || t('export_screenshot');
      name.style.flex = '1';
      const ext = document.createElement('span');
      ext.textContent = fmt === 'screenshot' ? '.png' : '.' + fmt;
      ext.style.cssText = `color:${p.menuMuted}; font-size:11px;`;
      if (fmt === 'pdf') ext.textContent = t('export_print');
      item.append(name, ext);
      item.addEventListener('mouseenter', () => { item.style.background = p.hover; });
      item.addEventListener('mouseleave', () => { item.style.background = 'none'; });
      item.addEventListener('click', (e) => { e.stopPropagation(); doExport(fmt); });
      menu.appendChild(item);
    });

    menu.style.display = 'none';
    document.documentElement.appendChild(menu);
  }

  function positionMenu() {
    if (!menu || !exportBtn) return;
    const r = exportBtn.getBoundingClientRect();
    menu.style.right = Math.round(window.innerWidth - r.right) + 'px';
    if (menuOpensDownward) {
      menu.style.top = Math.round(r.bottom + 8) + 'px';
      menu.style.bottom = 'auto';
    } else {
      menu.style.top = 'auto';
      menu.style.bottom = Math.round(window.innerHeight - r.top + 8) + 'px';
    }
  }

  function toggleMenu() {
    if (!menu || !menu.isConnected) buildMenu();
    const opening = menu.style.display === 'none';
    if (opening) positionMenu();
    menu.style.display = opening ? 'block' : 'none';
  }
  function hideMenu() {
    if (menu) menu.style.display = 'none';
  }

  function updateVisibility() {
    if (!exportBtn) return;
    const show = !!getNotebookId();
    exportBtn.style.display = show ? 'flex' : 'none';
    if (!show) hideMenu();
    if (show) positionButton();
    applyButtonPalette();
    if (menu && menu.style.display === 'block') positionMenu();
  }

  function scheduleUpdate() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(updateVisibility, 200);
  }

  function startObserver() {
    if (observer) return;
    observer = new MutationObserver(scheduleUpdate);
    observer.observe(document.body, { childList: true, subtree: true });
  }

  function init() {
    createButton();
    startObserver();
    setTimeout(updateVisibility, 500);
    window.addEventListener('popstate', scheduleUpdate);
    window.addEventListener('resize', scheduleUpdate);

    // Re-label live when the language is changed in the extension settings
    if (window.NLMI18n) {
      window.NLMI18n.onChange(() => {
        if (exportLabel) exportLabel.textContent = t('export_button');
        if (menu) { const wasOpen = menu.style.display === 'block'; buildMenu(); if (wasOpen) { positionMenu(); menu.style.display = 'block'; } }
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
