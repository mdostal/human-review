# The agent guard

The guard is a hook. Agents may still open and read mail and social sites, but they can't click, type or run scripts there. The agent is told to file a request instead.

It refuses all clicks on those sites, because a hook can't tell **Send** from **Open**. If it doesn't know which site a tab is on, it refuses and asks the agent to take a snapshot first. It also refuses tools that send directly, such as `send_email` or `create_post`.

## Claude Code

Needs Claude Code 2.1.295 or later, because only then does a broken hook block the call, and Node 22.18 or later. One command installs it:

```bash
claude plugin install human-review --marketplace mdostal/human-review
```

That adds this repository as a plug-in marketplace and installs one plug-in, **human-review**, with three parts:

- **The guard** described above, for mail and social sites.
- **The hold on commands** below, for the shell commands you list.
- **The MCP server** with `ask_for_approval`, `wait_for_answer`, `use_approval` and `report_result`, as in [Recipes](recipes.md).

It asks for three settings, which `/plugin` can change later:

| Setting | |
|---|---|
| App token | An app's token from **Settings** → **Apps**. Give that app the kind `command.run`, and the kinds your agent asks for. Leave it empty on a computer where you ran `human-review link` |
| Human Review address | Empty means `http://127.0.0.1:7806`, or the address in the link file |
| Commands that need an approval | Separated by commas. `npm publish, git push` at first |

Until a token is set or `human-review link` has run, the MCP server stops at once, and Claude Code shows it as failed ("Connection closed"). That is expected: set the token, or link, and restart Claude Code.

It isn't in Anthropic's plug-in directory: the directory refuses hooks and local MCP servers from organisations that aren't Verified. So it comes from this repository's own marketplace.

To check it, ask an agent to open your mail and click something, and to run `npm publish --dry-run`. Both have to be refused until you approve.

Without the plug-in, add the hooks to `~/.claude/settings.json` yourself:

```json
{
  "hooks": {
    "PreToolUse": [{ "matcher": "mcp__.*", "hooks": [{ "type": "command", "command": "node /path/to/human-review/guard/guard.mjs", "timeout": 10, "onFailure": "block" }] }],
    "PostToolUse": [{ "matcher": "mcp__.*", "hooks": [{ "type": "command", "command": "node /path/to/human-review/guard/guard.mjs", "timeout": 10 }] }]
  }
}
```

You need both. The second one notes which site each tab is on.

## The hold on commands

A shell command on your list runs only after a person approved exactly that command, in that folder. Then it runs once. The agent's next try, or the same command with one letter changed, is a new request.

1. The agent runs `npm publish --dry-run`. The hook files a request of the kind `command.run` that shows the command and the folder, and waits up to a minute.
2. If nobody answered by then, the command is refused, and the agent is told to run exactly the same command again after the approval.
3. Once you approved it with your passkey, the same command goes through, and the approval is used up. Claude Code's own permission rules still apply to it.
4. After it ran, the request records whether it worked.

If the token is missing, or Human Review can't be reached, a listed command is refused. Commands that aren't on the list need neither.

It reads words, the way a person would, and holds too much rather than too little. `sudo npm --tag next publish` counts as `npm publish`, and so does `git commit -m "push"` for `git push`. A backslash at the end of a line joins it to the next, as in a shell. After the first word, a word that starts the listed one counts too, because npm runs `npm pub` as `npm publish`: so `npm p` and `git pu` are held as well. List each tool on its own: `pnpm publish` isn't `npm publish`.

What it doesn't see:

- A command hidden in a script, a variable or an encoded string, such as `$NPM publish` or `eval "$(echo … | base64 -d)"`.
- An alias or a shell function, such as a git alias `git ship` for `git push`, or `git -c alias.x=push x`.
- A program that publishes or pushes by itself, such as `npm run release`, `make publish`, `gh`, or `git send-pack`.
- Other tools than Claude Code's Bash tool, such as an MCP server that runs commands.

It stops an agent that makes an honest mistake, not one that tries to get around it.

Without the plug-in, the setting is `commands` in `~/.config/human-review-guard.json`, and the hook is `node /path/to/human-review/guard/commands.ts` on `PreToolUse`, `PostToolUse` and `PostToolUseFailure` with the matcher `Bash`, with the token in `HUMAN_REVIEW_TOKEN` or the link file. Give the first one a timeout of 90 seconds and `"onFailure": "block"`.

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
| `commands` | Shell commands that need an approval, when the hook runs without the plug-in, such as `["npm publish", "git push"]` |

If the guard runs on another computer than Human Review, add your review page's address to `origins`.

## What it doesn't cover

- Shell commands that aren't on your list, such as `curl` or a mail program.
- Tools that control the whole desktop.
- An agent that changes its own hooks. The hooks, the plug-in and its settings are files that belong to your system user. An agent that runs as you can edit or remove them, and then nothing holds it. Keep what must not happen behind something the agent can't reach, such as an account it isn't signed in to.

For more than honest mistakes, sign the sending accounts in only where a separate sending app runs.
