# The agent guard

The guard is a hook. Agents may still open and read mail and social sites, but they can't click, type or run scripts there. The agent is told to file a request instead.

It refuses all clicks on those sites, because a hook can't tell **Send** from **Open**. If it doesn't know which site a tab is on, it refuses and asks the agent to take a snapshot first. It also refuses tools that send directly, such as `send_email` or `create_post`.

## Claude Code

Needs version 2.1.295 or later, because only then does a broken hook block the call.

```bash
claude --plugin-dir /path/to/human-review/guard
```

To have it in every session, add the hooks to `~/.claude/settings.json`:

```json
{
  "hooks": {
    "PreToolUse": [{ "matcher": "mcp__.*", "hooks": [{ "type": "command", "command": "node /path/to/human-review/guard/guard.mjs", "timeout": 10, "onFailure": "block" }] }],
    "PostToolUse": [{ "matcher": "mcp__.*", "hooks": [{ "type": "command", "command": "node /path/to/human-review/guard/guard.mjs", "timeout": 10 }] }]
  }
}
```

You need both. The second one notes which site each tab is on.

To check it, ask an agent to open your mail and click something. It has to be refused.

## Codex

**Not tested yet.** The guard reads and answers in the form that Codex's documentation describes. In `~/.codex/hooks.json`:

```json
{
  "hooks": {
    "PreToolUse": [{ "matcher": "mcp__.*", "hooks": [{ "type": "command", "command": "node /path/to/human-review/guard/guard.mjs", "timeout": 10 }] }],
    "PostToolUse": [{ "matcher": "mcp__.*", "hooks": [{ "type": "command", "command": "node /path/to/human-review/guard/guard.mjs", "timeout": 10 }] }]
  }
}
```

Then run `/hooks` in Codex and trust both hooks. Codex skips hooks it doesn't trust, and asks again when a hook changes.

Codex's documentation gives no way to block a call when the hook itself can't start. It also calls these hooks a guardrail and not a complete boundary.

## Settings

`~/.config/human-review-guard.json`, all optional:

| Field | |
|---|---|
| `alsoSites` | More sites, such as `["mail.example.com"]`. Subdomains count too |
| `sites` | Replaces the built-in list |
| `origins` | Exact addresses, such as `["https://computer.example.ts.net:8443"]` |
| `alsoTools` | Full names of more tools to refuse |
| `allowTools` | Full names of tools to always let through |

If the guard runs on another computer than Human Review, add your review page's address to `origins`.

## What it doesn't cover

- Shell commands, such as `curl` or a mail program.
- Tools that control the whole desktop.
- An agent that changes its own hooks.

For more than honest mistakes, sign the sending accounts in only where a separate sending app runs.
