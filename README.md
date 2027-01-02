<p align="center">
  <img src="docs/assets/logo.svg" alt="" width="64" height="64">
</p>

# Human Review

<!-- shared:tagline -->
> Approve the exact text before an agent sends it, with your passkey. Free & open source.
<!-- /shared:tagline -->
<!-- shared:byline -->
Built by [Mathew Dostal](https://mdostal.com) — fractional CTO, Dostal Technology.
<!-- /shared:byline -->

**Nothing an agent writes goes out under your name until you have seen the exact text and approved it.**

An agent or app asks. You see the exact message, the conversation and the reason on your phone or laptop. You approve it with your passkey, and the app may use that approval once, for that exact text.

**[Site with a demo to try](https://mdostal.github.io/human-review/)** · [Set it up](guide/setup.md) · [Other devices](guide/devices.md) · [Connect an app](guide/api.md) · [More tools](https://tools.mdostal.com)

![The page on a phone and a laptop, showing a made-up request](docs/assets/preview.png)

## Why

Agents can use a signed-in mailbox or social account. Told to "answer my messages", an agent can send seven of them in five minutes, to the wrong people, with offers nobody agreed to. A rule in a prompt doesn't stop that, because the agent decides whether the rule applies.

## Try it

You need Node 22.18 or later. There is nothing else to install. The demo uses made-up requests and sends nothing.

```bash
git clone https://github.com/mdostal/human-review.git
cd human-review
npm run demo
```

Open the address it prints and set up a passkey with the code `DEMO`. To file your own first request, run the two lines it prints in another terminal and approve it on the page.

## Use it

In your own Terminal, on a Mac or Linux:

```bash
curl -fsSL https://mdostal.github.io/human-review/install.sh | sh
```

Your browser opens: type your name, make a passkey, approve a sample. On Windows, how to read the script first, and the long way: [Set it up](guide/setup.md). The script works from the first release after 0.3.0.

For Claude Code, one plug-in brings the MCP server, [the guard](guide/guard.md) and a hold on the shell commands you list, such as `npm publish`:

```bash
claude plugin install human-review --marketplace mdostal/human-review
```

## What an approval covers

- **One exact text.** Change a character and it needs a new approval.
- **One use.** After that, or when the time is up, it is worth nothing.
- **One state of the conversation.** If a new message arrives before the send, the approval is cancelled.
- **What you have read.** On a long text, **Approve** works only after every line of the request was on the screen, the reason too.
- **One person.** Every answer needs a passkey with a fingerprint, face or PIN: either a fresh touch, or, for the kinds you allow, one press in a browser you signed in to with it. An agent in your browser can press the button but can't confirm a passkey, so keep the fresh touch for anything that matters.

If Human Review is down or its log was changed, nothing is approved.

## Settings for each kind of approval

You decide per kind who approves, how many people it takes, and what no answer means. These are the settings it starts with. Changing them needs your passkey.

| Kind | Approvals | No answer |
|---|---|---|
| `message.send` | 1 | Keeps waiting |
| `pull-request.merge` | 1 | Keeps waiting |
| `portunus.password` | 1 | Refused after 30 minutes |
| `portunus.password.dev` | 1 | **Approved at once** |
| Anything else (`default`) | 1 | Keeps waiting. It can't be set to approve by itself |

An app can also bring **its own kind**, such as `invoice.pay`, with its own fields. The page shows each field as it is, and the kind follows the settings for `default` until you set it.

An automatic approval is marked as automatic in the history. It never happens for a request with a warning, after an edit, or while everything is stopped. A request with an app's own fields, or with any digit in its text, waits for a person too, because it could be an amount of money. You can allow that for a kind; for `portunus.password.dev` it is allowed from the start.

You also get warnings for a message that is still unanswered, for a price or offer, for a possible placeholder and for hidden characters. **Stop all** blocks every send at once, including approved ones.

## The parts

| Part | What it does |
|---|---|
| **Service and page** (`src`, `web`) | Holds the requests, shows them, checks the answers and keeps the log |
| **Passkey check** | [Portunus](https://github.com/mdostal/portunus) by default. You can [use another one](guide/adapter.md) |
| **Your sending app** | Files the request and sends only what was approved. See [the API](guide/api.md), [the example](examples/sending-app.ts) and [recipes](guide/recipes.md) for a shell script, a CI step, an agent over MCP and Python |
| **[Other devices](guide/devices.md)** | Approve from your phone over Tailscale or an office network, and let agents on other computers ask. The service still listens only on `127.0.0.1` |
| **MCP server** (`human-review mcp`) | Lets an agent ask, wait, use the approval and report. It has no tool to approve, resume or change settings |
| **[Agent guard](guide/guard.md)** (`guard`) | Stops Claude Code and Codex from clicking and typing on mail and social sites. In Claude Code it also holds the shell commands you list, such as `npm publish` or `git push`, until a person approved that exact command, and lets it run once |
| **[Claude Code plug-in](guide/guard.md#claude-code)** | The MCP server and the guard in one install, from this repository's own marketplace |
| **[Channels](guide/channels.md)** (a proposal) | Let another tool, such as a chat, show a request and pass on the answer with a proof of who gave it. Off until a kind's settings allow a channel |
| **[Email](guide/setup.md#requests-by-email)** (optional) | Each waiting request by email, with the full text and one button that opens it on the page. The link alone approves nothing. SMTP, an HTTP mail service or a command |
| **[Portunus requests](guide/setup.md)** (optional) | Portunus's own requests, such as reading a password, in the same list. Portunus checks the passkey answer itself |
| **Votum** (optional, not public yet) | Rules and votes for larger setups. Its requests show in the same list and the same history, and **Stop all** stops it too |

## What isn't there yet

- **The passkey commands aren't in a Portunus release yet.** They are merged ([pull request 346](https://github.com/mdostal/portunus/pull/346)), but not released. [Setup](guide/setup.md) shows how to install that version.
- **It hasn't been tried with a real phone or passkey device.** The tests use a real Chromium with a virtual passkey.
- **No real channel or proof check exists yet.** The channel contract is a proposal; the tests and `examples/` use a made-up chat and code check.
- **No mail or social app is connected.** You get a client library and an example with a made-up mailbox.
- **The guard is tested in Claude Code, not in Codex.** It doesn't cover shell commands you didn't list, a listed one hidden in a script, or tools that control the whole desktop. An agent that runs as your system user can change its own hooks.
- **Agents that run as your own system user** can change the files of Human Review and Portunus. [SECURITY.md](SECURITY.md) says what that means and what to do.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). The plan and the reasons behind it are in [`.pHive/planning`](.pHive/planning/). Colours and the mark are in [`.pHive/brand`](.pHive/brand/).

[MIT](LICENSE) © 2026 Mathew Dostal

<!-- shared:support -->
## Support this project

Free and open source, always. A few ways to help — or just say hi:

- **Use it, star it, file an issue.** Honestly the best support an open-source project can get. → [this project](https://github.com/mdostal/human-review)
- **Hire me.** I do fractional-CTO and consulting work — fixing and scaling tech stacks. → [mdostal.com/contact](https://mdostal.com/contact)
- **[Buy me a coffee](https://www.buymeacoffee.com/mdostal)** if it saved you time.
- **More tools like this** → [tools.mdostal.com](https://tools.mdostal.com)
- **Life outside the terminal** → [life.mdostal.com](https://life.mdostal.com)
- **What we're building at Firefly Events** — event discovery, 8,000+ events/day from 7+ sources → [ff.events](https://ff.events)

Always up for a conversation if any of it's useful to you.
<!-- /shared:support -->
