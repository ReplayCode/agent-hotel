// Agents, what they do in response to Claude Code events, and drawing the room.
import { makeCanvas } from './gfx.js';
import {
  BUF_W, BUF_H, DOOR, DIRS, desks, stations, furniture, findPath, tileC, isWalkable,
  randomFloorTile, freeNeighbor, buildBackground,
} from './room.js';
import {
  makePersona, getSprite, actionText, voiced, CHITCHAT, GREETINGS, THANKS, rng,
  SPRITE_W, SPRITE_H, FOOT_X, FOOT_Y,
} from './avatar.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pickOne = (arr) => arr[Math.floor(Math.random() * arr.length)];
const basename = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';
// Messages that ask for a recap: the reply opens as a formatted report window.
export const SUMMARY_RE = /\b(summar(y|ies|ise|ize|ised|ized|ising|izing)|recap|wrap[- ]?up|change ?log|list of (the )?changes|what (did|have) you (change|changed|do|done))\b/i;

export const ICONS = {
  files: '📂', desk: '✏️', terminal: '💻', library: '🌐', whiteboard: '📋', phone: '📞',
  think: '💭', wait: '❗', done: '✅', idle: '☕', sleep: '💤', helper: '🤝',
};

export function stationFor(name) {
  if (/^(Read|Grep|Glob|LS|NotebookRead)$/.test(name)) return 'files';
  if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(name)) return 'desk';
  if (/^(Bash|PowerShell|BashOutput|KillShell|KillBash|Monitor)$/.test(name)) return 'terminal';
  if (/^(WebSearch|WebFetch)$/.test(name)) return 'library';
  if (/Todo|^Task(Create|Update|List|Get|Stop)$|plan/i.test(name)) return 'whiteboard';
  if (name.startsWith('mcp__')) return 'phone';
  return 'desk';
}

// A four-line conversation (a, b, a, b). Agents talk about what they've actually been doing.
function smallTalk(a, b) {
  const first = (x) => x.name.split(' ')[0];
  const chit = (x) => pickOne(CHITCHAT[x.persona.voice] || CHITCHAT.deadpan);
  const brag = (x) => {
    const s = x.stats;
    const opts = [];
    if (s.edits) opts.push(`I've made ${s.edits} edit${s.edits === 1 ? '' : 's'}${x.lastFile ? `, mostly in ${x.lastFile}` : ''}.`);
    if (s.cmds) opts.push(`Ran ${s.cmds} command${s.cmds === 1 ? '' : 's'} in the server room today.`);
    if (s.reads > 5) opts.push(`I've read ${s.reads} files. My eyes hurt.`);
    if (s.web) opts.push(`Spent some time in the library looking things up.`);
    if (x.cost && x.cost.usd >= 1) opts.push(`I've burned through $${x.cost.usd.toFixed(2)} of tokens. Oops.`);
    if (x.ctx && x.ctx.pct >= 70) opts.push(`My head is ${x.ctx.pct}% full. Might need a tidy-up soon.`);
    return opts.length ? pickOne(opts) : chit(x);
  };
  if (a.project && a.project === b.project) {
    return [
      pickOne([`You on ${a.project} too, ${first(b)}?`, `How's ${a.project} treating you, ${first(b)}?`, `Team ${a.project}, reporting in!`]),
      brag(b),
      a.lastFile && a.lastFile === b.lastFile ? `Same! We should coordinate on ${a.lastFile}.` : brag(a),
      chit(b),
    ];
  }
  return [
    b.project ? `What are you working on, ${first(b)}? ${b.project}?` : `Busy day, ${first(b)}?`,
    brag(b),
    a.project ? `I'm on ${a.project}. ${brag(a)}` : chit(a),
    chit(b),
  ];
}

// ------------------------------------------------------------ agent
class Agent {
  constructor(world, opts) {
    this.world = world;
    this.key = opts.key;
    this.sid = opts.sid;
    this.sub = opts.sub || null;
    this.parent = opts.parent || null;
    this.hosted = !!opts.hosted;
    this.cwd = opts.cwd || '';
    this.agentType = opts.agentType || null;
    this.description = opts.description || '';
    this.persona = makePersona(opts.sub ? opts.sid + opts.sub : opts.sid, { sub: !!opts.sub, agentType: opts.agentType });
    this.x = DOOR.x; this.y = DOOR.y;
    this.dir = 0; this.pose = 'stand'; this.basePose = 'stand';
    this.path = []; this.onArrive = null;
    this.alpha = 0; this.fade = 1;
    this.gen = 0;
    this.mode = 'idle';        // idle | busy | leaving
    this.icon = null;
    this.waiting = false;
    this.busyHosted = false;
    this.bubbles = [];
    this.log = [];
    this.spot = null;          // station spot currently held
    this.desk = null;          // desk (main agents own one)
    this.lastEvent = Date.now();
    this.nextIdle = Date.now() + 3000 + Math.random() * 4000;
    this.anim = Math.random() * 10;
    this.chatPair = null;
    this.activeTool = null;
    this.subCount = 0;
    this.stats = { tools: 0, edits: 0, cmds: 0, reads: 0, web: 0 };
    this.lastFile = '';
    this.recentEdits = new Map(); // full path -> time this agent last edited it
    this.turnReplies = [];        // replies since the last message from you (for summary reports)
    this.summaryPending = false;
    this.cost = null;
    this.changeCount = 0;
    this.allow = [];
  }

