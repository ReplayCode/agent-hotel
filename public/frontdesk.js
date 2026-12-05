// The front desk: little notice cards (with a bell) when an agent needs you, finishes, or two agents
// edit the same file. Also desktop notifications while the hotel tab is in the background.
import { esc } from './md.js';

const KINDS = {
  perm:     { icon: '🛎️', sticky: true,  sound: 'bell' },
  wait:     { icon: '❗', sticky: true,  sound: 'bell' },
  done:     { icon: '✅', sticky: false, sound: 'chime', life: 9000 },
  conflict: { icon: '⚠️', sticky: false, sound: 'warn',  life: 12000 },
};

// ------------------------------------------------------------ sounds (Web Audio, no files)
let audio = null;
function ac() {
  if (!audio) { try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; } }
  if (audio.state === 'suspended') audio.resume().catch(() => {});
  return audio;
}
addEventListener('pointerdown', () => ac(), { once: true }); // browsers only allow sound after a click
function tone(freq, start, dur, vol = 0.18, type = 'sine') {
  const a = ac(); if (!a) return;
  const t = a.currentTime + start;
  const o = a.createOscillator(), g = a.createGain();
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(a.destination);
  o.start(t); o.stop(t + dur + 0.05);
}
const SOUNDS = {
  // a hotel desk bell: one bright strike with an overtone
  bell: () => { tone(1568, 0, 1.3, 0.16); tone(3136, 0, 0.5, 0.05); tone(2350, 0, 0.8, 0.04); },
  chime: () => { tone(784, 0, 0.5, 0.12); tone(1175, 0.12, 0.8, 0.12); },
  warn: () => { tone(660, 0, 0.35, 0.12, 'triangle'); tone(494, 0.18, 0.6, 0.12, 'triangle'); },
};

export class FrontDesk {
  constructor({ container, sprite, onOpen, onPerm, onReport }) {
    this.el = container;
    this.sprite = sprite;     // (agent) -> canvas
    this.onOpen = onOpen;     // (agent)
    this.onPerm = onPerm;     // (agent, requestId, behavior, always)
    this.onReport = onReport; // (agent, text)
    this.cards = new Map();   // key -> element
    this.enabled = localStorage.getItem('hotel.bell') !== 'off';
  }

