// Personas (looks + personality) and procedurally drawn pixel avatars.
import { makeCanvas, shade } from './gfx.js';

// ------------------------------------------------------------ seeded randomness
function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
export function rng(seed) {
  let a = typeof seed === 'number' ? seed : hash(String(seed));
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];

// ------------------------------------------------------------ persona
const SKINS = ['#f7d6b8', '#eebd94', '#d39a6a', '#a8683f', '#7a4a2a', '#ffe3cc', '#5c3820'];
const HAIRS = ['#2b1d14', '#5a3418', '#a0622d', '#e0b04c', '#c2462b', '#ece4d6', '#3b3d4a', '#7b55d6', '#2f9a72', '#e66aa6', '#3b78d8'];
const SHIRTS = ['#3d7be0', '#e04848', '#3fbf6a', '#f2b134', '#9b59d0', '#33b8c4', '#ef7f2c', '#525a6e', '#f06fa8', '#f4f4f4', '#2c3e50', '#c0392b'];
const PANTS = ['#2f3a56', '#3b3b3b', '#5a4632', '#24508f', '#6a6a72', '#1f6f5a', '#7a2f3a'];
const SHOES = ['#222222', '#ffffff', '#7a3b1c', '#c0392b', '#2c5aa0'];
const ACC_COLORS = ['#e74c3c', '#2ecc71', '#3498db', '#f1c40f', '#9b59b6', '#1abc9c', '#222222'];
const FIRST = ['Pixel', 'Byte', 'Null', 'Cache', 'Diff', 'Stack', 'Regex', 'Merge', 'Async', 'Lint', 'Patch', 'Loop', 'Tabby', 'Kernel', 'Socket', 'Cookie', 'Vector', 'Ping', 'Fizz', 'Lambda', 'Tuple', 'Sudo'];
const LAST = ['Pete', 'Bob', 'Nora', 'Kai', 'Dana', 'Sam', 'Rae', 'Mo', 'Ari', 'Lisa', 'Pat', 'Lou', 'Tom', 'Bea', 'Iggy', 'Wren', 'Juno', 'Ozzy', 'Mei', 'Remy', 'Vik', 'Zoe'];
const MOTTOS = [
  'I put the fun in function()', 'tabs > spaces, fight me', '404: motto not found', 'Professional rubber duck',
  'Ship it 🚀', 'It works on my machine', 'Powered by coffee and regex', 'Have you tried turning it off and on?',
  'Semicolons are a lifestyle', 'git push --force-of-will', 'Refactoring my feelings', 'One more test, then lunch',
  'Undefined is not a function, but I am', 'Bugs fear me', 'Here for the green checkmarks',
];
export const VOICES = ['chipper', 'deadpan', 'dramatic', 'zen'];
const HAT_STYLES = ['none', 'none', 'none', 'glasses', 'headphones', 'cap', 'beanie', 'bowtie'];

const SUB_TITLES = {
  Explore: { title: 'Scout', acc: 'explorer' },
  Plan: { title: 'Architect', acc: 'glasses' },
  'general-purpose': { title: 'Intern', acc: 'cap' },
  'claude-code-guide': { title: 'Librarian', acc: 'glasses' },
  'statusline-setup': { title: 'Decorator', acc: 'beanie' },
};

export function makePersona(seed, opts = {}) {
  const r = rng(seed);
  const last = pick(r, LAST);
  const p = {
    skin: pick(r, SKINS),
    hair: pick(r, HAIRS),
    hairStyle: Math.floor(r() * 6),
    shirt: pick(r, SHIRTS),
    pants: pick(r, PANTS),
    shoes: pick(r, SHOES),
    acc: pick(r, HAT_STYLES),
    accColor: pick(r, ACC_COLORS),
    voice: pick(r, VOICES),
    motto: pick(r, MOTTOS),
    speed: 2.6 + r() * 1.0,
    name: `${pick(r, FIRST)} ${last}`,
  };
  if (opts.sub) {
    const t = SUB_TITLES[opts.agentType] || { title: 'Temp', acc: 'headphones' };
    p.name = `${t.title} ${last}`;
    p.acc = t.acc;
    if (t.acc === 'explorer') p.accColor = '#c8a36a';
    p.motto = `${opts.agentType || 'helper'} subagent`;
  }
  return p;
}