  // Keep a little tally of the work, for the agents' small talk.
  countTool(ev) {
    const st = stationFor(ev.name);
    this.stats.tools++;
    if (st === 'desk' && ev.path) { this.stats.edits++; this.lastFile = basename(ev.path); this.recentEdits.set(ev.path, ev.ts || Date.now()); }
    else if (st === 'terminal') this.stats.cmds++;
    else if (st === 'files') { this.stats.reads++; if (ev.detail && /\.\w+$/.test(ev.detail)) this.lastFile = this.lastFile || ev.detail; }
    else if (st === 'library') this.stats.web++;
  }

  get name() { return this.persona.name; }
  get project() { return basename(this.cwd); }
  tile() { return { x: Math.round(this.x), y: Math.round(this.y) }; }
  walking() { return this.path.length > 0; }

  // Start a new behaviour; any older one sees alive() === false and stops.
  run(fn) {
    const g = ++this.gen;
    this.chatPair = null;
    const alive = () => this.gen === g && this.mode !== 'gone';
    fn(alive).catch((e) => console.warn(e));
  }

  walkTo(t) {
    if (this.onArrive) { this.onArrive(false); this.onArrive = null; }
    const from = this.tile();
    const path = findPath(from.x, from.y, t.x, t.y);
    if (!path) return Promise.resolve(false);
    if (!path.length) { this.x = t.x; this.y = t.y; return Promise.resolve(true); }
    this.path = path;
    return new Promise((res) => { this.onArrive = res; });
  }

  face(d) { this.dir = d; }
  faceToward(t) {
    const dx = t.x - this.x, dy = t.y - this.y;
    if (Math.abs(dx) >= Math.abs(dy)) this.dir = dx >= 0 ? 0 : 2; else this.dir = dy >= 0 ? 1 : 3;
  }

  releaseSpot() { if (this.spot) { this.spot.occupant = null; this.spot = null; } }
  claim(stationName) {
    const list = stations[stationName] || [];
    if (this.spot && list.includes(this.spot)) return this.spot;
    const free = list.filter((s) => !s.occupant);
    if (!free.length) return null;
    const me = this.tile();
    free.sort((a, b) => Math.abs(a.x - me.x) + Math.abs(a.y - me.y) - (Math.abs(b.x - me.x) + Math.abs(b.y - me.y)));
    this.releaseSpot();
    free[0].occupant = this;
    this.spot = free[0];
    return free[0];
  }

  deskSpot() {
    if (!this.desk) {
      const d = desks.find((x) => !x.owner);
      if (d) { d.owner = this; this.desk = d; }
    }
    if (this.desk) return { x: this.desk.chair.x, y: this.desk.chair.y, face: this.desk.face, pose: 'type' };
    // no desk free: stand near the parent's (or any) desk
    const anchor = this.parent?.desk?.chair || { x: 5, y: 7 };
    const n = freeNeighbor(anchor.x, anchor.y + 2, (x, y) => this.world.occupiedBy(x, y, this)) || randomFloorTile();
    return { ...n, face: 1, pose: 'work' };
  }

  // Tool chatter replaces the previous tool bubble instead of stacking up.
  say(text, tone = 'say', opts = {}) {
    if (!text) return;
    // bubbles stay short; the side panel log keeps the full text
    text = String(text).replace(/\s+/g, ' ').trim();
    if (text.length > 220) text = text.slice(0, 219) + '…';
    const life = opts.tool ? 4.5 : Math.min(14, 6 + text.length / 18);
    const lastB = this.bubbles[this.bubbles.length - 1];
    if (opts.tool && lastB && lastB.tool) { lastB.text = text; lastB.age = Math.min(lastB.age, 0.2); lastB.life = life; return; }
    this.bubbles.push({ text, tone, age: 0, life, tool: !!opts.tool });
    if (this.bubbles.length > 3) this.bubbles.shift();
  }

