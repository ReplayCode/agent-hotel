// A small, safe Markdown renderer for agent reports: everything is escaped first, then a known set
// of formatting is turned back on (headings, lists, tables, code, quotes, bold/italic, links).
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Turns bare links in already-escaped text into clickable ones: https://x.y/z, github.com/settings/tokens,
// localhost:4747. Bare domains only count for common endings, so file names like server.js stay plain text.
const LINK_RE = /(?<![\w"'>\/.@=-])(https?:\/\/[^\s<`]+|(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|app|ai|co|gg|me|sh|xyz|info|edu|gov)(?![\w-])(?::\d+)?(?:\/[^\s<`]*)?|localhost:\d+(?:\/[^\s<`]*)?)/gi;
export function linkifyEscaped(html) {
  return html.replace(LINK_RE, (m) => {
    const tail = (m.match(/(?:[.,;:!?)\]*]|&quot;|&#39;|&gt;)+$/) || [''])[0];
    const url = m.slice(0, m.length - tail.length);
    if (!url) return m;
    const href = /^https?:\/\//i.test(url) ? url : (/^localhost/i.test(url) ? 'http://' : 'https://') + url;
    return `<a href="${href}" target="_blank" rel="noopener noreferrer">${url}</a>${tail}`;
  });
}
export const linkify = (text) => linkifyEscaped(esc(text));

function inline(text) {
  // code spans first, so nothing inside them gets formatted
  return String(text).split(/(`[^`\n]+`)/).map((part, i) => {
    if (i % 2) return `<code>${esc(part.slice(1, -1))}</code>`;
    return esc(part)
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/\*\*([^*]+?)\*\*/g, '<b>$1</b>')
      .replace(/__([^_]+?)__/g, '<b>$1</b>')
      .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)/g, '$1<i>$2</i>')
      .replace(/~~([^~]+?)~~/g, '<s>$1</s>')
      .split(/(<a [^>]*>.*?<\/a>)/g).map((x, j) => (j % 2 ? x : linkifyEscaped(x))).join('');
  }).join('');
}

const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const isTableSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());

function renderList(items) {
  let html = '';
  const stack = [];
  for (const it of items) {
    while (stack.length && it.indent < stack[stack.length - 1].indent) html += `</li></${stack.pop().type}>`;
    const top = stack[stack.length - 1];
    if (!top || it.indent > top.indent) { html += `<${it.type}>`; stack.push({ indent: it.indent, type: it.type }); }
    else if (top.type !== it.type) { html += `</li></${stack.pop().type}><${it.type}>`; stack.push({ indent: it.indent, type: it.type }); }
    else html += '</li>';
    html += `<li>${it.html}`;
  }
  while (stack.length) html += `</li></${stack.pop().type}>`;
  return html;
}

export function md(src) {
  const lines = String(src ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    // fenced code
    const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)/);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      i++;
      const lang = fence[2].toLowerCase();
      const runnable = /^(|bash|sh|shell|zsh|console|cmd|bat|batch|powershell|ps1?|pwsh)$/.test(lang) && body.some((l) => l.trim());
      const shell = /^(powershell|ps1?|pwsh)$/.test(lang) ? 'powershell' : lang ? 'native' : 'auto';
      out.push(`<pre class="md-code"${fence[2] ? ` data-lang="${esc(fence[2])}"` : ''}>${
        runnable ? `<button class="run-btn" data-shell="${shell}" title="Run this in the agent's project folder">▶ Run</button>` : ''}<code>${esc(body.join('\n'))}</code></pre>`);
      continue;
    }
    if (!line.trim()) { i++; continue; }
    // heading
    const h = line.match(/^\s*(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) { const n = Math.min(5, h[1].length + 1); out.push(`<h${n}>${inline(h[2])}</h${n}>`); i++; continue; }
    // rule
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
    // table
    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push(`<div class="md-table"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${
        rows.map((r) => `<tr>${head.map((_, k) => `<td>${inline(r[k] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    // quote
    if (/^\s*>/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      out.push(`<blockquote>${md(body.join('\n'))}</blockquote>`);
      continue;
    }
    // list (nesting by indentation)
    if (LIST_RE.test(line)) {
      const items = [];
      while (i < lines.length) {
        const m = lines[i].match(LIST_RE);
        if (!m) {
          // a wrapped, indented line continues the previous item
          if (lines[i].trim() && /^\s+/.test(lines[i]) && items.length) { items[items.length - 1].html += ' ' + inline(lines[i].trim()); i++; continue; }
          break;
        }
        const task = m[3].match(/^\[([ xX])\]\s+(.*)$/);
        items.push({
          indent: m[1].replace(/\t/g, '  ').length,
          type: /\d/.test(m[2]) ? 'ol' : 'ul',
          html: task ? `<span class="md-check${task[1] === ' ' ? '' : ' on'}">${task[1] === ' ' ? '☐' : '☑'}</span> ${inline(task[2])}` : inline(m[3]),
        });
        i++;
      }
      out.push(renderList(items));
      continue;
    }
    // paragraph
    const para = [];
    while (i < lines.length && lines[i].trim() && !LIST_RE.test(lines[i]) && !/^\s*(#{1,6}\s|```|~~~|>)/.test(lines[i])
      && !(lines[i].includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))) para.push(lines[i++]);
    out.push(`<p>${para.map(inline).join('<br>')}</p>`);
  }
  return out.join('\n');
}

// Colour a unified diff (git) line by line.
export function diffHTML(text) {
  return String(text || '').split('\n').map((l) => {
    const cls = l.startsWith('+++') || l.startsWith('---') || l.startsWith('diff ') || l.startsWith('index ') ? 'meta'
      : l.startsWith('@@') ? 'hunk' : l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : '';
    return `<span class="${cls}">${esc(l) || ' '}</span>`;
  }).join(''); // each line is a block, so no newlines between them
}

// An edit the agent made (old text -> new text), shown as a small diff.
export function hunkHTML(h) {
  const lines = [];
  if (h.kind === 'write') lines.push('<span class="hunk">@@ wrote the whole file @@</span>');
  if (h.old) for (const l of String(h.old).split('\n')) lines.push(`<span class="del">-${esc(l)}</span>`);
  if (h.new != null) for (const l of String(h.new).split('\n')) lines.push(`<span class="add">+${esc(l)}</span>`);
  return lines.join('');
}
