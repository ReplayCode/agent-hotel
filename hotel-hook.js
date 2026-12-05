#!/usr/bin/env node
// Claude Code hook: forwards the event JSON (stdin) to the Agent Hotel server.
// It never blocks or changes Claude: it prints nothing and always exits 0,
// and gives up quickly when the hotel is not running.
if (process.env.AGENT_HOTEL_HOSTED) process.exit(0); // hotel-started sessions report themselves

const http = require('http');
const port = Number(process.env.AGENT_HOTEL_PORT || 4747);
const done = () => process.exit(0);
setTimeout(done, 2000);

const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('error', done);
process.stdin.on('end', () => {
  let body = Buffer.concat(chunks);
  // Tell the hotel which Claude Code process this is, so a chat channel can follow the session.
  if (process.env.CLAUDE_PID) {
    try { const p = JSON.parse(body.toString('utf8')); p.claude_pid = Number(process.env.CLAUDE_PID); body = Buffer.from(JSON.stringify(p)); } catch { /* forward as is */ }
  }
  const req = http.request(
    { host: '127.0.0.1', port, path: '/hook', method: 'POST', timeout: 1000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, Host: `localhost:${port}` } },
    (res) => { res.resume(); res.on('end', done); }
  );
  req.on('error', done);
  req.on('timeout', () => { req.destroy(); done(); });
  req.end(body);
});
