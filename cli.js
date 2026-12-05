#!/usr/bin/env node
// agent-hotel command line:  agent-hotel [start|demo|install-hooks|uninstall-hooks|claude|help]
const { spawn } = require('child_process');
const pkg = require('./package.json');

const [cmd = 'start', ...rest] = process.argv.slice(2);

const HELP = `Agent Hotel ${pkg.version}

Usage: agent-hotel <command>

  start             Open the hotel at http://localhost:4747 (default)
  demo              Play fake sessions into a running hotel
  install-hooks     Let your Claude Code sessions show up (edits ~/.claude/settings.json, with backup)
  uninstall-hooks   Remove everything install-hooks added
  claude [args]     Start Claude Code with the hotel chat channel on (extra args pass through)

Environment: AGENT_HOTEL_PORT (default 4747), AGENT_HOTEL_HOME (default ~/.agent-hotel)`;

switch (cmd) {
  case 'start': require('./server.js'); break;
  case 'demo': require('./demo.js'); break;
  case 'install-hooks': require('./install-hooks.js'); break;
  case 'uninstall-hooks': process.argv.push('--uninstall'); require('./install-hooks.js'); break;
  case 'claude': {
    const child = spawn('claude', ['--dangerously-load-development-channels', 'server:agent-hotel', ...rest],
      { stdio: 'inherit', shell: process.platform === 'win32' });
    child.on('error', (e) => { console.error('Could not start claude:', e.message); process.exit(1); });
    child.on('exit', (code) => process.exit(code == null ? 1 : code));
    break;
  }
  case '-v': case '--version': case 'version': console.log(pkg.version); break;
  case '-h': case '--help': case 'help': console.log(HELP); break;
  default: console.error(`Unknown command: ${cmd}\n\n${HELP}`); process.exit(1);
}