  addLog(entry) {
    this.log.push({ ts: Date.now(), ...entry });
    if (this.log.length > 200) this.log.shift();
    this.world.onChange(this);
  }

  // Go somewhere and do a thing there.
  work(station, icon) {
    this.mode = 'busy';
    this.icon = icon;
    this.run(async (alive) => {
      let s = station === 'desk' ? null : this.claim(station);
      if (!s) { this.releaseSpot(); s = this.deskSpot(); }
      this.basePose = 'stand';
      if (!(await this.walkTo(s)) || !alive()) return;
      this.face(s.face);
      this.basePose = s.pose;
    });
  }

  backToDesk(icon = ICONS.think) { this.releaseSpot(); this.work('desk', icon); }

  enter(instant) {
    if (instant) {
      const s = this.deskSpot();
      this.x = s.x; this.y = s.y; this.dir = s.face; this.basePose = s.pose; this.alpha = 1;
      return;
    }
    this.alpha = 0;
  }

  leave() {
    if (this.mode === 'leaving' || this.mode === 'gone') return;
    this.mode = 'leaving';
    this.icon = null;
    const g = ++this.gen;
    this.releaseSpot();
    if (this.desk) { this.desk.owner = null; this.desk = null; }
    (async () => {
      this.basePose = 'stand';
      await this.walkTo(DOOR);
      if (this.gen !== g) return;
      this.fade = -1;
    })();
  }

  update(dt, t) {
    this.anim += dt;
    this.alpha = Math.max(0, Math.min(1, this.alpha + this.fade * dt * 2.5));
    if (this.fade < 0 && this.alpha <= 0) { this.mode = 'gone'; return; }
    // movement
    if (this.path.length) {
      const nx = this.path[0];
      const dx = nx.x - this.x, dy = nx.y - this.y;
      const dist = Math.hypot(dx, dy);
      const step = this.persona.speed * dt;
      if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
        if (Math.abs(dx) > Math.abs(dy)) this.dir = dx > 0 ? 0 : 2; else this.dir = dy > 0 ? 1 : 3;
      }
      if (dist <= step) {
        this.x = nx.x; this.y = nx.y; this.path.shift();
        if (!this.path.length && this.onArrive) { const r = this.onArrive; this.onArrive = null; r(true); }
      } else { this.x += (dx / dist) * step; this.y += (dy / dist) * step; }
      this.pose = 'walk';
    } else {
      this.pose = this.waiting ? 'wave' : this.basePose;
    }
    // bubbles
    for (const b of this.bubbles) b.age += dt;
    this.bubbles = this.bubbles.filter((b) => b.age < b.life);
    // idle life
    if (this.mode === 'idle' && !this.walking() && !this.chatPair && t > this.nextIdle) this.idleTick(t);
  }

  idleTick(t) {
    this.nextIdle = t + 7000 + Math.random() * 9000;
    const quiet = t - this.lastEvent;
    if (this.sub) return;
    if (quiet > 20 * 60 * 1000) { // long quiet: nap at the desk
      this.icon = ICONS.sleep;
      if (this.spot) this.releaseSpot();
      const s = this.deskSpot();
      this.run(async (alive) => { this.basePose = 'stand'; if (await this.walkTo(s) && alive()) { this.face(s.face); this.basePose = 'sit'; } });
      return;
    }
    this.icon = ICONS.idle;
    const r = Math.random();
    if (r < 0.3 && this.world.tryChat(this)) return;
    if (r < 0.38 && this.world.tryVisit(this)) return;
    if (r < 0.45) {
      const s = this.claim('coffee');
      if (s) {
        this.run(async (alive) => {
          this.basePose = 'stand';
          if (!(await this.walkTo(s)) || !alive()) return;
          this.face(s.face); this.basePose = 'work';
          await sleep(2500);
          if (!alive()) return;
          this.basePose = 'stand';
          this.say(pickOne(['Coffee time!', 'Ahh, fresh brew.', 'Who drank the last of the oat milk?', 'Refuelled.']), 'chat');
        });
        return;
      }
    }
    if (r < 0.7) {
      const s = this.claim('sofa');
      if (s) { this.run(async (alive) => { this.basePose = 'stand'; if (await this.walkTo(s) && alive()) { this.face(s.face); this.basePose = 'sit'; } }); return; }
    }
    if (r < 0.85) {
      this.releaseSpot();
      const tgt = randomFloorTile();
      this.run(async (alive) => { this.basePose = 'stand'; await this.walkTo(tgt); if (alive()) this.basePose = 'stand'; });
      return;
    }
    const s = this.deskSpot();
    this.releaseSpot();
    this.run(async (alive) => { this.basePose = 'stand'; if (await this.walkTo(s) && alive()) { this.face(s.face); this.basePose = 'sit'; } });
  }
}

