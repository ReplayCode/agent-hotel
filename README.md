# Agent Hotel

A pixel-art isometric office where your Claude Code sessions live. Each session is a little person
with its own name, look and personality. Subagents walk in through the door, get briefed by their boss,
do their work around the office, report back and leave.

No dependencies: Node 18+ and a browser.

![The Agent Hotel office with several Claude Code sessions at work](https://raw.githubusercontent.com/ReplayCode/agent-hotel/main/docs/media/hero.png)

![A subagent being briefed, walking over and starting work](https://raw.githubusercontent.com/ReplayCode/agent-hotel/main/docs/media/subagent-walk-in.gif)

![An agent's side panel with its activity log](https://raw.githubusercontent.com/ReplayCode/agent-hotel/main/docs/media/agent-detail.png)

## Quick start

```
npx agent-hotel                     # opens the hotel at http://localhost:4747
npx agent-hotel install-hooks       # one-time: lets your Claude Code sessions show up
```

Or install it globally so the commands are always handy: `npm i -g agent-hotel`, then use `agent-hotel ...`.

From a git checkout, use `node cli.js <command>` (or `npm start`, `npm run demo`, `npm run install-hooks`).

```
agent-hotel demo      # (optional) plays fake events so you can see it without real sessions
```

Saved state lives in `~/.agent-hotel/` (override with `AGENT_HOTEL_HOME`). The port is `AGENT_HOTEL_PORT` (default 4747).

## See your terminal sessions

Claude Code tells the hotel what it's doing through hooks. Install them once:

```
agent-hotel install-hooks      # adds entries to ~/.claude/settings.json (backup saved next to it)
agent-hotel uninstall-hooks    # removes them again
```

Then start a **new** Claude Code session anywhere. While the hotel is running, that session walks in.
When the hotel isn't running, the hook gives up in milliseconds and does nothing, so it never slows Claude down.
It also prints nothing and never blocks or changes a tool call.

The hook scripts are copied to `~/.agent-hotel/bin/`, so they keep working if you move or upgrade the package. Re-run `install-hooks` after upgrading to refresh the copies.

## Context and plan usage

- **Each agent's context**: click an agent to see how full its context window is (with a bar and token count).
  The roster chips show a mini bar too. **🧹 Compact** summarises the conversation to free space:
  hotel-hosted agents compact straight away. For terminal sessions the hotel can't run commands, so the button copies
  `/compact` for you to paste into that terminal. Compactions (yours or automatic) show up as a little filing trip.
- **Your plan usage**: the top bar shows how much of your 5-hour and weekly limits is left, and when each resets
  (Pro, Max and Ultra plans). It updates whenever any session gets a reply.

Both come from Claude Code's status line, which `agent-hotel install-hooks` sets to `hotel-statusline.js`
(it also prints `🏨 Opus · ctx 34% · 5h 62% left · week 91% left` under your prompt). If you already have your own
status line, it's left alone: context is then estimated from transcripts, and plan usage only updates from hotel-hosted sessions.

## Talk to agents

### Your terminal sessions

`agent-hotel install-hooks` also registers a small chat channel (an MCP server called `agent-hotel`).
Start Claude Code with the channel turned on:

```
claude --dangerously-load-development-channels server:agent-hotel
```

(or just run `agent-hotel claude`, or `hotel-claude`, which does the same and passes any extra arguments through).

That session gets a cyan dot in the roster. Click it and type in the side panel: the message goes straight into
the running terminal session, and its reply shows up as a speech bubble. When it asks permission for a tool,
an **Allow once / Deny** card appears in the hotel too. Whichever you answer first, terminal or hotel, wins.

Notes:
- This uses Claude Code *channels*, a research preview. The flag name has "dangerously" in it because it loads a
  channel that isn't on Anthropic's approved list (this one is your own local script).
- Channels need a claude.ai login or a Console API key. On Team/Enterprise plans an admin has to enable channels first.
- Sessions started without the flag still appear in the hotel; they're just watch-only.
- The channel only accepts messages from the hotel page on this machine (localhost, same-origin requests only).

### Hotel-hosted sessions

Click **Hire agent** to start a headless `claude -p` session in the folder you choose (type the path or use **Browse…**).
Click the agent and type in the side panel. Each message resumes the same session, so it remembers the conversation.

Permission choices for hired agents:
- **Ask first**: tools that would need approval are declined (there's no one to ask in headless mode).
- **Auto-accept file edits**: it can edit files in that folder.
- **Plan only**: read-only.
- **Allow web search and page fetching** (on by default): lets the agent look things up. These tools are read-only.

When a hired agent is blocked from something, a card appears (in its panel and at the front desk):
**Allow and continue** grants it for the next turn and the agent retries, **⚡ Always** keeps it allowed for that agent,
and **Keep blocked** dismisses it. Shell commands are allowed one simple command at a time (`npm test`, `git status`);
chained or piped commands can't be allowed in one click. Access to a folder outside the agent's own can be allowed the same way.

## Front desk, reports and changes

- **Front desk cards** (bottom left) ring a bell when an agent needs your OK, is waiting for you, finishes,
  or when two sessions edit the same file. Permission cards have Allow / Deny buttons right there.
  🔔 in the top bar mutes it; when it's on and the tab is in the background you also get desktop notifications.
- **⚡ Always allow**: on a permission card, allows that tool for the rest of the session. For shell commands it
  covers one simple command (`npm test`, `git status`…); anything chained, piped or redirected still asks.
  Rules are listed in the agent's panel, with ✕ to remove them.
- **📋 Reports**: ask an agent for a summary/recap (or click **Ask for summary**) and the reply opens as a formatted
  report window. Any long reply in the activity log has a **📋 Open** button too.
- **▶ Run buttons**: shell code blocks in a report (untagged, `powershell`, `bash`, `cmd`…) get a **▶ Run** button that
  runs them in the agent's project folder (60 second limit, no input). Results show a one-line verdict, with a
  **Show details** switch for the full output. This runs real commands, so read a block before you run it.
- **`!` commands**: start a chat message with `!` to run a shell command in the agent's folder, or `!ps` for PowerShell.
  The output shows in the panel only; the agent never sees it.
- **Activity log**: shell commands are shown short (`git push -u origin main`, `python script`, `ls (+2 more steps)`).
  Click a line, or use **Show details**, for the whole command. Links in messages are clickable.
- **🎨 Text colors**: the top-bar color button sets your text and the agents' text colors (saved in your browser).
- **📝 Files changed**: every file a session edited, with git diffs when the folder is a repository
  (otherwise each edit as the agent made it).
- **💰 Cost and tokens** per session sit under the context bar (API-equivalent cost; on Pro/Max it counts
  toward your plan limits instead).
- The room, activity logs, costs, changed files and rules are saved to `.hotel-state.json`, so restarting the
  hotel keeps everything. Hotel-hosted sessions can still be chatted with after a restart.

## What the agents do

| Claude is…                     | The avatar…                          |
|--------------------------------|--------------------------------------|
| thinking / writing code        | sits at their desk typing 💭 ✏️     |
| Read / Grep / Glob             | goes to the filing cabinets 📂        |
| Bash / PowerShell              | goes to the server room 💻            |
| WebSearch / WebFetch           | goes to the bookshelves 🌐            |
| TodoWrite / plans              | goes to the whiteboard 📋             |
| MCP tools                      | uses the phone 📞                     |
| waiting for permission / input | waves at you with ❗                  |
| spawning a subagent            | a helper walks in and gets briefed 🤝 |
| finished                       | ✅ then hangs out: sofa, beanbags, coffee machine, chats at the kitchen table |
| quiet for 20+ minutes          | naps at the desk 💤                   |

Mouse wheel zooms, drag pans, double-click resets the view. Click anyone to see their activity log.
The 🌙 / ☀️ button in the top right switches dark and light mode (it starts out following your system setting).

## Files

- `server.js`: receives hook events, runs hired sessions, streams everything to the page (Server-Sent Events)
- `hotel-hook.js`: the tiny hook script Claude Code runs
- `install-hooks.js`: adds/removes the hooks in `~/.claude/settings.json` and the `agent-hotel` MCP channel
- `hotel-channel.js`: the chat channel Claude Code runs inside a terminal session
- `hotel-statusline.js`: the status line that reports context use and plan usage
- `cli.js`, `hotel-claude.js`: the `agent-hotel` and `hotel-claude` commands
- `public/room.js`: room layout, furniture and pathfinding
- `public/avatar.js`: personas and the pixel avatars
- `public/world.js`: agent behaviours
- `public/app.js`: drawing, speech bubbles, side panel

The server only listens on 127.0.0.1 and rejects requests from other websites.

## License

MIT
