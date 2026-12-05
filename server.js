#!/usr/bin/env node
// Agent Hotel server.
//  - POST /hook            Claude Code hook events (forwarded by hotel-hook.js)
//  - GET  /stream          Server-Sent Events feed for the browser
//  - POST /api/hosted      start a headless `claude -p` session you can chat with from the room
//  - POST /api/hosted/:sid/message | /stop
//  - POST /api/dismiss/:sid  remove a session's avatar from the room
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const readline = require('readline');
const { spawn, execFile } = require('child_process');

const PORT = Number(process.env.AGENT_HOTEL_PORT || 4747);
const PUBLIC = path.join(__dirname, 'public');
const DEBUG = !!process.env.AGENT_HOTEL_DEBUG;
const CLAUDE_BIN = process.env.CLAUDE_BIN || 'claude';
const SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');
const STALE_MS = 6 * 60 * 60 * 1000;

const clients = new Set();
const sessions = new Map(); // sid -> session state
const hosted = new Map();   // key -> hosted process record
const channels = new Map(); // id -> { id, pid, sid, res }: hotel-channel.js inside a terminal Claude Code session
const pidToSid = new Map(); // Claude Code process id -> its current session id (from hooks; changes on /clear)

// ---------------------------------------------------------------- saved state
// Plan limits, sessions (activity log, context, cost, changed files, allow rules) and hotel-hosted
// sessions are kept on disk, so restarting the hotel doesn't wipe the room.
const HOME_DIR = process.env.AGENT_HOTEL_HOME || path.join(os.homedir(), '.agent-hotel');
try { fs.mkdirSync(HOME_DIR, { recursive: true }); } catch { /* best effort */ }
const STATE_FILE = path.join(HOME_DIR, 'state.json');
const LEGACY_STATE_FILE = path.join(__dirname, '.hotel-state.json'); // pre-packaging location, read once
const LOG_MAX = 300;
let limits = null; // { five_hour: { used, resets_at }, seven_day: { used, resets_at }, updatedAt }

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; saveState(); }, 1500);
}
function stateJSON() {
  const out = { v: 2, limits, sessions: [], hosted: [], pids: [...pidToSid] };
  for (const s of sessions.values()) {
    if (s.ended || now() - s.lastTs > STALE_MS) continue;
    out.sessions.push({ sid: s.sid, cwd: s.cwd, hosted: s.hosted, lastTs: s.lastTs, ctx: s.ctx || null, cost: s.cost || null,
      transcript: s.transcript || null, allow: s.allow, log: s.log, changes: [...s.changes.values()] });
  }
  for (const r of hosted.values()) if (r.sid && sessions.has(r.sid)) out.hosted.push({ key: r.key, sid: r.sid, cwd: r.cwd, mode: r.mode, model: r.model, web: !!r.web, dirs: r.dirs || [], allow: r.allow || [] });
  return JSON.stringify(out);
}
function saveState(sync = false) {
  const data = stateJSON(), tmp = STATE_FILE + '.tmp';
  if (sync) { try { fs.writeFileSync(tmp, data); fs.renameSync(tmp, STATE_FILE); } catch { /* best effort */ } return; }
  fs.writeFile(tmp, data, (e) => { if (!e) fs.rename(tmp, STATE_FILE, () => {}); });
}
function loadState() {
  let st;
  try { st = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch {
    try { st = JSON.parse(fs.readFileSync(LEGACY_STATE_FILE, 'utf8')); } catch { return; /* first run */ }
  }
  limits = st.limits || null;
  for (const x of st.sessions || []) {
    if (!x.sid || now() - (x.lastTs || 0) > STALE_MS) continue;
    const s = newSession(x.sid, x.cwd, !!x.hosted);
    Object.assign(s, { lastTs: x.lastTs, ctx: x.ctx || null, cost: x.cost || null, transcript: x.transcript || null,
      allow: Array.isArray(x.allow) ? x.allow : [], log: Array.isArray(x.log) ? x.log.slice(-LOG_MAX) : [] });
    for (const c of x.changes || []) if (c && c.file) s.changes.set(c.file, c);
    sessions.set(s.sid, s);
  }
  for (const r of st.hosted || []) {
    if (r.sid && sessions.has(r.sid)) hosted.set(r.key, { key: r.key, sid: r.sid, cwd: r.cwd, mode: r.mode, model: r.model, web: !!r.web, dirs: Array.isArray(r.dirs) ? r.dirs : [], allow: Array.isArray(r.allow) ? r.allow : [], proc: null, queue: [] });
  }
  for (const [pid, sid] of st.pids || []) if (sessions.has(sid)) pidToSid.set(Number(pid), sid);
}

// ---------------------------------------------------------------- plan usage + context
// Plan limits (5-hour / weekly) come from the status line (terminal sessions) or from
// rate_limit_event messages (hotel-hosted sessions).
function setLimits(fiveHour, sevenDay) {
  const norm = (w) => (w && typeof w.used === 'number' ? { used: Math.max(0, Math.min(100, w.used)), resets_at: Number(w.resets_at) || null } : null);
  const next = { five_hour: norm(fiveHour) || limits?.five_hour || null, seven_day: norm(sevenDay) || limits?.seven_day || null, updatedAt: now() };
  if (!next.five_hour && !next.seven_day) return;
  limits = next;
  emit({ e: 'limits', limits });
}

// cost: { usd, tokensIn, tokensOut, linesAdded, linesRemoved } — totals for the whole session
function setCost(s, cost) {
  const prev = s.cost || {};
  const next = { ...prev, ...Object.fromEntries(Object.entries(cost).filter(([, v]) => typeof v === 'number' && isFinite(v))) };
  if (JSON.stringify(next) === JSON.stringify(prev)) return;
  s.cost = next;
  emit({ e: 'cost', sid: s.sid, cost: s.cost });
}

// ctx: { used, size, pct, model, approx } — tokens currently in the context window
function setCtx(s, ctx) {
  const prev = s.ctx;
  if (prev && prev.used === ctx.used && prev.size === ctx.size && prev.compacted === ctx.compacted) return;
  s.ctx = { ...ctx, ts: now() };
  emit({ e: 'ctx', sid: s.sid, ctx: s.ctx });
}
const usageTokens = (u) => (u ? (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) : 0);

// Fallback for sessions without the hotel status line: read the newest main-thread usage from the transcript.
function ctxFromTranscript(s, file) {
  if (!file || (s.ctx && s.ctx.source === 'statusline' && now() - s.ctx.ts < 5 * 60 * 1000)) return;
  fs.open(file, 'r', (err, fd) => {
    if (err) return;
    fs.fstat(fd, (e2, st) => {
      if (e2) return fs.close(fd, () => {});
      const len = Math.min(st.size, 512 * 1024);
      const buf = Buffer.alloc(len);
      fs.read(fd, buf, 0, len, st.size - len, () => {
        fs.close(fd, () => {});
        const lines = buf.toString('utf8').split('\n');
        for (let i = lines.length - 1; i >= 0; i--) {
          if (!lines[i].includes('"usage"')) continue;
          let m; try { m = JSON.parse(lines[i]); } catch { continue; }
          if (m.type !== 'assistant' || m.isSidechain || !m.message || !m.message.usage) continue;
          const used = usageTokens(m.message.usage);
          const size = s.ctx && s.ctx.size && s.ctx.source !== 'transcript' ? s.ctx.size : (s.ctxSize || null);
          setCtx(s, { used, size, pct: size ? Math.round((used / size) * 100) : null, model: m.message.model || '', source: 'transcript', approx: !size });
          return;
        }
      });
    });
  });
}

const channelSid = (c) => pidToSid.get(c.pid) || c.sid;
function channelFor(sid) {
  for (const c of channels.values()) if (channelSid(c) === sid) return c;
  return null;
}
function sendToChannel(c, obj) { c.res.write(`data: ${JSON.stringify(obj)}\n\n`); }

const now = () => Date.now();
// Full message text for the side panel: keeps line breaks, only caps runaway sizes.
// Speech bubbles shorten it themselves.
function full(s, n = 20000) {
  s = String(s ?? '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}
function trunc(s, n = 160) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}
function base(p) {
  const s = String(p || '');
  return s.split(/[\\/]/).filter(Boolean).pop() || s;
}
const isAgentTool = (n) => n === 'Task' || n === 'Agent';

// ---------------------------------------------------------------- events
const NOT_LOGGED = new Set(['session', 'ctx', 'linked', 'busy', 'cost', 'changes', 'allow']);
function emit(evt) {
  evt.ts = now();
  const s = evt.sid && sessions.get(evt.sid);
  if (s && !NOT_LOGGED.has(evt.e)) {
    s.log.push(evt);
    if (s.log.length > LOG_MAX) s.log.shift();
  }
  const line = `data: ${JSON.stringify(evt)}\n\n`;
  for (const res of clients) res.write(line);
  scheduleSave();
}

function newSession(sid, cwd, isHosted) {
  return { sid, cwd: cwd || '', hosted: isHosted, ended: false, lastTs: now(), subs: new Map(),
           agentMap: new Map(), rr: 0, log: [], busy: false, ctx: null, cost: null,
           changes: new Map(), pendingEdits: new Map(), pendingPerms: new Map(), allow: [], said: [] };
}

function ensureSession(sid, cwd, isHosted = false) {
  let s = sessions.get(sid);
  if (!s) {
    s = newSession(sid, cwd, isHosted);
    sessions.set(sid, s);
    emit({ e: 'session', sid, cwd: s.cwd, hosted: s.hosted, linked: !!channelFor(sid) });
  } else {
    if (cwd && !s.cwd) s.cwd = cwd;
    if (isHosted && !s.hosted) { s.hosted = true; emit({ e: 'session', sid, cwd: s.cwd, hosted: true }); }
    if (s.ended) { s.ended = false; emit({ e: 'session', sid, cwd: s.cwd, hosted: s.hosted, linked: !!channelFor(sid) }); }
  }
  s.lastTs = now();
  return s;
}

function summarizeTool(name, input) {
  input = input || {};
  switch (name) {
    case 'Read': case 'Edit': case 'MultiEdit': case 'Write':
    case 'NotebookRead': case 'NotebookEdit':
      return base(input.file_path || input.notebook_path);
    case 'Bash': case 'PowerShell': return simpleShell(input.command);
    case 'Grep': case 'Glob': return trunc(input.pattern, 50);
    case 'WebSearch': return trunc(input.query, 60);
    case 'WebFetch': try { return new URL(input.url).host; } catch { return trunc(input.url, 50); }
    case 'TodoWrite': return '';
    default:
      if (name.startsWith('mcp__')) return name.split('__')[1] || '';
      return trunc(input.description || input.command || input.file_path || input.query || input.url || '', 60);
  }
}

function textOf(x, depth = 0) {
  if (x == null || depth > 5) return '';
  if (typeof x === 'string') return x;
  if (Array.isArray(x)) return x.map((v) => textOf(v, depth + 1)).filter(Boolean).join(' ');
  if (typeof x === 'object') {
    if (typeof x.text === 'string') return x.text;
    if (x.content !== undefined) return textOf(x.content, depth + 1);
    if (typeof x.result === 'string') return x.result;
    if (typeof x.output === 'string') return x.output;
  }
  return '';
}

// ---------------------------------------------------------------- what changed (files edited per session)
const EDIT_TOOLS = /^(Edit|MultiEdit|Write|NotebookEdit)$/;
const editPath = (input) => String((input && (input.file_path || input.notebook_path)) || '');
function clip(t, n = 6000) { t = String(t ?? ''); return t.length > n ? t.slice(0, n) + '\n… (cut)' : t; }

function recordEdit(s, name, input) {
  const file = editPath(input);
  if (!file) return;
  let c = s.changes.get(file);
  if (!c) {
    if (s.changes.size >= 300) return;
    c = { file, edits: 0, writes: 0, hunks: [], first: now(), ts: 0 };
    s.changes.set(file, c);
  }
  c.edits++;
  c.ts = now();
  if (name === 'Write') { c.writes++; c.hunks.push({ kind: 'write', new: clip(input.content) }); }
  else if (name === 'MultiEdit') for (const e of input.edits || []) c.hunks.push({ kind: 'edit', old: clip(e.old_string), new: clip(e.new_string) });
  else if (name === 'NotebookEdit') c.hunks.push({ kind: 'edit', old: '', new: clip(input.new_source) });
  else c.hunks.push({ kind: 'edit', old: clip(input.old_string), new: clip(input.new_string) });
  if (c.hunks.length > 25) c.hunks.splice(0, c.hunks.length - 25);
  emit({ e: 'changes', sid: s.sid, count: s.changes.size });
}

// Diffs for the changed files, from git when the folder is a repository. Callback gets { file: diffText }.
function gitDiffs(cwd, files, cb) {
  const opts = { timeout: 8000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 };
  if (!cwd || !files.length) return cb({});
  execFile('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], opts, (e, top) => {
    if (e) return cb({});
    top = String(top).trim();
    const run = (args, next) => execFile('git', ['-C', cwd, ...args, '--', ...files.slice(0, 150)], opts, (err, out) => next(err ? '' : String(out)));
    run(['diff', '--no-color', 'HEAD'], (out) => {
      const parse = (text) => {
        const map = {};
        const norm = (f) => (process.platform === 'win32' ? path.resolve(f).toLowerCase() : path.resolve(f));
        const want = new Map(files.map((f) => [norm(f), f]));
        for (const part of text.split(/^(?=diff --git )/m)) {
          const m = part.match(/^diff --git a\/(.+?) b\/(.+)$/m);
          if (!m) continue;
          const key = want.get(norm(path.join(top, m[2])));
          if (key) map[key] = part.trimEnd();
        }
        return map;
      };
      if (out) return cb(parse(out));
      run(['diff', '--no-color'], (out2) => cb(parse(out2))); // repo with no commits yet
    });
  });
}

// ---------------------------------------------------------------- "always allow" rules
// A rule is { tool, cmd? }. Shell rules cover one simple command (e.g. `npm test`, `git status`);
// anything chained (&&, |, ;, $(…)) or a preview that was cut short always asks again.
const SHELL_TOOLS = /^(Bash|PowerShell)$/;
const MULTI_WORD = new Set(['git', 'npm', 'npx', 'pnpm', 'yarn', 'node', 'python', 'python3', 'py', 'pip', 'cargo', 'go', 'docker', 'gh', 'dotnet', 'deno', 'bun', 'make', 'kubectl', 'uv']);
function shellCommand(preview) {
  try { const o = JSON.parse(preview); if (o && typeof o.command === 'string') return o.command; } catch { /* not complete JSON */ }
  return null;
}
function stripCd(cmd) { return cmd.trim().replace(/^(cd\s+("[^"]*"|'[^']*'|[^\s;&|]+)\s*(&&|;)\s*)+/, ''); }
function simpleCommand(cmd) { return !/&&|\|\||[;|`\n]|\$\(|>|</.test(stripCd(cmd)); }
function cmdWords(cmd) {
  const words = stripCd(cmd).split(/\s+/).filter(Boolean);
  if (words.length) words[0] = words[0].replace(/^.*[\\/]/, '').replace(/\.(exe|cmd)$/i, '');
  return words;
}
function commandHead(cmd) {
  const words = cmdWords(cmd);
  if (!words.length) return '';
  const first = words[0];
  return MULTI_WORD.has(first.toLowerCase()) && words[1] && /^[a-z][\w:.-]*$/i.test(words[1]) ? `${first} ${words[1]}` : first;
}
// The short version of a shell command for the activity log: drop the leading "cd folder &&", name a script
// instead of dumping it, and say how many more steps follow. The whole command stays one click (or the Details switch) away.
function simpleShell(cmd) {
  const c = stripCd(String(cmd || ''));
  let parts = c.split(/\s*(?:&&|\|\||;|\||\n)\s*/).map((x) => x.trim()).filter(Boolean);
  const real = parts.filter((x) => !/^(export|set|\$env:)\S*\s/i.test(x));
  if (real.length) parts = real;
  if (!parts.length) return trunc(c, 60);
  const heredoc = /<<-?\s*['"]?\w+/.test(c);
  const head = heredoc ? commandHead(parts[0].replace(/<<.*$/s, '')) + ' script' : trunc(parts[0], 60);
  const more = parts.length - 1;
  return head + (more > 0 && !heredoc ? ' (+' + more + ' more step' + (more === 1 ? '' : 's') + ')' : '');
}
function ruleFor(tool, preview) {
  if (!tool) return null;
  if (!SHELL_TOOLS.test(tool)) return { tool };
  const cmd = shellCommand(preview);
  if (!cmd || !simpleCommand(cmd)) return null;
  const head = commandHead(cmd);
  return head ? { tool, cmd: head } : null;
}
const ruleLabel = (r) => (r.cmd ? `${r.tool}: ${r.cmd}` : r.tool);
function ruleMatches(r, tool, preview) {
  if (r.tool !== tool) return false;
  if (!r.cmd) return true;
  const cmd = shellCommand(preview);
  if (!cmd || !simpleCommand(cmd)) return false;
  const w = cmdWords(cmd);
  return r.cmd.split(' ').every((x, i) => (i === 0 ? (w[0] || '').toLowerCase() === x.toLowerCase() : w[i] === x));
}

// ---------------------------------------------------------------- assistant text from the transcript
// Terminal sessions only report their final reply (Stop hook). Text written between tool calls is
// picked up from the transcript as it grows, so the hotel shows it too.
const SAID_MAX = 30;
function sayOnce(s, text, extra = {}) {
  const t = full(text);
  if (!t) return false;
  const key = t.slice(0, 500);
  if (s.said.includes(key)) return false;
  s.said.push(key);
  if (s.said.length > SAID_MAX) s.said.shift();
  emit({ e: 'say', sid: s.sid, text: t, ...extra });
  return true;
}
// Synchronous on purpose (it only reads what's new since last time), so text lands in the log
// before the tool call that follows it.
function tailTranscript(s) {
  const file = s.transcript;
  if (!file) return;
  let fd = null;
  try {
    const size = fs.statSync(file).size;
    if (s.tOffset == null || size < s.tOffset) { s.tOffset = size; return; } // start from now
    const len = Math.min(size - s.tOffset, 4 * 1024 * 1024);
    if (len <= 0) return;
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(len);
    const n = fs.readSync(fd, buf, 0, len, s.tOffset);
    const end = buf.lastIndexOf(0x0a, n - 1);
    if (end < 0) return; // no complete line yet
    s.tOffset += end + 1;
    for (const line of buf.slice(0, end).toString('utf8').split('\n')) {
      if (!line.includes('"assistant"')) continue;
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.type !== 'assistant' || m.isSidechain || !Array.isArray(m.message?.content)) continue;
      for (const c of m.message.content) if (c.type === 'text' && c.text && c.text.trim()) sayOnce(s, c.text);
    }
  } catch { /* transcript not there (yet) */ } finally {
    if (fd != null) try { fs.closeSync(fd); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------- subagents
const openSubs = (s) => [...s.subs.values()].filter((x) => !x.done);

function openSub(s, toolId, agentType, description) {
  toolId = toolId || 'sub-' + crypto.randomUUID();
  if (s.subs.has(toolId)) return toolId;
  s.subs.set(toolId, { toolId, agentType: agentType || 'general-purpose', description: description || '', agentId: null, done: false });
  emit({ e: 'spawn', sid: s.sid, sub: toolId, agentType: agentType || 'general-purpose', description: trunc(description, 90) });
  return toolId;
}

function closeSub(s, toolId, summary) {
  const sub = s.subs.get(toolId);
  if (!sub || sub.done) return;
  sub.done = true;
  emit({ e: 'subDone', sid: s.sid, sub: toolId, summary: trunc(summary, 150) });
}

function bindAgent(s, agentId) {
  if (!agentId) return null;
  if (s.agentMap.has(agentId)) return s.agentMap.get(agentId);
  const sub = openSubs(s).find((x) => !x.agentId);
  if (!sub) return null;
  sub.agentId = agentId;
  s.agentMap.set(agentId, sub.toolId);
  return sub.toolId;
}

// Which avatar did a hook event come from? Hooks fired inside a subagent carry agent_id.
function resolveSub(s, p) {
  if (p.agent_id) return bindAgent(s, p.agent_id);
  return null;
}

function toolEvent(s, sub, id, name, input) {
  const ev = { e: 'tool', sid: s.sid, sub, id, name, detail: summarizeTool(name, input) };
  if (EDIT_TOOLS.test(name)) ev.path = editPath(input);
  // the log shows the short version; the full command opens when you click it
  if (SHELL_TOOLS.test(name) && input && typeof input.command === 'string' && input.command.trim() !== ev.detail) ev.full = clip(input.command, 4000);
  return ev;
}

// ---------------------------------------------------------------- hook ingestion
function ingestHook(p) {
  const sid = p.session_id;
  if (!sid) return;
  if (DEBUG) {
    const slim = JSON.stringify(p, (k, v) => (typeof v === 'string' && v.length > 300 ? v.slice(0, 300) + '…' : v));
    fs.appendFile(path.join(HOME_DIR, 'hook-debug.jsonl'), slim + '\n', () => {});
  }
  const known = sessions.get(sid);
  if (known && known.hosted) return; // hosted sessions are reported from their own output stream
  const ev = p.hook_event_name;
  // Track which Claude Code process owns this session, so a chat channel follows it across /clear.
  if (p.claude_pid) {
    const pid = Number(p.claude_pid);
    const prev = pidToSid.get(pid);
    if (prev !== sid) {
      pidToSid.set(pid, sid);
      const c = [...channels.values()].find((x) => x.pid === pid);
      if (c) {
        if (prev && sessions.has(prev)) emit({ e: 'linked', sid: prev, linked: false });
        if (ev !== 'SessionEnd') { ensureSession(sid, p.cwd, false); emit({ e: 'linked', sid, linked: true }); }
      }
    }
  }
  if (ev === 'SessionEnd') {
    if (!known) return;
    for (const sub of openSubs(known)) closeSub(known, sub.toolId, '');
    known.ended = true;
    emit({ e: 'end', sid });
    return;
  }
  const s = ensureSession(sid, p.cwd, false);
  if (p.transcript_path && p.transcript_path !== s.transcript) { s.transcript = p.transcript_path; s.tOffset = null; }
  tailTranscript(s);
  if (ev === 'Stop' || ev === 'SessionStart' || (ev === 'PostToolUse' && now() - (s.ctxPoll || 0) > 15000)) {
    s.ctxPoll = now();
    ctxFromTranscript(s, s.transcript);
  }
  switch (ev) {
    case 'PreCompact':
      emit({ e: 'compact', sid, phase: 'start', trigger: p.trigger || '' });
      break;
    case 'PostCompact':
      emit({ e: 'compact', sid, phase: 'done', trigger: p.trigger || '' });
      if (s.ctx) setCtx(s, { ...s.ctx, used: null, pct: null, compacted: true });
      break;
    case 'UserPromptSubmit': {
      // Channel messages arrive wrapped in <channel source="..."> tags. Ones from the hotel were already
      // shown when they were sent (see /api/session/:sid/message), so skip them; unwrap any others.
      const raw = String(p.prompt || '');
      const wrapped = raw.match(/^\s*<channel\b([^>]*)>([\s\S]*?)<\/channel>\s*$/);
      if (wrapped && /source="agent-hotel"/.test(wrapped[1])) break;
      emit({ e: 'prompt', sid, text: full(wrapped ? wrapped[2] : raw) });
      break;
    }
    case 'PreToolUse': {
      const sub = resolveSub(s, p);
      if (isAgentTool(p.tool_name)) openSub(s, p.tool_use_id, p.tool_input?.subagent_type, p.tool_input?.description);
      else emit(toolEvent(s, sub, p.tool_use_id, p.tool_name, p.tool_input));
      break;
    }
    case 'PostToolUse':
    case 'PostToolUseFailure': {
      if (isAgentTool(p.tool_name)) {
        const id = p.tool_use_id && s.subs.has(p.tool_use_id) ? p.tool_use_id : openSubs(s)[0]?.toolId;
        if (id) closeSub(s, id, textOf(p.tool_response));
      } else {
        const r = p.tool_response;
        const failed = ev === 'PostToolUseFailure' || (r && typeof r === 'object' && (r.is_error || r.error || r.success === false));
        if (!failed && EDIT_TOOLS.test(p.tool_name)) recordEdit(s, p.tool_name, p.tool_input);
        emit({ e: 'toolDone', sid, sub: resolveSub(s, p), id: p.tool_use_id, name: p.tool_name, ok: !failed });
      }
      break;
    }
    case 'Notification':
      emit({ e: 'notify', sid, text: trunc(p.message || 'Claude needs your attention', 140), kind: p.notification_type || '' });
      break;
    case 'Stop': {
      const reply = p.last_assistant_message && full(textOf(p.last_assistant_message));
      if (reply) sayOnce(s, reply); // may already have come in from the transcript
      emit({ e: 'stop', sid, said: !!reply });
      break;
    }
    case 'SubagentStart':
      bindAgent(s, p.agent_id);
      break;
    case 'SubagentStop': {
      const id = p.agent_id && s.agentMap.get(p.agent_id);
      if (id) closeSub(s, id, textOf(p.last_assistant_message));
      break;
    }
    default:
      break; // SessionStart etc: ensureSession above is enough
  }
}

// ---------------------------------------------------------------- folder picker
// The browser can't give a page a real folder path, so the hire dialog browses folders through the server
// (which only listens on this machine). '::drives' lists drive letters on Windows.
function listDir(q) {
  if (q === '::drives' && process.platform === 'win32') {
    const dirs = [];
    for (let c = 65; c <= 90; c++) {
      const d = String.fromCharCode(c) + ':\\';
      try { if (fs.existsSync(d)) dirs.push({ name: d.slice(0, 2), path: d }); } catch { /* unreadable drive */ }
    }
    return { path: '', parent: null, dirs };
  }
  let p = String(q || '').trim();
  try { if (!p || !fs.statSync(p).isDirectory()) p = os.homedir(); } catch { p = os.homedir(); }
  p = path.resolve(p);
  const dirs = [];
  for (const e of fs.readdirSync(p, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name.startsWith('$')) continue;
    let isDir = e.isDirectory();
    if (!isDir && e.isSymbolicLink()) { try { isDir = fs.statSync(path.join(p, e.name)).isDirectory(); } catch { /* broken link */ } }
    if (isDir) dirs.push({ name: e.name, path: path.join(p, e.name) });
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const up = path.dirname(p);
  return { path: p, parent: up !== p ? up : process.platform === 'win32' ? '::drives' : null, dirs: dirs.slice(0, 500) };
}

// ---------------------------------------------------------------- "declined" cards for hired agents
// A hired agent runs headless (`claude -p`), so a tool that needs approval is just declined. Claude reports those
// declines in its final `result` message; each one becomes a card in the hotel. Allowing it adds the permission to
// the agent's launch flags (--allowedTools / --add-dir) and resumes the agent with a nudge to retry.
// On Windows the flags go through a shell, so anything taken from the model's tool input is checked first.
const winArg = (a) => (process.platform === 'win32' && /[\s()*]/.test(a) ? `"${a}"` : a);
const safeArg = (a) => typeof a === 'string' && a.length > 0 && a.length < 300 && !/["'`%^&|<>!$;,\r\n]/.test(a) && !a.endsWith('\\');
const FILE_TOOLS = /^(Read|Edit|MultiEdit|Write|NotebookEdit|Glob|Grep)$/;
const WRITE_TOOLS = /^(Edit|MultiEdit|Write|NotebookEdit)$/;
function isInside(base, p) {
  const rel = path.relative(path.resolve(base), path.resolve(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
function grantFor(rec, tool, input) {
  input = input && typeof input === 'object' ? input : {};
  if (SHELL_TOOLS.test(tool)) {
    const cmd = typeof input.command === 'string' ? input.command : '';
    if (!cmd || !simpleCommand(cmd)) return null; // chained / piped / redirected: too broad to allow in one click
    const head = commandHead(cmd);
    if (!head || !/^[\w.-]+( [\w:.-]+)?$/.test(head)) return null;
    return { key: `${tool}:${head}`, label: `${tool}: ${head}`, specs: [`${tool}(${head}:*)`], dirs: [] };
  }
  if (FILE_TOOLS.test(tool)) {
    const p0 = String(input.file_path || input.notebook_path || input.path || '');
    const g = { key: tool, label: tool, specs: WRITE_TOOLS.test(tool) ? [tool] : [], dirs: [] };
    if (p0 && path.isAbsolute(p0) && ![rec.cwd, ...(rec.dirs || [])].some((d) => isInside(d, p0))) {
      let dir = p0;
      try { if (!fs.statSync(p0).isDirectory()) dir = path.dirname(p0); } catch { dir = path.dirname(p0); }
      dir = path.resolve(dir);
      if (path.dirname(dir) === dir || !safeArg(dir)) return null; // never offer a whole drive
      try { if (!fs.statSync(dir).isDirectory()) return null; } catch { return null; }
      g.dirs = [dir]; g.key = 'dir:' + dir; g.label = `${tool} in ${dir}`;
    }
    return g.specs.length || g.dirs.length ? g : null;
  }
  return /^[\w.-]+$/.test(tool) ? { key: tool, label: tool, specs: [tool], dirs: [] } : null;
}
function offerDenials(rec, s, denials) {
  const seen = new Set();
  let shown = 0, skipped = 0;
  for (const d of denials.slice(0, 20)) {
    const tool = String(d.tool_name || '');
    if (/^(ExitPlanMode|AskUserQuestion)$/.test(tool)) continue; // these are always declined in headless mode; nothing to allow
    const input = d.tool_input && typeof d.tool_input === 'object' ? d.tool_input : {};
    const preview = trunc(String(input.command || input.file_path || input.path || input.url || input.query || ''), 300);
    const g = grantFor(rec, tool, input);
    if (!g) { if (tool && skipped++ < 3) emit({ e: 'say', sid: s.sid, tone: 'warn', text: `⚠ ${tool} was declined${preview ? ': ' + preview : ''}. It is too broad to allow in one click; ask for smaller steps.` }); continue; }
    const have = g.specs.every((x) => (rec.allow || []).includes(x)) && g.dirs.every((x) => (rec.dirs || []).includes(x));
    if (seen.has(g.key) || have || shown >= 5) continue;
    seen.add(g.key); shown++;
    const requestId = 'd-' + crypto.randomUUID().slice(0, 8);
    s.pendingPerms.set(requestId, { tool, preview, rule: null, grant: g });
    emit({ e: 'perm', sid: s.sid, requestId, tool: trunc(tool, 40), description: 'It was declined because nobody could approve it. Allow it and I will carry on.',
           preview, rule: g.label, denied: true });
  }
}

// ---------------------------------------------------------------- hosted sessions (claude -p)
function startHosted({ cwd, prompt, mode, model, web, dirs }) {
  const rec = { key: 'h-' + crypto.randomUUID().slice(0, 8), sid: null, cwd, mode: mode || 'default', model, web: !!web, dirs: dirs || [], proc: null, queue: [] };
  hosted.set(rec.key, rec);
  runTurn(rec, prompt);
  return rec;
}

function runTurn(rec, text, opts = {}) {
  rec.pendingPrompt = opts.quiet ? null : text;
  const args = ['-p', '--output-format', 'stream-json', '--verbose'];
  if (rec.mode && rec.mode !== 'default') args.push('--permission-mode', rec.mode);
  if (rec.model) args.push('--model', rec.model);
  // Headless sessions can't ask, so without this web search / fetch would just be declined.
  // Permissions the user granted from "declined" cards: "always" ones stay on rec.allow / rec.dirs, "once" ones last one turn.
  const allow = [...new Set([...(rec.web ? ['WebSearch', 'WebFetch'] : []), ...(rec.allow || []), ...(rec.onceAllow || [])])].filter(safeArg);
  const dirs = [...new Set([...(rec.dirs || []), ...(rec.onceDirs || [])])].filter(safeArg);
  rec.onceAllow = []; rec.onceDirs = []; rec.granted = [];
  if (allow.length) args.push('--allowedTools', winArg(allow.join(',')));
  for (const d of dirs) args.push('--add-dir', winArg(d));
  if (rec.sid) args.push('--resume', rec.sid);
  const proc = spawn(CLAUDE_BIN, args, {
    cwd: rec.cwd,
    shell: process.platform === 'win32',
    windowsHide: true,
    env: { ...process.env, AGENT_HOTEL_HOSTED: '1' },
  });
  rec.proc = proc;
  const s = rec.sid && sessions.get(rec.sid);
  if (s) {
    for (const [id, p] of s.pendingPerms) if (p.grant) s.pendingPerms.delete(id); // old "declined" cards are stale now
    s.busy = true;
    if (!opts.quiet) emit({ e: 'prompt', sid: rec.sid, text: full(text) });
    emit({ e: 'busy', sid: rec.sid, busy: true });
    rec.pendingPrompt = null;
  }
  proc.stdin.on('error', () => {});
  proc.stdin.end(text);
  readline.createInterface({ input: proc.stdout }).on('line', (line) => {
    let m;
    try { m = JSON.parse(line); } catch { return; }
    try { handleStream(rec, m); } catch (e) { console.error('stream error', e); }
  });
  let err = '';
  proc.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
  proc.on('error', (e) => { err += String(e.message || e); });
  proc.on('close', (code) => {
    rec.proc = null;
    const s2 = rec.sid && sessions.get(rec.sid);
    if (!rec.sid) {
      emit({ e: 'toast', text: 'Could not start claude: ' + trunc(err || 'exit code ' + code, 220) });
      hosted.delete(rec.key);
      return;
    }
    if (code && s2) emit({ e: 'say', sid: rec.sid, text: '⚠ ' + trunc(err || 'claude exited with code ' + code, 160), tone: 'warn' });
    if (s2) { s2.busy = false; emit({ e: 'busy', sid: rec.sid, busy: false }); }
    const next = rec.queue.shift();
    if (next) runTurn(rec, next, { quiet: next === '/compact' });
  });
}

function handleStream(rec, m) {
  if (m.type === 'system' && m.subtype === 'init') {
    const sid = m.session_id;
    if (rec.sid && rec.sid !== sid) {
      const old = sessions.get(rec.sid);
      sessions.delete(rec.sid);
      if (old) { old.sid = sid; sessions.set(sid, old); }
      emit({ e: 'rename', from: rec.sid, to: sid });
    }
    rec.sid = sid;
    const s = ensureSession(sid, rec.cwd, true);
    s.busy = true;
    emit({ e: 'busy', sid, busy: true });
    if (rec.pendingPrompt) { emit({ e: 'prompt', sid, text: full(rec.pendingPrompt) }); rec.pendingPrompt = null; }
    return;
  }
  const s = rec.sid && sessions.get(rec.sid);
  if (!s) return;
  s.lastTs = now();
  const parent = m.parent_tool_use_id || null;
  const sub = parent && s.subs.has(parent) ? parent : null;
  if (m.type === 'rate_limit_event') {
    const w = m.rate_limit_info && m.rate_limit_info.unifiedWindows;
    if (w) {
      const conv = (x) => (x && typeof x.utilization === 'number' ? { used: x.utilization * 100, resets_at: x.resetsAt } : null);
      setLimits(conv(w.five_hour), conv(w.seven_day));
    }
    return;
  }
  if (m.type === 'system' && m.subtype === 'compact_boundary') {
    const md = m.compact_metadata || {};
    const size = s.ctxSize || (s.ctx && s.ctx.size) || null;
    const used = typeof md.post_tokens === 'number' ? md.post_tokens : null;
    emit({ e: 'compact', sid: s.sid, phase: 'done', trigger: md.trigger || 'manual', before: md.pre_tokens, after: md.post_tokens });
    setCtx(s, { used, size, pct: used != null && size ? Math.round((used / size) * 100) : null, model: s.ctx?.model || '', source: 'hosted', compacted: true });
    return;
  }
  if (m.type === 'assistant' && !parent && m.message && m.message.usage) {
    const used = usageTokens(m.message.usage);
    const size = s.ctxSize || null;
    setCtx(s, { used, size, pct: size ? Math.round((used / size) * 100) : null, model: m.message.model || '', source: 'hosted', approx: !size });
  }
  if (m.type === 'result' && m.modelUsage) {
    const sizes = Object.values(m.modelUsage).map((u) => u.contextWindow).filter(Boolean);
    if (sizes.length) {
      s.ctxSize = Math.max(...sizes);
      if (s.ctx && s.ctx.used != null) setCtx(s, { ...s.ctx, size: s.ctxSize, pct: Math.round((s.ctx.used / s.ctxSize) * 100), approx: false });
    }
  }
  if (m.type === 'assistant') {
    for (const c of m.message?.content || []) {
      if (c.type === 'text' && c.text && c.text.trim()) emit({ e: 'say', sid: s.sid, sub, text: full(c.text) });
      else if (c.type === 'tool_use') {
        if (isAgentTool(c.name)) openSub(s, c.id, c.input?.subagent_type, c.input?.description);
        else {
          if (EDIT_TOOLS.test(c.name)) s.pendingEdits.set(c.id, { name: c.name, input: c.input });
          emit(toolEvent(s, sub, c.id, c.name, c.input));
        }
      }
    }
  } else if (m.type === 'user') {
    const content = m.message?.content;
    if (Array.isArray(content)) {
      for (const c of content) {
        if (c.type !== 'tool_result') continue;
        const pe = s.pendingEdits.get(c.tool_use_id);
        if (pe) { s.pendingEdits.delete(c.tool_use_id); if (!c.is_error) recordEdit(s, pe.name, pe.input); }
        if (s.subs.has(c.tool_use_id)) closeSub(s, c.tool_use_id, textOf(c.content));
        else emit({ e: 'toolDone', sid: s.sid, sub, id: c.tool_use_id, ok: !c.is_error });
      }
    }
  } else if (m.type === 'result') {
    // each `claude -p` run reports its own cost and usage, so add them up
    const u = m.usage || {};
    const c = s.cost || {};
    setCost(s, {
      usd: (c.usd || 0) + (Number(m.total_cost_usd) || 0),
      tokensIn: (c.tokensIn || 0) + usageTokens(u),
      tokensOut: (c.tokensOut || 0) + (u.output_tokens || 0),
    });
    emit({ e: 'stop', sid: s.sid });
    if (process.env.AGENT_HOTEL_DEBUG) console.log('[hotel] result: permission_denials =', JSON.stringify(m.permission_denials === undefined ? '(field missing)' : m.permission_denials).slice(0, 600));
    if (Array.isArray(m.permission_denials) && m.permission_denials.length) offerDenials(rec, s, m.permission_denials);
  }
}

const hostedBySid = (sid) => [...hosted.values()].find((r) => r.sid === sid);

// ---------------------------------------------------------------- http
function hooksInstalled() {
  try { return fs.readFileSync(SETTINGS, 'utf8').includes('hotel-hook.js'); } catch { return false; }
}

function snapshot() {
  const list = [];
  for (const s of sessions.values()) {
    if (s.ended || now() - s.lastTs > STALE_MS) continue;
    list.push({
      sid: s.sid, cwd: s.cwd, hosted: s.hosted, busy: s.busy, lastTs: s.lastTs, linked: !!channelFor(s.sid), ctx: s.ctx || null,
      cost: s.cost || null, changes: s.changes.size, allow: s.allow.map(ruleLabel),
      subs: openSubs(s).map((x) => ({ sub: x.toolId, agentType: x.agentType, description: trunc(x.description, 90) })),
      log: s.log,
    });
  }
  return { e: 'snapshot', sessions: list, limits };
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);

// Runs one command in a session's folder and answers the request with its output (60 second limit, no input).
// "powershell" uses PowerShell (powershell.exe on Windows, pwsh elsewhere); "native" uses cmd.exe or /bin/sh.
function runShell(res, sid, cmd, kind) {
  const win = process.platform === 'win32';
  const sess = sessions.get(sid);
  const cwd = sess && sess.cwd && fs.existsSync(sess.cwd) ? sess.cwd : os.homedir();
  const opts = { cwd, timeout: 60000, maxBuffer: 512 * 1024, windowsHide: true };
  let file, args;
  if (kind === 'powershell') {
    file = win ? 'powershell.exe' : 'pwsh';
    args = ['-NoProfile', '-NonInteractive', '-Command', cmd];
  } else if (win) {
    file = process.env.ComSpec || 'cmd.exe';
    args = ['/d', '/s', '/c', cmd.split(/\r?\n/).filter((l) => l.trim()).join(' & ')];
    opts.windowsVerbatimArguments = true;
  } else { file = '/bin/sh'; args = ['-c', cmd]; }
  execFile(file, args, opts, (err, stdout, stderr) => send(res, 200, {
    ok: true, shell: true, cwd, code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
    timedOut: !!(err && err.killed), missing: !!(err && err.code === 'ENOENT'),
    output: clip(String(stdout || '') + String(stderr || ''), 20000),
  }));
}

const server = http.createServer(async (req, res) => {
  // Only talk to this machine's own pages and hooks (blocks DNS rebinding and cross-site requests).
  if (!ALLOWED_HOSTS.has(req.headers.host)) return send(res, 403, { error: 'bad host' });
  const origin = req.headers.origin;
  if (req.method !== 'GET' && origin && !ALLOWED_HOSTS.has(origin.replace(/^https?:\/\//, ''))) return send(res, 403, { error: 'bad origin' });

  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  try {
    if (req.method === 'POST' && p === '/statusline') {
      // hotel-statusline.js forwards Claude Code's status line data: exact context use + plan limits.
      const b = await readBody(req, 1024 * 1024);
      send(res, 200, { ok: true });
      const rl = b.rate_limits;
      if (rl) {
        const conv = (w) => (w && typeof w.used_percentage === 'number' ? { used: w.used_percentage, resets_at: w.resets_at } : null);
        setLimits(conv(rl.five_hour), conv(rl.seven_day));
      }
      const cw = b.context_window;
      if (b.session_id && cw) {
        const known = sessions.get(b.session_id);
        if (known && known.hosted) return;
        const s = ensureSession(b.session_id, b.cwd || (b.workspace && b.workspace.current_dir), false);
        const used = cw.current_usage ? usageTokens(cw.current_usage) : null;
        const size = cw.context_window_size || null;
        const pct = typeof cw.used_percentage === 'number' ? Math.round(cw.used_percentage) : used != null && size ? Math.round((used / size) * 100) : null;
        setCtx(s, { used, size, pct, model: (b.model && b.model.display_name) || '', source: 'statusline', compacted: used == null && !!(s.ctx && s.ctx.compacted) });
      }
      if (b.session_id && (b.cost || cw)) {
        const s = sessions.get(b.session_id);
        if (s && !s.hosted) {
          const c = b.cost || {};
          setCost(s, { usd: c.total_cost_usd, linesAdded: c.total_lines_added, linesRemoved: c.total_lines_removed,
            tokensIn: cw && cw.total_input_tokens, tokensOut: cw && cw.total_output_tokens });
        }
      }
      return;
    }
    if (req.method === 'POST' && p === '/hook') {
      const body = await readBody(req);
      send(res, 200, { ok: true });
      ingestHook(body);
      return;
    }
    if (req.method === 'GET' && p === '/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
      clients.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 20000);
      req.on('close', () => { clearInterval(ping); clients.delete(res); });
      return;
    }
    if (req.method === 'GET' && p === '/api/channel/stream') {
      // hotel-channel.js (running inside a terminal Claude Code session) listens here for messages.
      const pid = Number(url.searchParams.get('pid'));
      const sid = String(url.searchParams.get('sid') || '');
      if (!pid) return send(res, 400, { error: 'pid required' });
      for (const old of [...channels.values()]) if (old.pid === pid) { channels.delete(old.id); old.res.end(); }
      const c = { id: crypto.randomUUID(), pid, sid, res };
      channels.set(c.id, c);
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      sendToChannel(c, { type: 'hello', channel: c.id });
      const cur = channelSid(c);
      if (cur && sessions.has(cur)) emit({ e: 'linked', sid: cur, linked: true });
      const ping = setInterval(() => res.write(': ping\n\n'), 20000);
      req.on('close', () => {
        clearInterval(ping);
        if (channels.get(c.id) !== c) return;
        channels.delete(c.id);
        const s = channelSid(c);
        if (s && sessions.has(s)) emit({ e: 'linked', sid: s, linked: false });
      });
      return;
    }
    if (p.startsWith('/api/')) {
      if (req.method === 'POST' && req.headers['x-agent-hotel'] !== '1') return send(res, 403, { error: 'missing header' });
      if (req.method === 'GET' && p === '/api/status') {
        return send(res, 200, { hooksInstalled: hooksInstalled(), port: PORT });
      }
      if (req.method === 'GET' && p === '/api/browse') {
        if (req.headers['x-agent-hotel'] !== '1') return send(res, 403, { error: 'missing header' });
        try { return send(res, 200, listDir(url.searchParams.get('path'))); }
        catch { return send(res, 400, { error: 'Could not open that folder.' }); }
      }
      if (req.method === 'POST' && p === '/api/hosted') {
        const b = await readBody(req);
        const cwd = String(b.cwd || '').trim();
        if (!cwd || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return send(res, 400, { error: 'That project folder does not exist.' });
        if (!String(b.prompt || '').trim()) return send(res, 400, { error: 'Write a first message for the agent.' });
        const mode = ['default', 'acceptEdits', 'plan'].includes(b.mode) ? b.mode : 'default';
        const model = String(b.model || '').trim();
        if (model && !/^[\w.\-[\]]+$/.test(model)) return send(res, 400, { error: 'That model name looks wrong.' });
        const rec = startHosted({ cwd, prompt: String(b.prompt), mode, model: model || null, web: b.web === true });
        return send(res, 200, { ok: true, key: rec.key });
      }
      let m = p.match(/^\/api\/session\/([\w-]+)\/compact$/);
      if (req.method === 'POST' && m) {
        const rec = hostedBySid(m[1]);
        if (!rec) return send(res, 409, { error: 'terminal', hint: 'Type /compact in that session’s terminal.' });
        emit({ e: 'compact', sid: rec.sid, phase: 'start', trigger: 'manual' });
        if (rec.proc) rec.queue.push('/compact'); else runTurn(rec, '/compact', { quiet: true });
        return send(res, 200, { ok: true, queued: !!rec.proc });
      }
      m = p.match(/^\/api\/session\/([\w-]+)\/run$/);
      if (req.method === 'POST' && m) {
        const b = await readBody(req);
        const cmd = String(b.command || '').trim();
        if (!cmd) return send(res, 400, { error: 'Nothing to run.' });
        if (cmd.length > 20000) return send(res, 400, { error: 'That command is too long to run from here.' });
        return runShell(res, m[1], cmd, b.shell === 'powershell' || (b.shell === 'auto' && process.platform === 'win32') ? 'powershell' : 'native');
      }
      m = p.match(/^\/api\/session\/([\w-]+)\/(message|stop|permission)$/);
      if (req.method === 'POST' && m) {
        const sid = m[1];
        const b = await readBody(req);
        const rec = hostedBySid(sid);
        const ch = rec ? null : channelFor(sid);
        if (m[2] === 'permission' && rec) {
          // a "declined" card for a hired agent: allowing adds the permission to its launch flags and resumes it
          const s = sessions.get(sid);
          const requestId = String(b.requestId || '');
          const asked = s && s.pendingPerms.get(requestId);
          if (!asked || !asked.grant) return send(res, 409, { error: 'That request is no longer waiting.' });
          s.pendingPerms.delete(requestId);
          const behavior = b.behavior === 'allow' ? 'allow' : 'deny';
          emit({ e: 'permDone', sid, requestId, behavior });
          if (behavior === 'allow') {
            const forever = !!b.always;
            const specs = forever ? (rec.allow = rec.allow || []) : (rec.onceAllow = rec.onceAllow || []);
            const dirs = forever ? (rec.dirs = rec.dirs || []) : (rec.onceDirs = rec.onceDirs || []);
            for (const x of asked.grant.specs) if (!specs.includes(x)) specs.push(x);
            for (const x of asked.grant.dirs) if (!dirs.includes(x)) dirs.push(x);
            (rec.granted = rec.granted || []).push(asked.grant.label);
          }
          // several cards can be open at once: resume the agent once, after the last one is answered
          if (rec.granted && rec.granted.length && ![...s.pendingPerms.values()].some((x) => x.grant)) {
            const text = `You now have permission for: ${rec.granted.join(', ')}. Please retry what was declined and carry on.`;
            if (rec.proc) rec.queue.push(text); else runTurn(rec, text);
          }
          return send(res, 200, { ok: true });
        }
        if (m[2] === 'permission') {
          if (!ch) return send(res, 409, { error: 'That session is no longer connected to the hotel.' });
          const s = sessions.get(sid);
          const requestId = String(b.requestId || '');
          const behavior = b.behavior === 'allow' ? 'allow' : 'deny';
          sendToChannel(ch, { type: 'verdict', request_id: requestId, behavior });
          const asked = s && s.pendingPerms.get(requestId);
          if (s) s.pendingPerms.delete(requestId);
          emit({ e: 'permDone', sid, requestId, behavior });
          // "Always allow": remember the rule worked out when the request came in, and answer
          // any other waiting request it covers
          const rule = b.always && behavior === 'allow' && asked && asked.rule;
          if (rule) {
            if (!s.allow.some((r) => ruleLabel(r) === ruleLabel(rule))) s.allow.push(rule);
            emit({ e: 'allow', sid, allow: s.allow.map(ruleLabel) });
            for (const [id, pp] of [...s.pendingPerms]) {
              if (!ruleMatches(rule, pp.tool, pp.preview)) continue;
              s.pendingPerms.delete(id);
              sendToChannel(ch, { type: 'verdict', request_id: id, behavior: 'allow' });
              emit({ e: 'permDone', sid, requestId: id, behavior: 'allow', auto: ruleLabel(rule) });
            }
          }
          return send(res, 200, { ok: true });
        }
        if (m[2] === 'stop') {
          if (!rec) return send(res, 400, { error: 'Only hotel sessions can be stopped from here.' });
          if (rec.proc) rec.proc.kill();
          rec.queue = [];
          return send(res, 200, { ok: true });
        }
        const text = String(b.text || '').trim();
        if (!text) return send(res, 400, { error: 'empty message' });
        // "!command" runs a shell command in the session's folder, like ! in the terminal. "!ps command" runs it
        // in PowerShell. The output comes back to the chat panel only; the agent does not see it.
        if (text[0] === '!') {
          const ps = /^!ps(?:\s|$)/i.test(text);
          const cmd = (ps ? text.slice(3) : text.slice(1)).trim();
          if (!cmd) return send(res, 400, { error: 'Type a command after the !' });
          return runShell(res, sid, cmd, ps ? 'powershell' : 'native');
        }
        if (rec) {
          if (rec.proc) { rec.queue.push(text); emit({ e: 'queued', sid: rec.sid, text: trunc(text, 120) }); }
          else runTurn(rec, text);
          return send(res, 200, { ok: true, queued: !!rec.proc });
        }
        if (ch) {
          sendToChannel(ch, { type: 'message', text });
          emit({ e: 'prompt', sid, text: full(text), via: 'hotel' });
          return send(res, 200, { ok: true });
        }
        return send(res, 409, { error: 'This session is not connected to the hotel. Start it with the hotel channel to chat from here.' });
      }
      if (req.method === 'POST' && p === '/api/channel/permission') {
        const b = await readBody(req);
        const c = channels.get(String(b.channel || ''));
        if (!c) return send(res, 404, { error: 'unknown channel' });
        const sid = channelSid(c);
        const s = sid && sessions.get(sid);
        if (s) {
          const requestId = String(b.request_id || '');
          const tool = String(b.tool_name || '');
          const preview = String(b.input_preview || '');
          const hit = s.allow.find((r) => ruleMatches(r, tool, preview));
          if (hit) { // covered by an "always allow" rule: answer straight away
            sendToChannel(c, { type: 'verdict', request_id: requestId, behavior: 'allow' });
            emit({ e: 'permDone', sid, requestId, behavior: 'allow', auto: ruleLabel(hit), tool: trunc(tool, 40), description: trunc(b.description, 160) });
            return send(res, 200, { ok: true });
          }
          const rule = ruleFor(tool, preview);
          s.pendingPerms.set(requestId, { tool, preview, rule });
          if (s.pendingPerms.size > 50) s.pendingPerms.delete(s.pendingPerms.keys().next().value);
          emit({ e: 'perm', sid, requestId, tool: trunc(tool, 40), description: trunc(b.description, 160),
                 preview: preview.slice(0, 600), rule: rule ? ruleLabel(rule) : null });
        }
        return send(res, 200, { ok: true });
      }
      m = p.match(/^\/api\/session\/([\w-]+)\/allow$/);
      if (req.method === 'POST' && m) { // remove an "always allow" rule
        const s = sessions.get(m[1]);
        if (!s) return send(res, 404, { error: 'unknown session' });
        const b = await readBody(req);
        s.allow = s.allow.filter((r) => ruleLabel(r) !== String(b.remove || ''));
        emit({ e: 'allow', sid: s.sid, allow: s.allow.map(ruleLabel) });
        return send(res, 200, { ok: true });
      }
      m = p.match(/^\/api\/session\/([\w-]+)\/changes$/);
      if (req.method === 'GET' && m) {
        const s = sessions.get(m[1]);
        if (!s) return send(res, 404, { error: 'unknown session' });
        const files = [...s.changes.values()].sort((x, y) => y.ts - x.ts);
        return gitDiffs(s.cwd, files.map((f) => f.file), (diffs) => send(res, 200, {
          cwd: s.cwd, git: Object.keys(diffs).length > 0,
          files: files.map((f) => ({ ...f, rel: path.relative(s.cwd || '', f.file) || f.file, diff: diffs[f.file] || null })),
        }));
      }
      m = p.match(/^\/api\/dismiss\/([\w-]+)$/);
      if (req.method === 'POST' && m) {
        const s = sessions.get(m[1]);
        if (s) { s.ended = true; emit({ e: 'end', sid: s.sid }); }
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: 'not found' });
    }
    if (req.method === 'GET') {
      const file = path.normalize(path.join(PUBLIC, p === '/' ? 'index.html' : decodeURIComponent(p)));
      if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'forbidden' });
      fs.readFile(file, (err, data) => {
        if (err) return send(res, 404, { error: 'not found' });
        res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
        res.end(data);
      });
      return;
    }
    send(res, 405, { error: 'method not allowed' });
  } catch (e) {
    send(res, 400, { error: String(e.message || e) });
  }
});

loadState();
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.log(`\n  Agent Hotel is already running:  http://localhost:${PORT}\n  (Stop that one first if you want to restart it.)\n`);
    process.exit(0);
  }
  throw e;
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  Agent Hotel is open:  http://localhost:${PORT}\n`);
  if (sessions.size) console.log(`  Restored ${sessions.size} session${sessions.size === 1 ? '' : 's'} from last time.\n`);
  if (!hooksInstalled()) console.log('  Hooks are not installed yet, so terminal sessions will not show up.\n  Run:  agent-hotel install-hooks\n');
});

function shutdown() {
  saveState(true);
  for (const r of hosted.values()) if (r.proc) r.proc.kill();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
