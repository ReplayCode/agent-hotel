import { World, logEntry } from './world.js';
import { BUF_W, BUF_H } from './room.js';
import { getSprite, FOOT_X } from './avatar.js';
import { md, diffHTML, hunkHTML, linkify } from './md.js';
import { FrontDesk } from './frontdesk.js';

const world = new World();
window.hotel = world; // handy for poking around in devtools

const $ = (id) => document.getElementById(id);
const canvas = $('view');
const ctx = canvas.getContext('2d');
let S = 2, offX = 0, offY = 0, dpr = 1;

const TOP = 44, BOTTOM = 56;
const view = { zoom: 1, panX: 0, panY: 0 }; // user zoom (mouse wheel) and pan (drag)
function layout() {
  dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(innerWidth * dpr);
  canvas.height = Math.round(innerHeight * dpr);
  canvas.style.width = innerWidth + 'px';
  canvas.style.height = innerHeight + 'px';
  const panelW = $('panel').hidden ? 0 : 350;
  const availW = innerWidth - panelW - 20, availH = innerHeight - TOP - BOTTOM - 40;
  // Work out the scale in *device* pixels and keep it a whole number, so every art pixel is the
  // same size on screen (also on 125% / 150% Windows display scaling).
  const fitDev = Math.min(availW / BUF_W, availH / BUF_H) * dpr;
  let devS = (fitDev >= 1 ? Math.floor(fitDev) : fitDev) * view.zoom;
  devS = devS >= 1 ? Math.max(1, Math.round(devS)) : devS;
  S = devS / dpr;
  const snap = (v) => Math.round(v * dpr) / dpr;
  offX = snap((availW - BUF_W * S) / 2 + 10 + view.panX);
  offY = snap(TOP + 40 + (availH - BUF_H * S) / 2 + view.panY);
}
window.hotelView = (z, px = 0, py = 0) => { view.zoom = z; view.panX = px; view.panY = py; layout(); };
addEventListener('resize', layout);
layout();