// ------------------------------------------------------------ voice
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export function actionText(name, d) {
  switch (name) {
    case 'Read': case 'NotebookRead': return `reading ${d || 'a file'}`;
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return `editing ${d || 'a file'}`;
    case 'Write': return `writing ${d || 'a file'}`;
    case 'Bash': case 'PowerShell': return `$ ${d}`;
    case 'Grep': return `searching for "${d}"`;
    case 'Glob': return `looking for ${d}`;
    case 'WebSearch': return `searching the web: ${d}`;
    case 'WebFetch': return `reading ${d}`;
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': return 'updating the to-do list';
    case 'AskUserQuestion': return 'I have a question for you!';
    case 'ExitPlanMode': return 'my plan is ready for you';
    default:
      if (name.startsWith('mcp__')) return `calling ${d || 'a connector'}`;
      return `using ${name}${d ? ': ' + d : ''}`;
  }
}

const VOICE_LINES = {
  chipper: { pre: ['Ooh, ', 'Okay! ', 'On it, ', 'Yay, '], end: '!' },
  deadpan: { pre: ['', '', 'Fine. ', 'Sure. '], end: '.' },
  dramatic: { pre: ['Behold: ', 'At last… ', 'Fear not, ', 'Destiny calls: '], end: '!' },
  zen: { pre: ['Gently ', 'Calmly ', 'Mindfully ', ''], end: '…' },
};