// ------------------------------------------------------------ world
export class World {
  constructor() {
    this.agents = new Map(); // key -> Agent
    this.bg = buildBackground();
    [this.buf, this.g] = makeCanvas(BUF_W, BUF_H);
    this.listeners = new Set();
    this.selected = null;
    this.hover = null;
    this.onNotice = () => {};  // (kind, agent, info): front-desk notifications, set by app.js
    this.onReport = () => {};  // (agent, markdown): a summary you asked for came in
    this.conflictSeen = new Map();
  }

  onChange(agent) { for (const f of this.listeners) f(agent); }
  mainKey(sid) { return 'm:' + sid; }
  subKey(sid, sub) { return 's:' + sid + ':' + sub; }
  list() { return [...this.agents.values()].filter((a) => a.mode !== 'gone'); }
  occupiedBy(x, y, me) { return this.list().some((a) => a !== me && Math.round(a.x) === x && Math.round(a.y) === y); }

  ensureMain(sid, info = {}, instant = false) {
    const k = this.mainKey(sid);
    let a = this.agents.get(k);
    if (a && a.mode !== 'gone' && a.mode !== 'leaving') {
      if (info.cwd) a.cwd = info.cwd;
      if (info.hosted !== undefined) a.hosted = !!info.hosted;
      if (info.linked !== undefined) a.linked = !!info.linked;
      return a;
    }
    a = new Agent(this, { key: k, sid, cwd: info.cwd, hosted: info.hosted });
    a.linked = !!info.linked;
    a.perms = [];
    a.ctx = info.ctx || null;
    a.cost = info.cost || null;
    a.changeCount = typeof info.changes === 'number' ? info.changes : 0;
    a.allow = Array.isArray(info.allow) ? info.allow : [];
    this.agents.set(k, a);
    a.enter(instant);
    if (!instant) {
      a.fade = 1;
      a.say(pickOne(['Hello hotel!', 'Morning, everyone!', 'Checking in!', 'Reporting for duty.']));
      a.addLog({ kind: 'system', text: `Checked in${a.project ? ' for ' + a.project : ''}` });
      a.backToDesk(ICONS.think);
      a.mode = 'idle';
    }
    return a;
  }

  ensureSub(sid, sub, info = {}, instant = false) {
    const k = this.subKey(sid, sub);
    let a = this.agents.get(k);
    if (a && a.mode !== 'gone') return a;
    const parent = this.ensureMain(sid, {}, instant);
    a = new Agent(this, { key: k, sid, sub, parent, agentType: info.agentType, description: info.description, cwd: parent.cwd });
    this.agents.set(k, a);
    parent.subCount++;
    a.mode = 'busy';
    if (instant) { a.enter(true); return a; }
    a.addLog({ kind: 'system', text: `Hired by ${parent.name}: ${info.description || ''}` });
    parent.addLog({ kind: 'spawn', text: `Briefed ${a.name} (${info.agentType || 'helper'}): ${info.description || ''}` });
    // walk in, get briefed by the parent at their desk, then get to work
    a.icon = ICONS.helper;
    a.run(async (alive) => {
      const pt = parent.tile();
      const meet = freeNeighbor(pt.x, pt.y, (x, y) => this.occupiedBy(x, y, a)) || pt;
      if (!(await a.walkTo(meet)) || !alive()) return;
      a.faceToward(parent);
      if (!parent.walking()) parent.faceToward(a);
      parent.say(`${a.name.split(' ')[1]}, ${info.description || 'can you help me?'}`);
      await sleep(1600);
      if (!alive()) return;
      a.say(pickOne(GREETINGS));
      await sleep(900);
      if (!alive()) return;
      a.backToDesk(ICONS.think);
    });
    return a;
  }

  actor(ev) {
    if (ev.sub) return this.ensureSub(ev.sid, ev.sub, {});
    return this.ensureMain(ev.sid);
  }

