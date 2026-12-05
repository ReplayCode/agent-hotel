#!/usr/bin/env node
// Claude Code status line for Agent Hotel.
// Prints a short line under the prompt (model · context · plan usage) and forwards the same
// data to the hotel so it can show each agent's context and your 5-hour / weekly usage.
// When the hotel isn't running it still prints the line and exits straight away.
const http = require('http');
const port = Number(process.env.AGENT_HOTEL_PORT || 4747);

const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('end', () => {
  const raw = Buffer.concat(chunks);
  let d = {};
  try { d = JSON.parse(raw.toString('utf8')); } catch { /* print what we can */ }

  const dim = (s) => `\x1b[2m${s}\x1b[0m`;
  const color = (pct, s) => `\x1b[${pct >= 80 ? 31 : pct >= 50 ? 33 : 32}m${s}\x1b[0m`;
  const parts = [];
  if (d.model && d.model.display_name) parts.push(d.model.display_name);
  const cw = d.context_window;
  if (cw && typeof cw.used_percentage === 'number') parts.push(color(cw.used_percentage, `ctx ${Math.round(cw.used_percentage)}%`));
  const rl = d.rate_limits || {};
  const left = (w, label) => {
    if (!w || typeof w.used_percentage !== 'number') return;
    parts.push(color(w.used_percentage, `${label} ${Math.max(0, Math.round(100 - w.used_percentage))}% left`));
  };
  left(rl.five_hour, '5h');
  left(rl.seven_day, 'week');
  process.stdout.write('🏨 ' + (parts.length ? parts.join(dim(' · ')) : 'Agent Hotel'));

  const done = () => process.exit(0);
  setTimeout(done, 400);
  const req = http.request({ host: '127.0.0.1', port, path: '/statusline', method: 'POST', timeout: 300,
    headers: { 'Content-Type': 'application/json', 'Content-Length': raw.length, Host: `localhost:${port}` } },
    (res) => { res.resume(); res.on('end', done); });
  req.on('error', done);
  req.on('timeout', () => { req.destroy(); done(); });
  req.end(raw);
});
