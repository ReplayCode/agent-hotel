#!/usr/bin/env node
// Shortcut for `agent-hotel claude`: starts Claude Code with the hotel chat channel on.
process.argv.splice(2, 0, 'claude');
require('./cli.js');