// ------------------------------------------------------------ speech bubbles
const TONES_LIGHT = {
  say: ['#ffffff', '#1b1b1b'], chat: ['#ffffff', '#1b1b1b'], user: ['#d9ecff', '#123a66'],
  alert: ['#fff1a8', '#5c4500'], warn: ['#ffd9d6', '#7a1d14'], done: ['#d9f7e2', '#145c2d'],
};
const TONES_DARK = {
  say: ['#1e252e', '#e6ecf2'], chat: ['#1e252e', '#e6ecf2'], user: ['#14304d', '#cfe6ff'],
  alert: ['#43360c', '#ffe7a3'], warn: ['#4a1f1c', '#ffd0cb'], done: ['#163a25', '#c9f5d8'],
};
let dark = false;
let TONES = TONES_LIGHT;
let backdrop = null;
function applyTheme() {
  document.body.classList.toggle('dark', dark);
  TONES = dark ? TONES_DARK : TONES_LIGHT;
  $('theme-btn').textContent = dark ? '☀️' : '🌙';
  backdrop = null;
}
{
  const saved = localStorage.getItem('hotel.theme');
  dark = saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  applyTheme();
}
// ---- custom text colors (yours vs the agents'), remembered in this browser
let textColors = {};
try { textColors = JSON.parse(localStorage.getItem('hotel.textColors') || '{}') || {}; } catch { textColors = {}; }
const HEX = /^#[0-9a-f]{6}$/i;
function applyTextColors() {
  const root = document.body.style; // on <body>, so it beats the body.dark theme variables
  for (const k of Object.keys(textColors)) if (!HEX.test(textColors[k])) delete textColors[k];
  const set = (name, v) => (v ? root.setProperty(name, v) : root.removeProperty(name));
  set('--c-user', textColors.user); set('--c-reply', textColors.agent); set('--c-agent', textColors.agent);
  $('color-user').value = textColors.user || (dark ? '#cfe6ff' : '#123a66');
  $('color-agent').value = textColors.agent || (dark ? '#e6ecf2' : '#1b1b1b');
  localStorage.setItem('hotel.textColors', JSON.stringify(textColors));
}
for (const [id, key] of [['color-user', 'user'], ['color-agent', 'agent']]) {
  $(id).oninput = () => { textColors[key] = $(id).value; applyTextColors(); };
}
$('colors-reset').onclick = () => { textColors = {}; applyTextColors(); };
$('colors-btn').onclick = (e) => { e.stopPropagation(); $('colors-pop').hidden = !$('colors-pop').hidden; };
document.addEventListener('click', (e) => { if (!e.target.closest('#colors-wrap')) $('colors-pop').hidden = true; });
$('theme-btn').onclick = () => { dark = !dark; localStorage.setItem('hotel.theme', dark ? 'dark' : 'light'); applyTheme(); applyTextColors(); };
applyTextColors();
addEventListener('resize', () => { backdrop = null; });
function paintBackdrop() {
  if (!backdrop) {
    const g = ctx.createRadialGradient(innerWidth / 2, innerHeight * 0.45, 50, innerWidth / 2, innerHeight * 0.5, Math.max(innerWidth, innerHeight) * 0.75);
    if (dark) { g.addColorStop(0, '#1d2a3a'); g.addColorStop(1, '#06090d'); }
    else { g.addColorStop(0, '#8fb3cc'); g.addColorStop(1, '#3f5b72'); }
    backdrop = g;
  }
  ctx.fillStyle = backdrop;
  ctx.fillRect(0, 0, innerWidth, innerHeight);
}
// Word-wrap with a narrower first line (it shares the row with the speaker's name).
function wrap(text, firstW, restW, maxLines) {
  // break up anything too wide for a line (long paths, URLs) so it can't run past the bubble
  const words = [];
  for (const w of text.split(/\s+/).filter(Boolean)) {
    if (ctx.measureText(w).width <= firstW) { words.push(w); continue; }
    let cur = '';
    for (const ch of w) {
      if (cur && ctx.measureText(cur + ch).width > firstW) { words.push(cur); cur = ''; }
      cur += ch;
    }
    if (cur) words.push(cur);
  }
  const lines = [];
  let cur = '', i = 0;
  const width = () => (lines.length ? restW : firstW);
  for (; i < words.length; i++) {
    const t = cur ? cur + ' ' + words[i] : words[i];
    if (ctx.measureText(t).width > width() && cur) {
      lines.push(cur); cur = words[i];
      if (lines.length === maxLines) break;
    } else cur = t;
  }
  if (lines.length < maxLines && cur) { lines.push(cur); i = words.length; }
  if (i < words.length) {
    let lastL = lines[lines.length - 1];
    const w = lines.length === 1 ? firstW : restW;
    while (lastL && ctx.measureText(lastL + '…').width > w) lastL = lastL.slice(0, -1);
    lines[lines.length - 1] = lastL + '…';
  }
  // a single overlong word on the first line
  if (lines[0] && ctx.measureText(lines[0]).width > firstW) {
    let l = lines[0];
    while (l && ctx.measureText(l + '…').width > firstW) l = l.slice(0, -1);
    lines[0] = l + '…';
  }
  return lines;
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

const LH = 15, MAX_W = 250;
function measureBubble(a, b) {
  const name = b.tone === 'user' ? 'You' : a.name;
  ctx.font = 'bold 12px Verdana';
  const nameW = ctx.measureText(name + ': ').width;
  ctx.font = '12px Verdana';
  const lines = wrap(b.text, MAX_W - 16 - nameW, MAX_W - 16, 3);
  const w = Math.min(MAX_W, Math.max(nameW + ctx.measureText(lines[0] || '').width, ...lines.slice(1).map((l) => ctx.measureText(l).width))) + 16;
  return { name, nameW, lines, w: Math.ceil(w), h: lines.length * LH + 8 };
}

// Draw one bubble at (x,y). The tail points at the speaker; a leader line if the bubble was pushed away.
function drawBubble(a, b, m, x, y, cx, headY, tail) {
  let [bg, fg] = TONES[b.tone] || TONES.say;
  if (b.tone === 'user' && textColors.user) fg = textColors.user;
  else if ((b.tone === 'say' || b.tone === 'chat' || !b.tone) && textColors.agent) fg = textColors.agent;
  const { w, h } = m;
  const fadeIn = Math.min(1, b.age * 6), fadeOut = Math.min(1, (b.life - b.age) / 1.2);
  ctx.globalAlpha = Math.max(0, Math.min(fadeIn, fadeOut)) * a.alpha;
  const tx = Math.max(x + 10, Math.min(x + w - 10, cx));
  if (tail && headY - (y + h) > 24) {
    ctx.strokeStyle = 'rgba(255,255,255,.55)'; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(tx, y + h + 4); ctx.lineTo(cx, headY - 8); ctx.stroke(); ctx.setLineDash([]);
  }
  ctx.fillStyle = 'rgba(0,0,0,.35)'; roundRect(x + 2, y + 3, w, h, 7); ctx.fill();
  ctx.fillStyle = bg; ctx.strokeStyle = dark ? '#000' : '#111'; ctx.lineWidth = 1.5;
  roundRect(x, y, w, h, 7); ctx.fill(); ctx.stroke();
  if (tail) {
    ctx.beginPath(); ctx.moveTo(tx - 5, y + h - 1); ctx.lineTo(tx, y + h + 6); ctx.lineTo(tx + 5, y + h - 1); ctx.closePath();
    ctx.fillStyle = bg; ctx.fill();
    ctx.beginPath(); ctx.moveTo(tx - 5, y + h); ctx.lineTo(tx, y + h + 6); ctx.lineTo(tx + 5, y + h); ctx.stroke();
  }
  ctx.fillStyle = fg;
  ctx.textBaseline = 'top';
  ctx.font = 'bold 12px Verdana'; ctx.fillText(m.name + ':', x + 8, y + 5);
  ctx.font = '12px Verdana';
  m.lines.forEach((l, i) => ctx.fillText(l, x + 8 + (i === 0 ? m.nameW : 0), y + 5 + i * LH));
  ctx.globalAlpha = 1;
}

// Lay out every agent's bubbles so they never overlap: front-most speakers keep the spot above
// their head, others get pushed upward.
function drawAllBubbles(agents) {
  const placed = [];
  const hits = (x, y, w, h) => placed.find((r) => x < r.x + r.w + 4 && x + w + 4 > r.x && y < r.y + r.h + 6 && y + h + 6 > r.y);
  const order = agents.filter((a) => a.bubbles.length).sort((p, q) => (q.x + q.y) - (p.x + p.y));
  const jobs = [];
  for (const a of order) {
    const cx = offX + (a.screen[0] + FOOT_X) * S;
    const headY = offY + a.screen[1] * S;
    let bottom = headY - Math.max(18, 9 * S);
    for (let i = a.bubbles.length - 1; i >= 0; i--) {
      const b = a.bubbles[i];
      const m = measureBubble(a, b);
      const x = Math.max(6, Math.min(innerWidth - m.w - 6, Math.round(cx - m.w / 2)));
      let y = Math.round(bottom - m.h);
      for (let r = hits(x, y, m.w, m.h), n = 0; r && n < 40; r = hits(x, y, m.w, m.h), n++) y = r.y - m.h - 8;
      placed.push({ x, y, w: m.w, h: m.h });
      jobs.push([a, b, m, x, y, cx, headY, i === a.bubbles.length - 1]);
      bottom = y - 8;
    }
  }
  for (const j of jobs.reverse()) drawBubble(...j);
}

function drawNameTag(a, cx, y) {
  ctx.font = 'bold 11px Verdana';
  const label = a.name + (a.project && !a.sub ? ` · ${a.project}` : '');
  const w = ctx.measureText(label).width + 12;
  ctx.fillStyle = 'rgba(15,20,28,.85)'; roundRect(Math.round(cx - w / 2), y, w, 18, 5); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.textBaseline = 'top'; ctx.fillText(label, Math.round(cx - w / 2) + 6, y + 3);
}

// ------------------------------------------------------------ main loop
let last = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  world.update(dt);
  world.render(now);

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = false;
  paintBackdrop();
  ctx.drawImage(world.buf, offX, offY, BUF_W * S, BUF_H * S);

  const agents = world.list().filter((a) => a.screen).sort((p, q) => (p.x + p.y) - (q.x + q.y));
  for (const a of agents) {
    const cx = offX + (a.screen[0] + FOOT_X) * S;
    const headY = offY + (a.screen[1] + (a.pose === 'sit' || a.pose === 'type' ? 5 : 2)) * S;
    if (a.icon && a.alpha > 0.5) {
      const bob = Math.sin(now / 300 + a.anim) * 2;
      ctx.font = `${Math.round(Math.max(14, 8 * S))}px "Segoe UI Emoji", "Apple Color Emoji", sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillText(a.waiting ? '❗' : a.icon, cx, headY - 2 + bob);
      ctx.textAlign = 'left';
    }
    if (a === world.hover || a === world.selected) drawNameTag(a, cx, offY + (a.screen[1] + 37) * S + 2);
  }
  drawAllBubbles(agents);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ------------------------------------------------------------ mouse
function toBuf(e) { return [(e.clientX - offX) / S, (e.clientY - offY) / S]; }
let drag = null;
canvas.addEventListener('mousedown', (e) => { drag = { x: e.clientX, y: e.clientY, px: view.panX, py: view.panY, moved: false }; });
addEventListener('mouseup', () => { setTimeout(() => { drag = null; }, 0); });
canvas.addEventListener('mousemove', (e) => {
  if (drag && (e.buttons & 1)) {
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
    if (drag.moved) { view.panX = drag.px + dx; view.panY = drag.py + dy; layout(); canvas.style.cursor = 'grabbing'; return; }
  }
  canvas.style.cursor = '';
  world.hover = world.pick(...toBuf(e));
  canvas.classList.toggle('pointer', !!world.hover);
});
canvas.addEventListener('click', (e) => {
  if (drag && drag.moved) return;
  select(world.pick(...toBuf(e)));
});
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const [bx, by] = toBuf(e);
  const z = Math.max(0.5, Math.min(4, view.zoom * (e.deltaY < 0 ? 1.25 : 0.8)));
  view.zoom = z;
  layout();
  // keep the point under the cursor in place
  view.panX += e.clientX - (offX + bx * S);
  view.panY += e.clientY - (offY + by * S);
  layout();
}, { passive: false });
canvas.addEventListener('dblclick', () => { view.zoom = 1; view.panX = 0; view.panY = 0; layout(); });

// ------------------------------------------------------------ side panel
function select(a) {
  world.selected = a;
  $('panel').hidden = !a;
  layout();
  renderPanel(true);
  renderRoster();
}
$('p-close').onclick = () => select(null);

const fmtTime = (ts) => new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
function statusText(a) {
  if (a.mode === 'leaving') return 'Checking out…';
  if (a.waiting) return '❗ Waiting for you';
  if (a.busyHosted || a.mode === 'busy') return '💭 Working';
  if (Date.now() - a.lastEvent > 20 * 60 * 1000) return '💤 Napping (quiet for a while)';
  return '☕ Idle';
}

let panelAgent = null, panelLogLen = -1, panelLogLast = null, chatMode = '';
const expanded = new WeakSet(); // log lines you've clicked open
let logDetail = localStorage.getItem('hotel.logDetail') === '1'; // Details switch: show every full command
function paintLogSwitch() { $('log-detail').textContent = logDetail ? 'Show simple' : 'Show details'; }
$('log-detail').onclick = () => { logDetail = !logDetail; localStorage.setItem('hotel.logDetail', logDetail ? '1' : '0'); paintLogSwitch(); panelLogLen = -1; renderPanel(false); };
paintLogSwitch();
function renderPanel(force) {
  const a = world.selected;
  if (!a) { panelAgent = null; return; }
  if (force || panelAgent !== a) { panelAgent = a; panelLogLen = -1; chatMode = ''; actionsSig = ''; }
  $('p-name').textContent = a.name;
  $('p-motto').textContent = `“${a.persona.motto}”`;
  const tags = [];
  if (a.project) tags.push(`<span class="tag" title="${esc(a.cwd)}">📁 ${esc(a.project)}</span>`);
  tags.push(a.sub ? `<span class="tag">🤝 ${esc(a.agentType || 'helper')}</span>`
    : a.hosted ? '<span class="tag hosted">💬 Hotel session</span>'
    : a.linked ? '<span class="tag linked">🖥️💬 Terminal · chat on</span>' : '<span class="tag">🖥️ Terminal session</span>');
  tags.push(`<span class="tag" title="${esc(a.sid)}">#${esc(a.sid.slice(0, 8))}</span>`);
  $('p-tags').innerHTML = tags.join('');
  $('p-status').textContent = statusText(a);

  const subs = world.list().filter((s) => s.parent === a);
  const subsEl = $('p-subs');
  subsEl.innerHTML = '';
  if (a.parent) subsEl.append(chip(a.parent, 'Boss: '));
  if (subs.length) { const l = document.createElement('div'); l.textContent = 'Helpers:'; subsEl.append(l); subs.forEach((s) => subsEl.append(chip(s))); }

  if (a.log.length !== panelLogLen || a.log[a.log.length - 1] !== panelLogLast) {
    panelLogLen = a.log.length;
    panelLogLast = a.log[a.log.length - 1];
    const ul = $('p-log');
    const shown = a.log.slice(-120);
    ul.innerHTML = shown.map((l, i) => {
      const long = l.kind === 'say' && (l.text.length > 160 || l.text.includes('\n'));
      const open = l.full && (logDetail || expanded.has(l));
      return `<li class="${l.kind}${long ? ' long' : ''}${l.full ? ' expandable' : ''}${open ? ' open' : ''}" data-i="${i}"${
        l.full ? ` title="${open ? 'Click to shorten' : 'Click to see the whole command'}"` : ''}><time>${fmtTime(l.ts)}</time>${l.icon ? l.icon + ' ' : ''}${
        long ? '<button class="open-report" title="Open as a formatted report">📋 Open</button>' : ''}${
        open ? `<code class="full-cmd">${esc(l.full)}</code>` : linkify(l.text)}</li>`;
    }).reverse().join('') || '<li>Nothing yet.</li>';
    ul.onclick = (e) => {
      if (e.target.closest('a')) return; // let links open without expanding the row
      const li = e.target.closest('li');
      const l = li && shown[Number(li.dataset.i)];
      if (!l) return;
      if (e.target.closest('.open-report')) { openReport(a, l.text, { ts: l.ts }); return; }
      if (l.full && !window.getSelection().toString()) { // don't toggle while you're selecting text to copy
        if (expanded.has(l)) expanded.delete(l); else expanded.add(l);
        panelLogLen = -1;
        renderPanel(false);
      }
    };
  }

  const mode = a.sub ? 'sub' : a.hosted ? 'hosted:' + (a.busyHosted ? 'busy' : 'idle') : a.linked ? 'linked' : 'terminal';
  if (mode !== chatMode) {
    chatMode = mode;
    permSig = '';
    const el = $('p-chat');
    const draft = $('chat-text') ? $('chat-text').value : '';
    if (a.sub) {
      el.innerHTML = `<div class="note">${esc(a.name)} is a helper working for ${esc(a.parent?.name || 'another agent')}. Helpers report back to their boss, not to you.</div>`;
    } else if (a.hosted || a.linked) {
      const where = a.hosted ? '' : '<div class="hint" style="margin:0">Messages go straight into this session in your terminal.</div>';
      el.innerHTML = `<div id="perm-box"></div>${where}
        <textarea id="chat-text" rows="3" placeholder="Say something to ${esc(a.name)}… (Enter to send; start with ! to run a shell command)"></textarea>
        <pre id="shell-out" class="shell-out" hidden></pre>
        <div class="row">${a.hosted && a.busyHosted ? '<button class="hb-btn danger small" id="chat-stop">Stop</button>' : ''}
        <button class="hb-btn small" id="chat-leave">${a.hosted ? 'Check out' : 'Remove from room'}</button>
        <button class="hb-btn primary small" id="chat-send">Send</button></div>`;
      $('chat-text').value = draft;
      const send = async () => {
        const t = $('chat-text'); const text = t.value.trim(); if (!text) return;
        t.value = '';
        const r = await api(`/api/session/${a.sid}/message`, { text });
        if (r.error) { toast(r.error); t.value = text; }
        else if (r.shell) {
          const box = $('shell-out');
          box.hidden = false;
          box.textContent = `$ ${text.slice(1).trim()}
${r.output || '(no output)'}
` +
            (r.timedOut ? '[timed out after 60s]' : r.code ? `[exit code ${r.code}]` : '');
        }
      };
      $('chat-send').onclick = send;
      $('chat-text').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
      if ($('chat-stop')) $('chat-stop').onclick = () => api(`/api/session/${a.sid}/stop`, {});
      $('chat-leave').onclick = () => api(`/api/dismiss/${a.sid}`, {});
    } else {
      el.innerHTML = `<div class="note">This session runs in your terminal and isn't connected for chat, so the hotel can only watch it.
        To talk to a session from here, start Claude Code with:<br><code>${esc(CHANNEL_CMD)}</code>
        <div class="row" style="margin-top:6px"><button class="hb-btn small" id="copy-cmd">Copy command</button></div></div>
        <div class="row"><button class="hb-btn small" id="chat-leave">Remove from room</button></div>`;
      $('copy-cmd').onclick = () => navigator.clipboard.writeText(CHANNEL_CMD).then(() => toast('Copied. Paste it in a terminal in your project folder.'));
      $('chat-leave').onclick = () => api(`/api/dismiss/${a.sid}`, {});
    }
  }
  renderPerms(a);
  renderCtx(a);
  renderActions(a);
  drawPreview(a);
}

// Buttons under the context box (changed files, ask for a summary) and the "always allow" rules.
const SUMMARY_PROMPT = 'Please give me a summary of the work you just did: what you changed (files and why), anything left to do or to watch out for, and how I can check it. Format it in Markdown with short headings and bullet points.';
let actionsSig = '';
function renderActions(a) {
  const el = $('p-actions');
  const canChat = !a.sub && (a.hosted || a.linked);
  const sig = [a.sid, a.sub, a.changeCount, canChat, a.summaryPending, (a.allow || []).join('|')].join('/');
  if (sig === actionsSig) return;
  actionsSig = sig;
  if (a.sub) { el.innerHTML = ''; return; }
  const n = a.changeCount || 0;
  el.innerHTML = `<div class="row">
      <button class="hb-btn small" id="act-changes" ${n ? '' : 'disabled'} title="Files this session edited">📝 ${n ? `${n} file${n === 1 ? '' : 's'} changed` : 'No changes yet'}</button>
      ${canChat ? `<button class="hb-btn small" id="act-summary" ${a.summaryPending ? 'disabled' : ''} title="Ask for a recap of the work, shown as a report">📋 ${a.summaryPending ? 'Summary coming…' : 'Ask for summary'}</button>` : ''}
    </div>
    ${(a.allow || []).length ? `<div class="allow-list"><span title="Approved automatically for this session">⚡ Always allowed:</span>${
      a.allow.map((r) => `<span class="allow-rule">${esc(r)}<button data-rule="${esc(r)}" title="Stop allowing this automatically">✕</button></span>`).join('')}</div>` : ''}`;
  if ($('act-changes')) $('act-changes').onclick = () => openChanges(a);
  if ($('act-summary')) $('act-summary').onclick = async () => {
    a.summaryPending = true;
    renderActions(a);
    const r = await api(`/api/session/${a.sid}/message`, { text: SUMMARY_PROMPT });
    if (r.error) { a.summaryPending = false; toast(r.error); renderActions(a); }
  };
  el.querySelectorAll('.allow-rule button').forEach((b) => {
    b.onclick = () => api(`/api/session/${a.sid}/allow`, { remove: b.dataset.rule });
  });
}

// ------------------------------------------------------------ report window (summaries + changed files)
let reportCtx = null; // { a, text }
function openReport(a, text, opts = {}) {
  reportCtx = { a, text };
  $('r-title').textContent = opts.title || `📋 Report from ${a.name}`;
  fillLetterhead(a, opts.ts || Date.now(), 'REPORT');
  $('r-body').className = 'r-body md';
  $('r-body').innerHTML = md(text);
  $('r-body').classList.toggle('can-run', !!a.sid);
  $('r-body').scrollTop = 0;
  $('r-copy').hidden = false;
  $('r-back').hidden = true;
  const n = a.changeCount || 0;
  $('r-changes').hidden = !n;
  $('r-changes').textContent = `📝 ${n} file${n === 1 ? '' : 's'} changed`;
  $('report').hidden = false;
}
function fillLetterhead(a, ts, stamp) {
  const c = $('r-face'), g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  g.clearRect(0, 0, c.width, c.height);
  const spr = getSprite(a, 0, 'stand', 0);
  g.drawImage(spr, 0, 0, spr.width * 2, spr.height * 2);
  $('r-name').textContent = a.name;
  const bits = [a.project && `📁 ${a.project}`, new Date(ts).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })];
  if (a.cost && a.cost.usd) bits.push(`💰 ${fmtUsd(a.cost.usd)}`);
  $('r-meta').textContent = bits.filter(Boolean).join(' · ');
  $('r-stamp').textContent = stamp;
}
async function openChanges(a) {
  const back = reportCtx && reportCtx.a === a && !$('report').hidden && $('r-body').classList.contains('md');
  $('r-title').textContent = `📝 What ${a.name} changed`;
  fillLetterhead(a, Date.now(), 'CHANGES');
  $('r-body').className = 'r-body';
  $('r-body').innerHTML = '<p class="r-loading">Fetching the paperwork…</p>';
  $('r-copy').hidden = true;
  $('r-changes').hidden = true;
  $('r-back').hidden = !back;
  $('report').hidden = false;
  const r = await api(`/api/session/${a.sid}/changes`);
  if (r.error) { $('r-body').innerHTML = `<p class="r-loading">${esc(r.error)}</p>`; return; }
  if (!r.files.length) { $('r-body').innerHTML = '<p class="r-loading">No files changed in this session yet.</p>'; return; }
  const ago = (ts) => { const m = Math.round((Date.now() - ts) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };
  $('r-body').innerHTML = `<div class="chg-intro">${r.files.length} file${r.files.length === 1 ? '' : 's'} changed in this session.
      ${r.git ? 'Diffs come from <b>git</b> (everything not yet committed).' : 'Showing each edit as the agent made it.'}</div>` +
    r.files.map((f, i) => {
      const add = f.diff ? (f.diff.match(/^\+(?!\+\+)/gm) || []).length : null;
      const del = f.diff ? (f.diff.match(/^-(?!--)/gm) || []).length : null;
      return `<details class="chg" ${i === 0 ? 'open' : ''}>
        <summary><span class="chg-name" title="${esc(f.file)}">${fileLabel(f)}</span>
          ${add != null ? `<span class="chg-add">+${add}</span><span class="chg-del">−${del}</span>` : ''}
          <span class="chg-n">${f.edits} edit${f.edits === 1 ? '' : 's'} · ${ago(f.ts)}</span></summary>
        <pre class="diff">${f.diff ? diffHTML(f.diff) : f.hunks.map(hunkHTML).join('<span class="sep"></span>')}</pre>
      </details>`;
    }).join('');
}
// "name.js  src/lib" — the file name first, its folder after it (dimmed); files outside the project show their full folder
function fileLabel(f) {
  const rel = f.rel && !f.rel.startsWith('..') ? f.rel : f.file;
  const parts = rel.split(/[\\/]/);
  const name = parts.pop();
  return `<b>${esc(name)}</b>${parts.length ? ` <span class="chg-dir">${esc(parts.join('/'))}</span>` : ''}`;
}
const closeReport = () => { $('report').hidden = true; };
$('r-close').onclick = closeReport;
$('r-done').onclick = closeReport;
$('report').addEventListener('mousedown', (e) => { if (e.target === $('report')) closeReport(); });
// ▶ Run on a code block: runs it in the agent's project folder and shows the output under the block
$('r-body').addEventListener('click', async (e) => {
  const btn = e.target.closest('.run-btn');
  if (!btn || !reportCtx || !reportCtx.a.sid || btn.disabled) return;
  const pre = btn.closest('pre');
  const command = pre.querySelector('code').textContent;
  let box = pre.nextElementSibling;
  if (!box || !box.classList.contains('run-box')) {
    box = document.createElement('div');
    box.className = 'run-box';
    box.innerHTML = '<div class="run-head"><span class="run-status"></span><button class="run-toggle"></button></div><pre class="shell-out"></pre>';
    pre.after(box);
  }
  btn.disabled = true; btn.textContent = '… Running';
  box.querySelector('.run-status').textContent = '⏳ Running…';
  box.querySelector('pre').textContent = 'Running (up to 60 seconds)…';
  const r = await api(`/api/session/${reportCtx.a.sid}/run`, { command, shell: btn.dataset.shell });
  btn.disabled = false; btn.textContent = '▶ Run again';
  box._r = r.error ? { output: r.error, code: 1 } : r;
  paintRun(box);
});
// Run results come in two views: simple (a one-line verdict, errors boiled down to their message) and details (everything).
function simplifyOutput(raw) {
  const lines = String(raw).replace(/\r/g, '').split('\n');
  const at = (x) => /^At line:|^At \S+:\d+/.test(x);
  const out = [];
  let errors = 0;
  for (let i = 0; i < lines.length; i++) {
    // a PowerShell error: "Cmd : message" (maybe wrapped), then "At line:…" and "+ …" detail lines
    if (/^\S.* : /.test(lines[i]) && lines.slice(i + 1, i + 8).some(at)) {
      let msg = lines[i], j = i + 1;
      while (j < lines.length && !at(lines[j])) msg += ' ' + lines[j++].trim();
      while (j < lines.length && (at(lines[j]) || /^\s*\+/.test(lines[j]) || /^\s+\S/.test(lines[j]))) j++;
      out.push('✗ ' + msg.replace(/^[^:]+ : /, '').replace(/\s+/g, ' ').trim());
      errors++;
      i = j - 1;
    } else out.push(lines[i]);
  }
  const text = out.map((l) => l.trimEnd()).join('\n').replace(/(✗ [^\n]*)\n\n(?=✗)/g, '$1\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text, errors };
}
function paintRun(box) {
  const r = box._r;
  if (!r) return;
  const detail = localStorage.getItem('hotel.runDetail') === '1';
  const raw = String(r.output || '').replace(/\s+$/, '');
  const simple = simplifyOutput(raw);
  box.querySelector('.run-status').textContent = r.missing ? "✗ Couldn't start the shell"
    : r.timedOut ? '✗ Timed out after 60s (commands that wait for input, like npm login, need a real terminal)'
    : r.code ? `✗ Failed (exit code ${r.code})`
    : simple.errors ? `⚠ Finished, but with ${simple.errors} error${simple.errors === 1 ? '' : 's'}`
    : '✓ Done';
  box.querySelector('.run-toggle').textContent = detail ? 'Show simple' : 'Show details';
  box.querySelector('pre').textContent = (detail ? raw : simple.text) || '(no output)';
}
$('r-body').addEventListener('click', (e) => {
  if (!e.target.closest('.run-toggle')) return;
  localStorage.setItem('hotel.runDetail', localStorage.getItem('hotel.runDetail') === '1' ? '0' : '1');
  $('r-body').querySelectorAll('.run-box').forEach(paintRun);
});
$('r-copy').onclick = () => reportCtx && navigator.clipboard.writeText(reportCtx.text).then(() => toast('Copied the report as Markdown.'));
$('r-changes').onclick = () => reportCtx && openChanges(reportCtx.a);
$('r-back').onclick = () => reportCtx && openReport(reportCtx.a, reportCtx.text);

const CHANNEL_CMD = 'claude --dangerously-load-development-channels server:agent-hotel';
let permSig = '';
function renderPerms(a) {
  const box = $('perm-box');
  if (!box) return;
  const perms = a.perms || [];
  const sig = perms.map((p) => p.id).join(',');
  if (sig === permSig) return;
  permSig = sig;
  box.innerHTML = perms.map((p) => `<div class="perm" data-id="${esc(p.id)}">
      <b>❗ ${esc(a.name)} ${p.denied ? 'was blocked from using' : 'wants to use'} ${esc(p.tool)}</b>
      ${p.description ? `<div>${esc(p.description)}</div>` : ''}
      ${p.preview ? `<pre>${esc(p.preview)}</pre>` : ''}
      <div class="row"><button class="hb-btn danger small" data-v="deny">${p.denied ? 'Keep blocked' : 'Deny'}</button><button class="hb-btn primary small" data-v="allow">${p.denied ? 'Allow and continue' : 'Allow once'}</button>
        ${p.rule ? `<button class="hb-btn small" data-v="always" title="${p.denied ? 'Allow this now, and every time from now on for this agent' : 'Allow this automatically for the rest of this session'}">⚡ Always: ${esc(p.rule)}</button>` : ''}</div>
    </div>`).join('');
  box.querySelectorAll('.perm button').forEach((b) => {
    b.onclick = async () => {
      const id = b.closest('.perm').dataset.id;
      box.querySelectorAll('button').forEach((x) => { x.disabled = true; });
      const r = await answerPerm(a, id, b.dataset.v === 'deny' ? 'deny' : 'allow', b.dataset.v === 'always');
      if (r.error) { toast(r.error); permSig = ''; renderPerms(a); }
    };
  });
}
const answerPerm = (a, requestId, behavior, always) => api(`/api/session/${a.sid}/permission`, { requestId, behavior, always: !!always });

let previewT = 0;
function drawPreview(a) {
  const c = $('p-avatar'), g = c.getContext('2d');
  g.imageSmoothingEnabled = false;
  g.clearRect(0, 0, c.width, c.height);
  const f = Math.floor(previewT / 4) % 2;
  const spr = getSprite(a, 0, a.waiting ? 'wave' : 'stand', f);
  g.drawImage(spr, 0, 0, spr.width * 4, spr.height * 4);
}
setInterval(() => { previewT++; if (world.selected) renderPanel(false); }, 150);

// ------------------------------------------------------------ context + plan usage
const fmtK = (n) => (n >= 1e6 ? (n / 1e6).toFixed(n % 1e6 ? 1 : 0) + 'M' : n >= 1000 ? Math.round(n / 1000) + 'k' : String(n));
// A bar filled to pct. Colour warns as it fills, or with `fuel` as it drains (for "what's left").
function meterHTML(pct, cls = '', title = '', fuel = false) {
  const p = Math.max(0, Math.min(100, pct));
  const level = fuel ? (p <= 20 ? 'high' : p <= 50 ? 'mid' : '') : (p >= 80 ? 'high' : p >= 50 ? 'mid' : '');
  return `<div class="meter ${cls} ${level}" title="${esc(title)}"><i style="width:${p}%"></i></div>`;
}

let ctxSig = '';
function renderCtx(a) {
  const el = $('p-ctx');
  const c = a.ctx;
  const sig = a.sid + JSON.stringify(c) + JSON.stringify(a.cost) + a.compacting + a.sub;
  if (sig === ctxSig) return;
  ctxSig = sig;
  if (a.sub) { el.innerHTML = ''; return; }
  let head, bar = '', sub;
  if (a.compacting) {
    head = 'Compacting…'; sub = 'Summarising the conversation to free up space.';
  } else if (!c) {
    head = 'Not reported yet'; sub = 'Shows up after its next reply.';
  } else if (c.used == null) {
    head = 'Just compacted'; sub = 'The new size shows up after its next reply.';
  } else if (c.pct != null) {
    head = `${c.pct}% used`;
    bar = meterHTML(c.pct, '', `${c.used.toLocaleString()} of ${c.size.toLocaleString()} tokens`);
    sub = `${fmtK(c.used)} of ${fmtK(c.size)} tokens${c.model ? ' · ' + esc(c.model) : ''}${c.pct >= 80 ? ' · nearly full, it will auto-compact soon' : ''}`;
  } else {
    head = `${fmtK(c.used)} tokens`;
    sub = 'Window size unknown: install the hotel status line for an exact %.';
  }
  el.innerHTML = `<div class="ctx-box">
      <div class="ctx-head"><span><b>🧠 Context</b> ${esc(head)}</span>
        <button class="hb-btn small" id="ctx-compact" ${a.compacting ? 'disabled' : ''} title="Summarise the conversation to free up context">🧹 Compact</button></div>
      ${bar}<div class="ctx-sub">${sub}</div>${costHTML(a.cost)}</div>`;
  $('ctx-compact').onclick = async () => {
    const r = await api(`/api/session/${a.sid}/compact`, {});
    if (r.error === 'terminal') {
      try { await navigator.clipboard.writeText('/compact'); } catch { /* clipboard blocked */ }
      toast(`Copied /compact. Paste it into ${a.name}'s terminal: the hotel can't run commands inside a terminal session.`);
    } else if (r.error) toast(r.error);
  };
}

const fmtUsd = (n) => (n >= 100 ? '$' + Math.round(n) : n >= 0.995 ? '$' + n.toFixed(2) : n > 0 ? '$' + n.toFixed(3).replace(/0$/, '') : '$0');
// Session totals: cost (what it would cost on the API; on a Pro/Max plan it comes out of your usage
// limits instead), tokens in/out and lines changed.
function costHTML(c) {
  if (!c || (c.usd == null && c.tokensIn == null)) return '';
  const bits = [];
  if (c.usd != null) bits.push(`<span title="What this session would cost on the API. On a Pro/Max plan it counts toward your usage limits instead.">💰 <b>${fmtUsd(c.usd)}</b></span>`);
  if (c.tokensIn != null) bits.push(`<span title="Tokens sent to the model, including cached context">⬆ ${fmtK(c.tokensIn)} in</span>`);
  if (c.tokensOut != null) bits.push(`<span title="Tokens the model wrote">⬇ ${fmtK(c.tokensOut)} out</span>`);
  if (c.linesAdded || c.linesRemoved) bits.push(`<span title="Lines added / removed"><span class="chg-add">+${c.linesAdded || 0}</span> <span class="chg-del">−${c.linesRemoved || 0}</span></span>`);
  return `<div class="cost-row">${bits.join('')}</div>`;
}

function fmtReset(ts) {
  if (!ts) return '';
  const ms = ts * 1000 - Date.now();
  if (ms <= 0) return 'resetting now';
  const h = Math.floor(ms / 3.6e6), m = Math.floor((ms % 3.6e6) / 6e4);
  if (ms < 24 * 3.6e6) return `resets in ${h ? h + 'h ' : ''}${m}m`;
  return 'resets ' + new Date(ts * 1000).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}
function renderUsage() {
  const L = world.limits, el = $('usage');
  if (!L || (!L.five_hour && !L.seven_day)) {
    el.innerHTML = '<div class="u-pill empty">Plan usage: waiting for a session</div>';
    el.title = 'Your 5-hour and weekly limits appear after a Claude Code session using the hotel status line, or a hotel-hosted session, gets a reply. (Pro, Max and Ultra plans.)';
    return;
  }
  const pill = (label, w) => {
    if (!w) return '';
    const expired = w.resets_at && w.resets_at * 1000 < Date.now();
    const used = expired ? 0 : w.used;
    const left = Math.max(0, Math.round(100 - used));
    return `<div class="u-pill"><span>${label}</span>${meterHTML(left, '', `${Math.round(used)}% used`, true)}<b>${left}% left</b><span class="u-reset">${expired ? 'just reset' : fmtReset(w.resets_at)}</span></div>`;
  };
  el.innerHTML = pill('5-hour', L.five_hour) + pill('Weekly', L.seven_day);
  const mins = Math.round((Date.now() - L.updatedAt) / 60000);
  el.title = `Claude plan usage · updated ${mins < 1 ? 'just now' : mins + ' min ago'}`;
}
renderUsage();
setInterval(renderUsage, 30000);

// ------------------------------------------------------------ roster
function chip(a, prefix = '') {
  const el = document.createElement('div');
  el.className = 'chip' + (a === world.selected ? ' sel' : '') + (a.waiting ? ' waiting' : '');
  const cv = document.createElement('canvas'); cv.width = 20; cv.height = 28;
  const g = cv.getContext('2d'); g.drawImage(getSprite(a, 0, 'stand', 0), 0, -2);
  el.append(cv);
  const t = document.createElement('span');
  t.className = 'names';
  t.innerHTML = `<span>${esc(prefix + a.name)}${a.sub ? '' : a.project ? ` <span class="sub">${esc(a.project)}</span>` : ''}</span>`;
  if (!a.sub && a.ctx && a.ctx.pct != null) t.insertAdjacentHTML('beforeend', meterHTML(a.ctx.pct, 'mini', `Context ${a.ctx.pct}% used`));
  el.append(t);
  if (!a.sub && (a.hosted || a.linked)) { const d = document.createElement('i'); d.className = 'live'; d.title = 'You can chat with this agent'; el.append(d); }
  el.onclick = () => select(a);
  return el;
}
let rosterSig = '';
function renderRoster() {
  const list = world.list().filter((a) => a.mode !== 'leaving');
  const sig = list.map((a) => a.key + (a.waiting ? '!' : '') + (a.linked ? '~' : '') + (a === world.selected ? '*' : '') + (a.ctx ? '@' + a.ctx.pct : '')).join('|');
  if (sig === rosterSig) return;
  rosterSig = sig;
  const r = $('roster');
  r.innerHTML = '';
  if (!list.length) { r.innerHTML = '<span style="color:#9fb2c4">No agents yet. Start Claude Code in a terminal, or hire one here.</span>'; return; }
  list.forEach((a) => r.append(chip(a)));
}
setInterval(renderRoster, 500);

// Totals for everyone in the room: cost and files changed.
let totalsSig = '';
function renderTotals() {
  const mains = world.list().filter((a) => !a.sub && a.mode !== 'leaving');
  const usd = mains.reduce((s, a) => s + ((a.cost && a.cost.usd) || 0), 0);
  const files = mains.reduce((s, a) => s + (a.changeCount || 0), 0);
  const sig = `${mains.length}|${usd.toFixed(3)}|${files}`;
  if (sig === totalsSig) return;
  totalsSig = sig;
  const el = $('totals');
  if (!mains.length) { el.innerHTML = ''; return; }
  el.innerHTML = `<div class="u-pill"><b>💰 ${fmtUsd(usd)}</b><span>·</span><b>📝 ${files} file${files === 1 ? '' : 's'}</b></div>`;
}
setInterval(renderTotals, 1000);
world.listeners.add(() => {
  renderRoster();
  if (!world.selected && !$('panel').hidden) select(null); // the selected agent left the room
});

// ------------------------------------------------------------ server connection
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function toast(text) {
  const el = document.createElement('div'); el.className = 'toast'; el.textContent = text;
  $('toasts').append(el); setTimeout(() => el.remove(), 6000);
}
async function api(url, body) {
  try {
    const r = await fetch(url, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Agent-Hotel': '1' }, body: body ? JSON.stringify(body) : undefined });
    return await r.json();
  } catch (e) { return { error: String(e.message || e) }; }
}

function connect() {
  const es = new EventSource('/stream');
  es.onopen = () => { $('conn').classList.add('on'); $('conn').querySelector('span').textContent = 'live'; };
  es.onerror = () => { $('conn').classList.remove('on'); $('conn').querySelector('span').textContent = 'reconnecting…'; };
  es.onmessage = (m) => {
    let ev; try { ev = JSON.parse(m.data); } catch { return; }
    if (ev.e === 'toast') toast(ev.text);
    if (ev.e === 'limits') world.limits = ev.limits;
    world.handle(ev);
    if (ev.e === 'limits' || ev.e === 'snapshot') renderUsage();
    if (world.selected && (!ev.sid || ev.sid === world.selected.sid)) renderPanel(false);
  };
}
connect();

api('/api/status').then((s) => {
  if (s.error) return;
  window.hotelStatus = s;
  if (!s.hooksInstalled) {
    $('banner').hidden = false;
    $('banner').innerHTML = 'To see your terminal Claude Code sessions here, install the hooks once: <code>agent-hotel install-hooks</code> (then start a new session). Try <code>agent-hotel demo</code> for a preview.';
  }
});

// ------------------------------------------------------------ hire modal
$('hire-cwd').value = localStorage.getItem('hotel.cwd') || '';
$('hire-mode').value = localStorage.getItem('hotel.mode') || 'default';
$('hire-web').checked = localStorage.getItem('hotel.web') !== '0';
$('hire-btn').onclick = () => { $('hire').hidden = false; $('hire-prompt').focus(); };
$('hire-close').onclick = () => { $('hire').hidden = true; $('fb').hidden = true; };

// Folder picker: browses folders through the server, since a web page can't see real folder paths.
const fb = { path: '', parent: null };
async function browseTo(p) {
  const r = await api('/api/browse?path=' + encodeURIComponent(p || ''));
  if (r.error) { toast(r.error); return; }
  fb.path = r.path; fb.parent = r.parent;
  $('fb-path').textContent = r.path || 'Drives';
  $('fb-path').title = r.path;
  $('fb-up').disabled = r.parent == null;
  $('fb-pick').disabled = !r.path;
  $('fb-list').innerHTML = r.dirs.length
    ? r.dirs.map((d) => `<button type="button" class="fb-item" data-p="${esc(d.path)}" title="${esc(d.path)}">📁 ${esc(d.name)}</button>`).join('')
    : '<div class="hint" style="margin:4px 6px">No folders in here.</div>';
}
$('hire-browse').onclick = () => {
  if (!$('fb').hidden) { $('fb').hidden = true; return; }
  $('fb').hidden = false;
  browseTo($('hire-cwd').value.trim());
};
$('fb-up').onclick = () => { if (fb.parent != null) browseTo(fb.parent); };
$('fb-list').onclick = (e) => { const b = e.target.closest('.fb-item'); if (b) browseTo(b.dataset.p); };
$('fb-cancel').onclick = () => { $('fb').hidden = true; };
$('fb-pick').onclick = () => { if (fb.path) $('hire-cwd').value = fb.path; $('fb').hidden = true; };
$('hire-form').onsubmit = async (e) => {
  e.preventDefault();
  const body = { cwd: $('hire-cwd').value.trim(), prompt: $('hire-prompt').value.trim(), mode: $('hire-mode').value, model: $('hire-model').value.trim(), web: $('hire-web').checked };
  const r = await api('/api/hosted', body);
  if (r.error) { toast(r.error); return; }
  localStorage.setItem('hotel.cwd', body.cwd);
  localStorage.setItem('hotel.mode', body.mode);
  localStorage.setItem('hotel.web', body.web ? '1' : '0');
  $('hire-prompt').value = '';
  $('hire').hidden = true;
  $('fb').hidden = true;
  toast('Checking in a new agent… they will walk in through the door.');
};
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!$('report').hidden) { closeReport(); return; }
  $('hire').hidden = true; $('fb').hidden = true; select(null);
});

