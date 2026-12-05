#!/usr/bin/env node
// Agent Hotel channel: an MCP server that Claude Code starts inside a terminal session.
// It lets you type to that session from the hotel's chat window, and answer its permission
// prompts there. Uses Claude Code "channels" (research preview), so the session must be started with:
//
//   claude --dangerously-load-development-channels server:agent-hotel
//
// Without that flag this server just stays idle. Nothing here ever writes to stdout except
// JSON-RPC, as MCP requires.
const http = require('http');
const { execFile } = require('child_process');

const PORT = Number(process.env.AGENT_HOTEL_PORT || 4747);
const SID = process.env.CLAUDE_CODE_SESSION_ID || '';
const PID = process.ppid; // the Claude Code process that started us
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCTIONS =
  'Messages inside <channel source="agent-hotel"> tags were typed by the user in Agent Hotel, a visual window onto this ' +
  'session. Treat them exactly like messages the user typed in this terminal. Your replies show up in Agent Hotel ' +
  'automatically, so just answer normally.';

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const log = (...a) => { if (process.env.AGENT_HOTEL_DEBUG) process.stderr.write('[agent-hotel] ' + a.join(' ') + '\n'); };

// ------------------------------------------------------------ MCP over stdio
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    handle(m);
  }
});
process.stdin.on('end', () => process.exit(0));

let channelId = null;
let started = false;

function handle(m) {
  switch (m.method) {
    case 'initialize': {
      const asked = m.params && m.params.protocolVersion;
      out({ jsonrpc: '2.0', id: m.id, result: {
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { experimental: { 'claude/channel': {}, 'claude/channel/permission': {} } },
        serverInfo: { name: 'agent-hotel', version: '0.2.0' },
        instructions: INSTRUCTIONS,
      } });
      return;
    }
    case 'notifications/initialized':
      if (!started) { started = true; start(); }
      return;
    case 'notifications/claude/channel/permission_request':
      if (channelId) post('/api/channel/permission', { channel: channelId, ...(m.params || {}) });
      return;
    case 'ping':
      out({ jsonrpc: '2.0', id: m.id, result: {} });
      return;
    case 'tools/list': out({ jsonrpc: '2.0', id: m.id, result: { tools: [] } }); return;
    case 'resources/list': out({ jsonrpc: '2.0', id: m.id, result: { resources: [] } }); return;
    case 'prompts/list': out({ jsonrpc: '2.0', id: m.id, result: { prompts: [] } }); return;
    default:
      if (m.id !== undefined && m.method) out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
  }
}

// ------------------------------------------------------------ is this session using the channel?
// The server is registered for every session, but only sessions started with the channel flag
// can receive messages. Check the parent's command line so the hotel doesn't offer chat that would be dropped.
function channelFlagOn(cb) {
  if (process.env.AGENT_HOTEL_FORCE_LINK) return cb(true);
  const test = (s) => /development-channels|--channels/.test(s) && /agent-hotel/.test(s);
  if (process.platform === 'win32') {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `(Get-CimInstance Win32_Process -Filter "ProcessId=${PID}").CommandLine`],
      { timeout: 20000, windowsHide: true }, (e, stdout) => cb(e ? false : test(String(stdout))));
  } else {
    execFile('ps', ['-o', 'args=', '-p', String(PID)], { timeout: 5000 }, (e, stdout) => cb(e ? false : test(String(stdout))));
  }
}

function start() {
  channelFlagOn((on) => {
    log('channel flag', on ? 'on' : 'off', 'pid', PID, 'sid', SID);
    if (on) connect();
  });
}

// ------------------------------------------------------------ hotel connection (Server-Sent Events)
function connect() {
  const path = `/api/channel/stream?pid=${PID}&sid=${encodeURIComponent(SID)}`;
  const req = http.get({ host: '127.0.0.1', port: PORT, path, headers: { Host: `localhost:${PORT}` } }, (res) => {
    if (res.statusCode !== 200) { res.resume(); return retry(); }
    res.setEncoding('utf8');
    let sse = '';
    res.on('data', (d) => {
      sse += d;
      let i;
      while ((i = sse.indexOf('\n\n')) >= 0) {
        const chunk = sse.slice(0, i);
        sse = sse.slice(i + 2);
        const data = chunk.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
        if (!data) continue;
        try { onHotel(JSON.parse(data)); } catch { /* ignore */ }
      }
    });
    res.on('end', retry);
    res.on('error', retry);
  });
  req.on('error', retry);
}

let retrying = false;
function retry() {
  if (retrying) return;
  retrying = true;
  channelId = null;
  setTimeout(() => { retrying = false; connect(); }, 3000);
}

function onHotel(msg) {
  if (msg.type === 'hello') { channelId = msg.channel; log('connected', channelId); }
  else if (msg.type === 'message' && msg.text) {
    out({ jsonrpc: '2.0', method: 'notifications/claude/channel', params: { content: String(msg.text), meta: { sender: 'hotel' } } });
  } else if (msg.type === 'verdict' && msg.request_id) {
    out({ jsonrpc: '2.0', method: 'notifications/claude/channel/permission',
          params: { request_id: String(msg.request_id).toLowerCase(), behavior: msg.behavior === 'allow' ? 'allow' : 'deny' } });
  }
}

function post(path, body) {
  const data = Buffer.from(JSON.stringify(body));
  const req = http.request({ host: '127.0.0.1', port: PORT, path, method: 'POST', timeout: 3000,
    headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, Host: `localhost:${PORT}`, 'X-Agent-Hotel': '1' } },
    (res) => res.resume());
  req.on('error', () => {});
  req.on('timeout', () => req.destroy());
  req.end(data);
}