export function voiced(p, text) {
  if (text.startsWith('$ ')) return text;
  const v = VOICE_LINES[p.voice] || VOICE_LINES.deadpan;
  const pre = Math.random() < 0.4 ? v.pre[Math.floor(Math.random() * v.pre.length)] : '';
  // after "Behold: " or "Fine. " start a new sentence; after "On it, " or "Gently " carry on
  const body = !pre || /[.!:…]\s$/.test(pre) ? cap(text) : text;
  return pre + body + (/[.!?…"]$/.test(body) ? '' : v.end);
}

export const CHITCHAT = {
  chipper: ['Coffee break!!', 'Did you see that diff? Gorgeous.', 'All tests green, best day ever!', 'I love this office.', 'High five!'],
  deadpan: ['Another day, another merge conflict.', 'I read the logs. All of them.', 'The coffee is lukewarm. Like my stack traces.', 'Nice weather. For debugging.'],
  dramatic: ['The tests… they passed.', 'I have seen things in that codebase.', 'One day, the build will be fast.', 'Never. Deploy. On. Friday.'],
  zen: ['The bug is also a teacher.', 'Breathe in. Refactor out.', 'Every null is a fresh start.', 'Be like water. Be like async.'],
};
export const GREETINGS = ['On it!', 'Leave it to me.', 'Got it, boss.', 'Right away!', 'Consider it done.'];
export const THANKS = ['Thanks, {n}!', 'Great work, {n}.', 'Nice one, {n}!', 'Perfect, thank you {n}.'];

// ------------------------------------------------------------ sprites
// Sprite is 20x38. Feet (tile center) at (10, 35). Base drawing faces "front-right" (screen down-right).
export const SPRITE_W = 20, SPRITE_H = 38, FOOT_X = 10, FOOT_Y = 35;
const OUTLINE = [20, 20, 24];
const Y0 = 2; // headroom

function drawAvatar(g, p, view, pose, frame) {
  const P = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(x, y + Y0, w, h); };
  const sit = pose === 'sit' || pose === 'type';
  const dy = sit ? 3 : 0;
  const step = pose === 'walk' ? [0, 1, 0, -1][frame % 4] : 0;
  const skinS = shade(p.skin, -0.2), shirtS = shade(p.shirt, -0.22), pantsS = shade(p.pants, -0.28);
  const front = view === 'front';

  // legs + shoes
  if (sit) {
    P(6, 26, 8, 3, p.pants); P(6, 26, 1, 3, pantsS);
    P(6, 29, 3, 2, p.pants); P(11, 29, 3, 2, p.pants);
    P(6, 31, 3, 2, p.shoes); P(11, 31, 3, 2, p.shoes);
  } else {
    P(6, 23, 8, 2, p.pants);
    const lLen = 6 - (step < 0 ? 1 : 0), rLen = 6 - (step > 0 ? 1 : 0);
    P(6, 25, 4, lLen, p.pants); P(10, 25, 4, rLen, p.pants); P(9, 25, 1, Math.min(lLen, rLen), pantsS);
    P(6, 25 + lLen, 4, 2, p.shoes); P(10, 25 + rLen, 4, 2, p.shoes);
    if (front) { P(9 + (step > 0 ? 0 : 0), 25 + lLen + 1, 1, 1, shade(p.shoes, 0.25)); P(13, 25 + rLen + 1, 1, 1, shade(p.shoes, 0.25)); }
  }

  // torso
  P(6, 14 + dy, 8, 9, p.shirt); P(6, 14 + dy, 1, 9, shirtS);
  if (front) { P(9, 14 + dy, 2, 1, p.skin); P(10, 15 + dy, 1, 1, p.skin); }
  P(9, 13 + dy, 2, 1, skinS); // neck

  // arms
  const armL = (x, len, c) => { P(x, 15 + dy, 1, len, c); };
  if (pose === 'type' || pose === 'work') {
    const a = frame % 2, b = 1 - a;
    armL(5, 4, shirtS); armL(14, 4, p.shirt);
    if (front) {
      P(6, 19 + dy, 2, 1, shirtS); P(12, 19 + dy, 2, 1, p.shirt);
      P(7, 20 + dy - a, 2, 1, p.skin); P(11, 20 + dy - b, 2, 1, p.skin);
    } else {
      P(5, 19 + dy, 1, 1 + a, p.skin); P(14, 19 + dy, 1, 1 + b, p.skin);
    }
  } else if (pose === 'wave') {
    armL(5, 7, shirtS); P(5, 22 + dy, 1, 1, p.skin);
    const w = frame % 2;
    P(14, 9 + dy, 1, 6, p.shirt); P(15, 7 + dy - w, 1, 3, p.skin); P(14, 8 + dy - w, 1, 1, p.skin);
  } else {
    const sw = pose === 'walk' ? step : 0;
    armL(5, 7, shirtS); armL(14, 7, p.shirt);
    P(5, 22 + dy - (sw > 0 ? 1 : 0), 1, 1, p.skin); P(14, 22 + dy - (sw < 0 ? 1 : 0), 1, 1, p.skin);
  }

  // head
  P(6, 5 + dy, 8, 7, p.skin); P(7, 4 + dy, 6, 1, p.skin); P(7, 12 + dy, 6, 1, p.skin);
  if (front) {
    P(7, 8 + dy, 1, 2, skinS); // ear
    P(10, 8 + dy, 1, 2, '#1b1b1b'); P(12, 8 + dy, 1, 2, '#1b1b1b');
    P(11, 11 + dy, 2, 1, shade(p.skin, -0.35));
    P(13, 10 + dy, 1, 1, shade(p.skin, -0.08));
  } else {
    P(6, 8 + dy, 1, 2, skinS); P(13, 8 + dy, 1, 2, skinS);
  }

  // hair
  const H = p.hair, hs = p.hairStyle;
  if (front) {
    if (hs === 0) { P(6, 3 + dy, 8, 3, H); P(6, 6 + dy, 2, 2, H); P(13, 6 + dy, 1, 1, H); }
    else if (hs === 1) { P(6, 3 + dy, 8, 3, H); P(6, 2 + dy, 1, 1, H); P(8, 2 + dy, 1, 1, H); P(10, 2 + dy, 1, 1, H); P(12, 2 + dy, 1, 1, H); P(6, 6 + dy, 1, 2, H); }
    else if (hs === 2) { P(6, 3 + dy, 8, 3, H); P(5, 5 + dy, 3, 10, H); P(13, 6 + dy, 1, 4, H); }
    else if (hs === 3) { P(6, 1 + dy, 8, 1, H); P(5, 2 + dy, 10, 4, H); P(4, 4 + dy, 2, 6, H); P(14, 4 + dy, 1, 3, H); }
    else if (hs === 4) { P(5, 3 + dy, 10, 3, H); P(5, 6 + dy, 2, 6, H); P(13, 6 + dy, 2, 3, H); }
    else { P(7, 4 + dy, 6, 1, shade(p.skin, 0.25)); }
  } else {
    if (hs === 2) P(5, 3 + dy, 10, 12, H);
    else if (hs === 3) { P(5, 2 + dy, 10, 9, H); P(4, 4 + dy, 12, 5, H); P(6, 1 + dy, 8, 1, H); }
    else if (hs === 4) P(5, 3 + dy, 10, 9, H);
    else if (hs === 5) { /* bald */ }
    else { P(6, 3 + dy, 8, 8, H); if (hs === 1) { P(7, 2 + dy, 1, 1, H); P(9, 2 + dy, 1, 1, H); P(11, 2 + dy, 1, 1, H); } }
  }

  // accessories
  const A = p.accColor;
  switch (p.acc) {
    case 'glasses':
      if (front) { P(9, 7 + dy, 5, 1, '#222'); P(9, 7 + dy, 1, 3, '#222'); P(11, 7 + dy, 1, 3, '#222'); P(13, 7 + dy, 1, 3, '#222'); P(8, 8 + dy, 1, 1, '#222'); }
      break;
    case 'headphones':
      P(6, 2 + dy, 8, 1, '#333');
      if (front) { P(6, 6 + dy, 2, 4, A); } else { P(5, 6 + dy, 2, 4, A); P(13, 6 + dy, 2, 4, A); }
      break;
    case 'cap':
      P(6, 2 + dy, 8, 3, A); P(7, 1 + dy, 6, 1, A);
      if (front) P(13, 4 + dy, 3, 1, shade(A, -0.25)); else P(4, 4 + dy, 2, 1, shade(A, -0.25));
      break;
    case 'beanie':
      P(6, 1 + dy, 8, 4, A); P(6, 4 + dy, 8, 1, shade(A, -0.25)); P(9, 0 + dy, 2, 1, '#fff');
      break;
    case 'explorer':
      P(4, 4 + dy, 12, 1, shade(A, -0.3)); P(6, 1 + dy, 8, 3, A); P(6, 3 + dy, 8, 1, '#5a3b1c');
      break;
    case 'bowtie':
      if (front) { P(8, 14 + dy, 1, 2, '#c0392b'); P(9, 14 + dy, 2, 1, '#e74c3c'); P(11, 14 + dy, 1, 2, '#c0392b'); }
      break;
  }
}

function addOutline(c) {
  const g = c.getContext('2d');
  const img = g.getImageData(0, 0, c.width, c.height);
  const d = img.data, W = c.width, Hh = c.height;
  const solid = (x, y) => x >= 0 && y >= 0 && x < W && y < Hh && d[(y * W + x) * 4 + 3] > 0;
  const out = [];
  for (let y = 0; y < Hh; y++) for (let x = 0; x < W; x++) {
    if (solid(x, y)) continue;
    if (solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1)) out.push((y * W + x) * 4);
  }
  for (const i of out) { d[i] = OUTLINE[0]; d[i + 1] = OUTLINE[1]; d[i + 2] = OUTLINE[2]; d[i + 3] = 255; }
  g.putImageData(img, 0, 0);
}

// dir: 0 = +x (screen down-right), 1 = +y (down-left), 2 = -x (up-left), 3 = -y (up-right)
export function getSprite(agent, dir, pose, frame) {
  const cache = agent._sprites || (agent._sprites = new Map());
  const key = `${dir}|${pose}|${frame}`;
  let c = cache.get(key);
  if (c) return c;
  const view = dir === 0 || dir === 1 ? 'front' : 'back';
  const mirror = dir === 1 || dir === 2;
  const [base, g] = makeCanvas(SPRITE_W, SPRITE_H);
  drawAvatar(g, agent.persona, view, pose, frame);
  addOutline(base);
  if (mirror) {
    const [m, mg] = makeCanvas(SPRITE_W, SPRITE_H);
    mg.translate(SPRITE_W, 0); mg.scale(-1, 1); mg.drawImage(base, 0, 0);
    c = m;
  } else c = base;
  cache.set(key, c);
  return c;
}