// ------------------------------------------------------------ front desk (notifications)
const desk = new FrontDesk({
  container: $('notices'),
  sprite: (a) => {
    const c = document.createElement('canvas'); c.width = 40; c.height = 56;
    const g = c.getContext('2d'); g.imageSmoothingEnabled = false;
    const spr = getSprite(a, 0, a.waiting ? 'wave' : 'stand', 0);
    g.drawImage(spr, 0, -4, spr.width * 2, spr.height * 2);
    return c;
  },
  onOpen: (a) => { if (a.mode !== 'gone') select(a); },
  onPerm: async (a, requestId, behavior, always) => {
    const r = await answerPerm(a, requestId, behavior, always);
    if (r.error) toast(r.error);
  },
  onReport: (a, text) => openReport(a, text),
});
function renderBell() {
  $('bell-btn').textContent = desk.enabled ? '🔔' : '🔕';
  $('bell-btn').title = desk.enabled
    ? 'Front desk bell is on: a chime when an agent needs you or finishes (and desktop notifications when this tab is in the background). Click to mute.'
    : 'Front desk bell is muted. Click to turn it on.';
}
$('bell-btn').onclick = () => { desk.setEnabled(!desk.enabled); renderBell(); };
renderBell();

world.onNotice = (kind, a, info) => {
  if (!a || a.sub) return;
  switch (kind) {
    case 'permDone': desk.clear(a, ['perm'], info.requestId); return;
    case 'active': desk.clear(a, ['wait']); return;
    case 'done':
      desk.clear(a, ['wait', 'perm']);
      // you're already looking at this agent, or its report just opened
      if ((a === world.selected && !document.hidden) || Date.now() - (a.reportShownAt || 0) < 3000) return;
      desk.show('done', a, info);
      return;
    case 'conflict': desk.show('conflict', a, info); return;
    default: desk.show(kind, a, info);
  }
};
world.onReport = (a, text) => {
  a.reportShownAt = Date.now();
  openReport(a, text);
  if (world.selected === a) renderPanel(false);
};

export { logEntry };
