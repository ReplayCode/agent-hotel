#!/usr/bin/env node
// Adds (or with --uninstall removes) the Agent Hotel hooks, status line and chat channel.
// Only entries that point at this folder's hotel scripts are touched; everything else is kept.
// A backup of the previous file is written next to it first.
const fs = require('fs');
const path = require('path');
const os = require('os');

const settingsPath = process.env.CLAUDE_SETTINGS || path.join(os.homedir(), '.claude', 'settings.json');
// The hook scripts are copied to a stable folder, so settings keep working after upgrades,
// npx cache cleanups or moving the project.
const homeDir = process.env.AGENT_HOTEL_HOME || path.join(os.homedir(), '.agent-hotel');
const binDir = path.join(homeDir, 'bin');
if (!process.argv.includes('--uninstall')) {
  fs.mkdirSync(binDir, { recursive: true });
  for (const f of ['hotel-hook.js', 'hotel-statusline.js', 'hotel-channel.js']) fs.copyFileSync(path.join(__dirname, f), path.join(binDir, f));
}
const hookPath = path.join(binDir, 'hotel-hook.js').replace(/\\/g, '/');
const command = `node "${hookPath}"`;
const uninstall = process.argv.includes('--uninstall');

// event -> matcher (null = event takes no matcher)
const EVENTS = {
  PreToolUse: '*',
  PostToolUse: '*',
  UserPromptSubmit: null,
  Notification: null,
  Stop: null,
  SubagentStart: null,
  SubagentStop: null,
  SessionStart: null,
  SessionEnd: null,
  PreCompact: null,
  PostCompact: null,
};

let settings = {};
let raw = null;
if (fs.existsSync(settingsPath)) {
  raw = fs.readFileSync(settingsPath, 'utf8');
  try { settings = JSON.parse(raw); } catch (e) {
    console.error(`Could not parse ${settingsPath}: ${e.message}\nNothing was changed.`);
    process.exit(1);
  }
}

const ours = (h) => String(h && h.command || '').includes('hotel-hook.js');
settings.hooks = settings.hooks || {};
for (const [event, matcher] of Object.entries(EVENTS)) {
  let groups = Array.isArray(settings.hooks[event]) ? settings.hooks[event] : [];
  groups = groups
    .map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !ours(h)) }))
    .filter((g) => g.hooks.length);
  if (!uninstall) {
    const group = { hooks: [{ type: 'command', command, timeout: 5 }] };
    if (matcher) group.matcher = matcher;
    groups.push(group);
  }
  if (groups.length) settings.hooks[event] = groups;
  else delete settings.hooks[event];
}
if (!Object.keys(settings.hooks).length) delete settings.hooks;

// Status line: feeds the hotel each session's context use and your 5-hour / weekly plan usage.
// Never replaces a status line you set up yourself.
const statusPath = path.join(binDir, 'hotel-statusline.js').replace(/\\/g, '/');
const statusOurs = settings.statusLine && String(settings.statusLine.command || '').includes('hotel-statusline.js');
let statusNote = '';
if (uninstall) {
  if (statusOurs) { delete settings.statusLine; statusNote = 'Removed the hotel status line.'; }
} else if (!settings.statusLine || statusOurs) {
  settings.statusLine = { type: 'command', command: `node "${statusPath}"`, padding: 0 };
  statusNote = 'Installed the hotel status line (context % and plan usage under the prompt).';
} else {
  statusNote = 'You already have a status line, so it was left alone. The hotel will estimate context from transcripts,\n' +
    `and plan usage will only come from hotel-hosted sessions. To use the hotel's, point statusLine.command at:\n  node "${statusPath}"`;
}

fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
if (raw !== null) {
  const backup = settingsPath + '.agent-hotel-backup';
  fs.writeFileSync(backup, raw);
  console.log(`Backed up your settings to ${backup}`);
}
fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
console.log(uninstall
  ? `Removed the Agent Hotel hooks from ${settingsPath}`
  : `Installed Agent Hotel hooks in ${settingsPath}\n  -> ${command}\nNew Claude Code sessions will now appear in the hotel while it is running.`);
if (statusNote) console.log(statusNote);

// The chat channel: a user-level MCP server named "agent-hotel" (see hotel-channel.js).
if (!process.env.CLAUDE_SETTINGS) {
  const { execFileSync, execSync } = require('child_process');
  // On Windows `claude` may be a .cmd shim, so go through the shell with one pre-quoted command string.
  const claude = (args) => process.platform === 'win32'
    ? execSync(['claude', ...args].join(' '), { stdio: 'pipe', encoding: 'utf8' })
    : execFileSync('claude', args, { stdio: 'pipe', encoding: 'utf8' });
  try { claude(['mcp', 'remove', '--scope', 'user', 'agent-hotel']); } catch { /* not registered yet */ }
  if (!uninstall) {
    const channelPath = path.join(binDir, 'hotel-channel.js').replace(/\\/g, '/');
    try {
      const arg = process.platform === 'win32' ? `"${channelPath}"` : channelPath; // shell quoting on Windows only
      claude(['mcp', 'add', '--scope', 'user', 'agent-hotel', '--', 'node', arg]);
      console.log('Registered the chat channel (MCP server "agent-hotel").\nTo chat with a terminal session from the hotel, start it with:\n  claude --dangerously-load-development-channels server:agent-hotel\n(or just run: agent-hotel claude)');
    } catch (e) {
      console.error('Could not register the chat channel with `claude mcp add`:', String(e.stderr || e.message).trim());
    }
  } else {
    console.log('Removed the chat channel (MCP server "agent-hotel").');
  }
}