  // Two idle agents meet at the kitchen table. Colleagues on the same project talk shop.
  tryChat(a) {
    const free = this.list().filter((b) => b !== a && !b.sub && b.mode === 'idle' && !b.walking() && !b.chatPair);
    const partner = free.find((b) => b.project && b.project === a.project) || free[0];
    const [sa, sb] = stations.chat;
    if (!partner || sa.occupant || sb.occupant) return false;
    const script = smallTalk(a, partner);
    const pair = { a, b: partner };
    a.releaseSpot(); partner.releaseSpot();
    sa.occupant = a; sb.occupant = partner; a.spot = sa; partner.spot = sb;
    let ready = 0;
    const go = (who, s) => who.run(async (alive) => {
      who.chatPair = pair; who.basePose = 'stand';
      if (!(await who.walkTo(s)) || !alive()) return;
      who.face(s.face); ready++;
    });
    go(partner, sb);
    a.run(async (alive) => {
      a.chatPair = pair; a.basePose = 'stand';
      if (!(await a.walkTo(sa)) || !alive()) return;
      a.face(sa.face); ready++;
      for (let i = 0; i < 30 && ready < 2; i++) { await sleep(200); if (!alive() || partner.chatPair !== pair) return; }
      for (let i = 0; i < script.length; i++) {
        const sp = i % 2 ? partner : a;
        if (!alive() || partner.chatPair !== pair) return;
        sp.say(script[i], 'chat');
        await sleep(3000);
      }
      if (partner.chatPair === pair) { partner.chatPair = null; partner.nextIdle = Date.now() + 2000; }
      a.chatPair = null; a.nextIdle = Date.now() + 4000;
    });
    return true;
  }

  // An idle agent drops by a busy colleague on the same project, then wanders off again.
  tryVisit(a) {
    const busy = this.list().filter((b) => b !== a && !b.sub && b.mode === 'busy' && !b.walking() && b.project && b.project === a.project);
    if (!busy.length) return false;
    const b = pickOne(busy);
    const bt = b.tile();
    const meet = freeNeighbor(bt.x, bt.y, (x, y) => this.occupiedBy(x, y, a));
    if (!meet) return false;
    a.releaseSpot();
    a.run(async (alive) => {
      a.basePose = 'stand';
      if (!(await a.walkTo(meet)) || !alive()) return;
      a.faceToward(b);
      const first = b.name.split(' ')[0];
      a.say(pickOne([
        `Need a hand, ${first}?`,
        b.lastFile ? `How's ${b.lastFile} coming along?` : `How's it going over here?`,
        `Brought you a coffee, ${first} ☕`,
        `Don't forget to take a break, ${first}.`,
      ]), 'chat');
      await sleep(2600);
      if (!alive()) return;
      if (b.mode === 'busy') b.say(pickOne(['All good, thanks!', 'Nearly there!', 'Busy busy, catch you later!', 'You\'re a star.']), 'chat');
      await sleep(2000);
      if (alive()) a.nextIdle = Date.now() + 3000;
    });
    return true;
  }

  // Two different sessions editing the same file is worth a heads-up.
  checkConflict(a, file) {
    for (const b of this.list()) {
      if (b === a || b.sub || b.sid === a.sid) continue;
      const t = b.recentEdits.get(file);
      if (!t || Date.now() - t > 15 * 60 * 1000) continue;
      const key = [a.sid, b.sid].sort().join('|') + file;
      if (Date.now() - (this.conflictSeen.get(key) || 0) < 10 * 60 * 1000) continue;
      this.conflictSeen.set(key, Date.now());
      const name = basename(file);
      a.say(`Heads up ${b.name.split(' ')[0]}, I'm editing ${name} too!`, 'alert');
      setTimeout(() => b.say(pickOne(['Oh! Let\'s not step on each other\'s toes.', 'Yikes, careful with my changes!', 'Thanks for the warning!']), 'alert'), 1800);
      a.addLog({ kind: 'alert', text: `⚠ ${b.name} (${b.project || 'another session'}) also edited ${name} recently` });
      b.addLog({ kind: 'alert', text: `⚠ ${a.name} (${a.project || 'another session'}) is editing ${name} too` });
      this.onNotice('conflict', a, { other: b, file: name });
    }
  }

