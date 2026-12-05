#!/usr/bin/env node
// Plays fake Claude Code hook events into a running hotel, so you can see it without real sessions.
//   npm start   (in one terminal)
//   npm run demo
const http = require('http');
const port = Number(process.env.AGENT_HOTEL_PORT || 4747);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const run = Date.now().toString(36);
const id = () => `toolu_demo_${run}_${++n}`;

function post(p) {
  return new Promise((resolve) => {
    const body = Buffer.from(JSON.stringify(p));
    const req = http.request({ host: '127.0.0.1', port, path: '/hook', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, Host: `localhost:${port}` } },
      (res) => { res.resume(); res.on('end', resolve); });
    req.on('error', (e) => { console.error('Is the hotel running? (npm start)', e.message); process.exit(1); });
    req.end(body);
  });
}

function session(sid, cwd) {
  const ev = (name, extra = {}) => post({ session_id: sid, cwd, hook_event_name: name, ...extra });
  return {
    start: () => ev('SessionStart', { source: 'startup' }),
    prompt: (prompt) => ev('UserPromptSubmit', { prompt }),
    async tool(tool_name, tool_input, ms = 1800, extra = {}) {
      const tool_use_id = id();
      await ev('PreToolUse', { tool_name, tool_input, tool_use_id, ...extra });
      await sleep(ms);
      await ev('PostToolUse', { tool_name, tool_input, tool_use_id, tool_response: { ok: true }, ...extra });
      await sleep(400);
    },
    async agent(subagent_type, description, work) {
      const tool_use_id = id();
      const agent_id = 'agent_' + tool_use_id;
      await ev('PreToolUse', { tool_name: 'Agent', tool_input: { subagent_type, description, prompt: description }, tool_use_id });
      await sleep(300);
      await ev('SubagentStart', { agent_id, agent_type: subagent_type });
      await work({ agent_id });
      await ev('SubagentStop', { agent_id, agent_type: subagent_type, last_assistant_message: 'Found it: the token check lives in src/auth/session.ts and skips expiry.' });
      await ev('PostToolUse', { tool_name: 'Agent', tool_use_id, tool_response: { content: [{ type: 'text', text: 'Found it: the token check lives in src/auth/session.ts and skips expiry.' }] } });
    },
    notify: (message) => ev('Notification', { message, notification_type: 'permission_prompt' }),
    stop: () => ev('Stop', {}),
    end: () => ev('SessionEnd', { reason: 'exit' }),
  };
}

async function alice() {
  const s = session('demo-session-alpha', 'C:/code/shop-api');
  await s.start();
  await sleep(4500);
  await s.prompt('Users get logged out randomly, can you find out why and fix it?');
  await sleep(1500);
  await s.tool('Grep', { pattern: 'refreshToken' }, 1500);
  await s.tool('Read', { file_path: 'C:/code/shop-api/src/auth/middleware.ts' }, 2500);
  await s.agent('Explore', 'Find where sessions expire', async (sub) => {
    await sleep(5000);
    await s.tool('Glob', { pattern: 'src/**/*session*' }, 1500, sub);
    await s.tool('Read', { file_path: 'C:/code/shop-api/src/auth/session.ts' }, 3000, sub);
    await s.tool('Grep', { pattern: 'expiresAt' }, 2000, sub);
  });
  await sleep(5000);
  await s.tool('Edit', { file_path: 'C:/code/shop-api/src/auth/session.ts' }, 3000);
  await s.notify('Claude needs your permission to use Bash');
  await sleep(5000);
  await s.tool('Bash', { command: 'npm test -- auth' }, 4000);
  await s.tool('TodoWrite', { todos: [] }, 1500);
  await s.stop();
}

async function bob() {
  const s = session('demo-session-bravo', 'C:/code/marketing-site');
  await sleep(2500);
  await s.start();
  await sleep(6000);
  await s.prompt('Research pixel fonts we could use on the landing page');
  await s.tool('WebSearch', { query: 'free pixel art fonts for websites' }, 3000);
  await s.tool('WebFetch', { url: 'https://fonts.example.com/pixel' }, 3000);
  await s.agent('Plan', 'Plan the font swap', async (sub) => {
    await sleep(4500);
    await s.tool('Read', { file_path: 'C:/code/marketing-site/styles/type.css' }, 2500, sub);
    await s.tool('TodoWrite', { todos: [] }, 2000, sub);
  });
  await sleep(4000);
  await s.tool('mcp__figma__get_file', {}, 2500);
  await s.tool('Write', { file_path: 'C:/code/marketing-site/styles/fonts.css' }, 3000);
  await s.stop();
}

async function cara() {
  const s = session('demo-session-charlie', 'C:/code/data-pipeline');
  await sleep(9000);
  await s.start();
  await sleep(5000);
  await s.prompt('Why is the nightly job slow?');
  await s.tool('Bash', { command: 'python profile_job.py --last-run' }, 4000);
  await s.tool('Read', { file_path: 'C:/code/data-pipeline/jobs/nightly.py' }, 2500);
  await s.stop();
}

(async () => {
  console.log('Playing demo events… (Ctrl+C to stop)');
  await Promise.all([alice(), bob(), cara()]);
  console.log('Demo finished. The agents are now idling in the lounge. Run again for more.');
})();