  setEnabled(on) {
    this.enabled = on;
    localStorage.setItem('hotel.bell', on ? 'on' : 'off');
    if (on && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
    if (on) SOUNDS.chime();
  }

  show(kind, a, info = {}, { quiet = false } = {}) {
    const k = KINDS[kind];
    if (!k || !a) return;
    const key = kind === 'perm' ? `perm:${a.sid}:${info.requestId}` : `${kind}:${a.sid}`;
    this.remove(key);
    const first = a.name.split(' ')[0];
    let title, body = '', actions = '';
    if (kind === 'perm') {
      title = `${esc(first)} needs your OK`;
      body = `${info.denied ? 'was blocked from using' : 'wants to use'} <b>${esc(info.tool)}</b>${info.denied ? '' : info.description ? `: ${esc(info.description)}` : ''}`;
      actions = `<button class="hb-btn danger small" data-act="deny">${info.denied ? 'Keep blocked' : 'Deny'}</button>
        <button class="hb-btn primary small" data-act="allow">${info.denied ? 'Allow and continue' : 'Allow once'}</button>
        ${info.rule ? `<button class="hb-btn small" data-act="always" title="${info.denied ? 'Allow this now and every time from now on for this agent' : 'Allow this from now on, for this session'}">Always: ${esc(info.rule)}</button>` : ''}`;
    } else if (kind === 'wait') {
      title = `${esc(first)} is waiting for you`;
      body = esc(info.text || 'needs your attention.');
      actions = '<button class="hb-btn small" data-act="open">Go to desk</button>';
    } else if (kind === 'done') {
      title = `${esc(first)} finished`;
      const plain = String(info.text || '').replace(/```[\s\S]*?```/g, ' ').replace(/[#*_`>|-]+/g, ' ').replace(/\s+/g, ' ').trim();
      body = plain ? esc(plain.length > 150 ? plain.slice(0, 149) + '…' : plain) : 'All done. Your turn!';
      actions = `<button class="hb-btn small" data-act="open">Go to desk</button>${info.text && info.text.length > 150 ? '<button class="hb-btn small" data-act="report">📋 Read it</button>' : ''}`;
    } else if (kind === 'conflict') {
      title = 'Two guests, one room!';
      body = `<b>${esc(first)}</b> and <b>${esc(info.other.name.split(' ')[0])}</b> are both editing <code>${esc(info.file)}</code>. Their changes might clash.`;
      actions = '<button class="hb-btn small" data-act="open">Go to desk</button>';
    }

    const card = document.createElement('div');
    card.className = `notice k-${kind}`;
    if (info.denied) card.dataset.denied = '1';
    card.innerHTML = `<div class="n-side"><span class="n-icon">${k.icon}</span></div>
      <div class="n-main">
        <div class="n-head"><span class="n-desk">Front desk</span><span class="n-proj">${esc(a.project || '')}</span></div>
        <div class="n-title">${title}</div>
        <div class="n-text">${body}</div>
        <div class="n-actions">${actions}</div>
      </div>
      <button class="n-x" title="Dismiss">✕</button>`;
    const face = this.sprite(a);
    face.className = 'n-face';
    card.querySelector('.n-side').prepend(face);
    card.querySelector('.n-x').onclick = (e) => { e.stopPropagation(); this.remove(key); };
    card.querySelectorAll('[data-act]').forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        const act = b.dataset.act;
        if (act === 'open') { this.onOpen(a); this.remove(key); }
        else if (act === 'report') { this.onReport(a, info.text); this.remove(key); }
        else { card.querySelectorAll('button').forEach((x) => { x.disabled = true; }); this.onPerm(a, info.requestId, act === 'deny' ? 'deny' : 'allow', act === 'always'); }
      };
    });
    card.onclick = () => this.onOpen(a);
    this.el.prepend(card);
    this.cards.set(key, card);
    while (this.el.children.length > 5) { const last = this.el.lastElementChild; this.cards.forEach((v, kk) => { if (v === last) this.cards.delete(kk); }); last.remove(); }
    if (!k.sticky) card._t = setTimeout(() => this.remove(key), k.life);
    card.addEventListener('mouseenter', () => clearTimeout(card._t));
    card.addEventListener('mouseleave', () => { if (!k.sticky) card._t = setTimeout(() => this.remove(key), 4000); });

    if (!this.enabled || quiet) return;
    SOUNDS[k.sound]?.();
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      const plain = (html) => { const d = document.createElement('div'); d.innerHTML = html; return d.textContent; };
      try {
        const n = new Notification(`🏨 ${plain(title)}`, { body: plain(body), tag: key, silent: true });
        n.onclick = () => { window.focus(); this.onOpen(a); n.close(); };
      } catch { /* not allowed here */ }
    }
  }

  remove(key) {
    const c = this.cards.get(key);
    if (!c) return;
    this.cards.delete(key);
    clearTimeout(c._t);
    c.classList.add('out');
    setTimeout(() => c.remove(), 250);
  }

  // drop cards of some kinds for an agent (e.g. it's working again, so it's no longer waiting)
  clear(a, kinds, requestId) {
    for (const key of [...this.cards.keys()]) {
      const [kind, sid, rid] = key.split(':');
      if (sid !== a.sid || !kinds.includes(kind)) continue;
      if (requestId && rid && rid !== requestId) continue;
      // a "declined" card is only removed by name (answered, or a new turn started), never by a broad clear
      if (!requestId && this.cards.get(key)?.dataset.denied) continue;
      this.remove(key);
    }
  }
}