  // ---------------------------------------------------------- events from the server
  handle(ev, instant = false) {
    switch (ev.e) {
      case 'snapshot': {
        for (const a of this.agents.values()) a.mode = 'gone';
        this.agents.clear();
        for (const d of desks) d.owner = null;
        for (const list of Object.values(stations)) for (const s of list) s.occupant = null;
        this.limits = ev.limits || this.limits || null;
        for (const s of ev.sessions) {
          const a = this.ensureMain(s.sid, s, true);
          a.busyHosted = !!s.busy;
          a.lastEvent = s.lastTs || Date.now();
          for (const x of s.subs) this.ensureSub(s.sid, x.sub, x, true);
          for (const l of s.log) this.handle(l, true);
        }
        this.onChange(null);
        return;
      }
      case 'session': this.ensureMain(ev.sid, ev, instant); return;
      case 'rename': {
        for (const a of [...this.agents.values()]) {
          if (a.sid !== ev.from) continue;
          this.agents.delete(a.key);
          a.sid = ev.to;
          a.key = a.sub ? this.subKey(ev.to, a.sub) : this.mainKey(ev.to);
          this.agents.set(a.key, a);
        }
        this.onChange(null);
        return;
      }
      case 'toast': return;
    }
    if (!ev.sid) return;

    // Replayed history only fills the activity logs (and the small-talk tallies).
    if (instant) {
      const k = ev.sub ? this.subKey(ev.sid, ev.sub) : this.mainKey(ev.sid);
      const a = this.agents.get(k) || this.agents.get(this.mainKey(ev.sid));
      const entry = a && logEntry(ev, a);
      if (entry) a.log.push({ ts: ev.ts, ...entry });
      if (a && ev.e === 'tool') a.countTool(ev);
      if (a && !a.sub && ev.e === 'prompt') a.turnReplies = [];
      if (a && !a.sub && ev.e === 'say' && !ev.sub) a.turnReplies.push(ev.text);
      return;
    }

    if (ev.e === 'end') {
      for (const a of this.list()) if (a.sid === ev.sid) { a.say(pickOne(['Bye everyone!', 'Checking out.', 'See you later!'])); a.leave(); }
      return;
    }
    if (ev.e === 'spawn') { this.ensureSub(ev.sid, ev.sub, ev); return; }
    if (ev.e === 'linked') {
      const m = this.agents.get(this.mainKey(ev.sid));
      if (m) { m.linked = !!ev.linked; if (!ev.linked) m.perms = []; this.onChange(m); }
      return;
    }
    if (ev.e === 'ctx' || ev.e === 'cost' || ev.e === 'changes' || ev.e === 'allow') { // not activity: nobody wakes up
      const m = this.ensureMain(ev.sid);
      if (ev.e === 'ctx') m.ctx = ev.ctx;
      if (ev.e === 'cost') m.cost = ev.cost;
      if (ev.e === 'changes') m.changeCount = ev.count;
      if (ev.e === 'allow') m.allow = ev.allow || [];
      this.onChange(m);
      return;
    }

    const a = this.actor(ev);
    a.lastEvent = Date.now();
    if (a.parent) a.parent.lastEvent = Date.now();
    const entry = logEntry(ev, a);
    if (entry) a.addLog(entry);
    // a permission prompt answered in the terminal: work carries on, so drop the card
    if (a.perms && a.perms.length && /^(tool|toolDone|stop|prompt)$/.test(ev.e)) {
      // "declined" cards (hired agents) belong to a finished turn: late tool/stop events must not remove them.
      // They go when you answer, or when a new turn starts (a prompt).
      const drop = ev.e === 'prompt' ? a.perms : a.perms.filter((p) => !p.denied);
      if (drop.length) {
        a.perms = a.perms.filter((p) => !drop.includes(p));
        for (const p of drop) this.onNotice('permDone', a, { requestId: p.id });
        this.onChange(a);
      }
    }
    if (/^(tool|prompt|stop)$/.test(ev.e)) this.onNotice('active', a.parent || a, {}); // clears "waiting for you" cards

    switch (ev.e) {
      case 'compact':
        if (ev.phase === 'start') {
          a.compacting = true;
          a.say(ev.trigger === 'auto' ? 'My head is full… tidying up my notes 🧹' : pickOne(['Tidying up my memory… 🧹', 'Filing away old notes…', 'Making some room up here…']), 'alert');
          a.work('files', '🧹');
        } else {
          a.compacting = false;
          const k = (n) => (n >= 1000 ? Math.round(n / 1000) + 'k' : String(n));
          a.say(ev.before && ev.after ? `Much lighter! ${k(ev.before)} → ${k(ev.after)} tokens.` : 'Much lighter!', 'done');
          a.icon = ICONS.done;
          clearTimeout(a.returnTimer);
          a.returnTimer = setTimeout(() => { if (!a.activeTool) a.backToDesk(ICONS.think); }, 2500);
        }
        this.onChange(a);
        break;
      case 'perm':
        a.perms.push({ id: ev.requestId, tool: ev.tool, description: ev.description, preview: ev.preview, rule: ev.rule || null, denied: !!ev.denied });
        a.waiting = true;
        a.icon = ICONS.wait;
        a.say(ev.denied ? `I was blocked from using ${ev.tool}. ${ev.description || ''}` : `May I use ${ev.tool}? ${ev.description || ''}`, 'alert');
        this.onNotice('perm', a, { requestId: ev.requestId, tool: ev.tool, description: ev.description, rule: ev.rule || null, denied: !!ev.denied });
        this.onChange(a);
        break;
      case 'permDone':
        a.perms = a.perms.filter((p) => p.id !== ev.requestId);
        if (!a.perms.length) a.waiting = false;
        if (ev.auto) a.say(pickOne(['Pre-approved, carrying on ⚡', 'On the guest list ⚡', 'Already cleared ⚡']), 'done');
        else a.say(ev.behavior === 'allow' ? pickOne(['Thanks!', 'Great, carrying on.', 'On it!']) : pickOne(['Okay, I won’t.', 'Understood, skipping that.']), ev.behavior === 'allow' ? 'done' : 'warn');
        this.onNotice('permDone', a, { requestId: ev.requestId });
        this.onChange(a);
        break;
      case 'prompt':
        a.waiting = false;
        a.turnReplies = [];
        if (!a.sub) a.summaryPending = a.summaryPending || SUMMARY_RE.test(ev.text);
        a.say(ev.text, 'user');
        a.backToDesk(ICONS.think);
        // helpers from an earlier turn go home
        for (const s of this.list()) if (s.parent === a && Date.now() - s.lastEvent > 15000) s.leave();
        break;
      case 'tool': {
        a.waiting = false;
        clearTimeout(a.returnTimer);
        a.activeTool = ev.id;
        const st = stationFor(ev.name);
        a.countTool(ev);
        if (ev.path) (a.parent || a).recentEdits.set(ev.path, Date.now());
        if (ev.path) this.checkConflict(a.parent || a, ev.path);
        a.say(voiced(a.persona, actionText(ev.name, ev.detail)), 'say', { tool: true });
        if (ev.name === 'AskUserQuestion' || ev.name === 'ExitPlanMode') {
          a.waiting = true; a.icon = ICONS.wait;
          this.onNotice('wait', a, { text: ev.name === 'ExitPlanMode' ? 'has a plan ready for you to review.' : 'has a question for you.' });
          break;
        }
        a.work(st, ICONS[st] || ICONS.think);
        break;
      }
      case 'toolDone':
        if (ev.ok === false) a.say(pickOne(['Hmm, that failed.', 'Oops.', 'Well, that did not work.']), 'warn');
        if (a.activeTool === ev.id || !ev.id) a.activeTool = null;
        clearTimeout(a.returnTimer);
        a.returnTimer = setTimeout(() => { if (!a.activeTool && a.mode === 'busy') a.backToDesk(ICONS.think); }, 1800);
        break;
      case 'say':
        a.say(ev.text, ev.tone || 'say');
        if (!a.sub && ev.tone !== 'warn') a.turnReplies.push(ev.text);
        break;
      case 'notify':
        a.waiting = true;
        a.icon = ICONS.wait;
        a.say(ev.text, 'alert');
        // permission prompts already get their own card; idle reminders and the like come through here
        if (!a.perms.length) this.onNotice('wait', a, { text: ev.text });
        break;
      case 'stop': {
        a.waiting = false;
        clearTimeout(a.returnTimer);
        if (!a.sub) {
          const reply = a.turnReplies[a.turnReplies.length - 1] || '';
          if (a.summaryPending && reply) {
            // hotel-hosted agents may answer in several pieces: the report is everything since your message
            this.onReport(a, a.hosted ? a.turnReplies.join('\n\n') : reply);
          }
          a.summaryPending = false;
          this.onNotice('done', a, { text: reply });
        }
        if (!a.hosted && !ev.said) a.say(pickOne(['All done!', 'Done ✓', 'Finished. Your turn!', 'Ta-da!']), 'done');
        a.icon = ICONS.done;
        a.mode = 'idle';
        a.nextIdle = Date.now() + 6000;
        for (const s of this.list()) if (s.parent === a && Date.now() - s.lastEvent > 20000) s.leave();
        break;
      }
      case 'busy':
        a.busyHosted = !!ev.busy;
        if (ev.busy) { a.mode = 'busy'; a.icon = ICONS.think; }
        this.onChange(a);
        break;
      case 'queued':
        break;
      case 'subDone': {
        const parent = a.parent;
        a.icon = ICONS.done;
        a.run(async (alive) => {
          if (parent && parent.mode !== 'gone') {
            const pt = parent.tile();
            const meet = freeNeighbor(pt.x, pt.y, (x, y) => this.occupiedBy(x, y, a)) || pt;
            a.releaseSpot();
            a.basePose = 'stand';
            if (!(await a.walkTo(meet)) || !alive()) { a.leave(); return; }
            a.faceToward(parent);
            if (!parent.walking()) parent.faceToward(a);
            a.say(ev.summary ? `Done! ${ev.summary}` : 'All done, here you go!', 'done');
            await sleep(2200);
            parent.say(pickOne(THANKS).replace('{n}', a.name.split(' ')[1]));
            await sleep(1200);
          }
          a.leave();
        });
        break;
      }
    }
  }

  // ---------------------------------------------------------- drawing
  update(dt) {
    const t = Date.now();
    for (const [k, a] of this.agents) {
      a.update(dt, t);
      if (a.mode === 'gone') {
        this.agents.delete(k);
        if (this.selected === a) this.selected = null;
        this.onChange(null);
      }
    }
  }

  render(time) {
    const g = this.g;
    g.clearRect(0, 0, BUF_W, BUF_H);
    g.drawImage(this.bg, 0, 0);
    const items = [];
    const frame = Math.floor(time / 450) % 2;
    for (const f of furniture) items.push({ k: f.x + f.y, f });
    for (const a of this.list()) items.push({ k: a.x + a.y + 0.5, a });
    items.sort((p, q) => p.k - q.k);
    // shadows first so they never cover furniture
    for (const it of items) {
      if (!it.a) continue;
      const [cx, cy] = tileC(it.a.x, it.a.y);
      g.globalAlpha = 0.25 * it.a.alpha;
      g.fillStyle = '#000';
      g.fillRect(Math.round(cx) - 5, Math.round(cy) - 1, 10, 3);
      g.fillRect(Math.round(cx) - 7, Math.round(cy), 14, 1);
      g.globalAlpha = 1;
    }
    for (const it of items) {
      if (it.f) {
        const f = it.f, spr = f.frames[f.frames.length > 1 ? frame : 0];
        const [nx, ny] = tileC(f.x, f.y);
        g.drawImage(spr.canvas, Math.round(nx - spr.ax), Math.round(ny - 8 - spr.ay));
        continue;
      }
      const a = it.a;
      const animFrame = a.pose === 'walk' ? Math.floor(a.anim * 7) % 4 : Math.floor(a.anim * (a.pose === 'type' ? 5 : 3)) % 2;
      const spr = getSprite(a, a.dir, a.pose, animFrame);
      const [cx, cy] = tileC(a.x, a.y);
      a.screen = [Math.round(cx - FOOT_X), Math.round(cy - FOOT_Y)];
      g.globalAlpha = a.alpha;
      if (a === this.selected || a === this.hover) {
        g.globalAlpha = a.alpha * 0.9;
        g.filter = a === this.selected ? 'drop-shadow(0 0 1px #ffe066)' : 'brightness(1.15)';
      }
      g.drawImage(spr, a.screen[0], a.screen[1]);
      g.filter = 'none';
      g.globalAlpha = 1;
    }
  }

  pick(bx, by) {
    const list = this.list().filter((a) => a.screen).sort((p, q) => (q.x + q.y) - (p.x + p.y));
    for (const a of list) {
      const [sx, sy] = a.screen;
      if (bx >= sx + 3 && bx <= sx + SPRITE_W - 3 && by >= sy + 1 && by <= sy + SPRITE_H - 2) return a;
    }
    return null;
  }
}

export function logEntry(ev, a) {
  switch (ev.e) {
    case 'prompt': return { kind: 'user', text: ev.via === 'hotel' ? `💬 ${ev.text}` : ev.text };
    case 'perm': return { kind: 'alert', text: `Asked to use ${ev.tool}: ${ev.description || ''}` };
    case 'compact': return ev.phase === 'start'
      ? { kind: 'spawn', text: `🧹 Compacting context${ev.trigger === 'auto' ? ' (automatic)' : ''}…` }
      : { kind: 'done', text: ev.before && ev.after ? `🧹 Compacted: ${ev.before.toLocaleString()} → ${ev.after.toLocaleString()} tokens` : '🧹 Compacted' };
    case 'permDone':
      if (ev.auto) return { kind: 'done', text: `⚡ Auto-allowed ${ev.tool || ''} (rule: ${ev.auto})` };
      return { kind: ev.behavior === 'allow' ? 'done' : 'warn', text: ev.behavior === 'allow' ? 'You allowed it' : 'You denied it' };
    case 'tool': return { kind: 'tool', text: `${ev.name}${ev.detail ? ' · ' + ev.detail : ''}`, icon: ICONS[stationFor(ev.name)], full: ev.full ? `${ev.name} · ${ev.full}` : null };
    case 'toolDone': return ev.ok === false ? { kind: 'warn', text: `${ev.name || 'tool'} failed` } : null;
    case 'say': return { kind: ev.tone === 'warn' ? 'warn' : 'say', text: ev.text };
    case 'notify': return { kind: 'alert', text: ev.text };
    case 'stop': return { kind: 'done', text: 'Finished its turn' };
    case 'spawn': return { kind: 'spawn', text: `Hired a ${ev.agentType} helper: ${ev.description}` };
    case 'subDone': return { kind: 'done', text: ev.summary ? `Reported back: ${ev.summary}` : 'Reported back' };
    case 'queued': return { kind: 'user', text: `(queued) ${ev.text}` };
    default: return null;
  }
}

export { tileC, isWalkable, rng };
