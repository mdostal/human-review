# Human Review: product brief

**Status:** approved by the owner, 2026-12-24. Where this differs from [KICKOFF.md](../../KICKOFF.md), this is newer.

## Problem

Agents act through accounts that are already signed in, and the owner finds out afterwards. KICKOFF.md lists [five cases](../../KICKOFF.md#failures-it-must-prevent).

## Target users

One owner first, on a phone or laptop. Teams with several approvers later.

## What it is

An app asks for approval and names the kind of action. Human Review looks up the settings for that kind, asks the right people and returns the answer. Anything smarter, such as votes, personas or conditions, is Votum's job.

## Settings for each kind of approval

| Setting | What it controls | Default |
|---|---|---|
| Approvals needed | How many different people must say yes | 1 |
| Who can approve | The people allowed to answer | The owner |
| No answer | Keep waiting, deny, or approve | Keep waiting |
| After how long | When the "no answer" setting applies. Zero means at once | Not set |
| Approval lasts | How long the app has to use a yes | 24 hours, less if the content or conversation changes |
| How to ask | Phone push, the queue page, or both | Both |

The owner's examples:

| Kind | Approvals | No answer |
|---|---|---|
| Pull request (also the default for any unknown kind) | 1; a larger team might set 2 | Keep waiting. Never goes through by itself |
| Portunus password | 1 | Deny after 30 minutes |
| Portunus password for a dev environment | 1 | Approve at once, with an entry in the history |

### Limits that keep the settings safe

These are proposals. Automatic approval is the one way past a person, so an agent must not be able to reach it.

1. **Loosening a setting needs the owner's passkey.** Otherwise an agent could edit the settings and approve itself.
2. **The connected app sets the kind, not the agent.** Otherwise an agent could label a production password "dev".
3. **Automatic answers are labelled as automatic.** They carry no signature and never show as approved by a person.
4. **The stop switch also stops automatic approvals.**
5. **Errors and outages never approve.** Only the owner's setting can.
6. **A Portunus request shows the name of a secret, never its value.**

## Features

**P0, first release**

- **Settings per kind**, as above.
- **Queue and request page:** exact content, who asked, why, links and rule results. For messages, the conversation too.
- **Answers:** approve, edit and approve, reject with a reason. An edit is a new version and needs its own signature.
- **Proof of person:** a passkey for each approval. The check sits behind an adapter: Portunus is the default, and someone else can plug in their own.
- **Phone push** with a link and no content.
- **Stop switch** and **history**.
- **Agent guard** for Claude Code and Codex.
- **Works alone or with Votum**, using one request and decision format.
- **One connected app**, end to end: outgoing messages.

**P1, next**

- Connections for pull requests and Portunus passwords.
- Adding more people, so "2 approvals" can be used.

**P2, later**

- Other ways to ask, such as chat or a desktop prompt.
- The guard inside the browser tool, and a separate sender process (levels 2 and 3 in KICKOFF.md).

## Success metrics

- All five failures pass as end-to-end tests, alone and with Votum.
- A changed character, a reused approval, an expired approval and a changed conversation are each refused.
- An agent in the same browser cannot approve its own request or loosen a setting.
- A normal message takes under 15 seconds to approve on a phone.

## Not in scope

Votes, personas and conditional rules (Votum); storing secrets and passkeys (Portunus); document review (Consus); drafting and sending (the connected app).

## Decisions

| Decision | Source |
|---|---|
| Settings per kind of approval, with automatic deny and approve available | Owner, 2026-12-23. Replaces "nothing may skip approval" and "no answer means no send" as fixed rules; they are now the defaults |
| 24-hour approvals, phone push, signed-in tabs for reading only, public repo | Owner, 2026-12-23: "solid settings" |
| Node 22+, TypeScript with no build step, plain HTML/CSS/JS | Owner, 2026-12-23 |
| Test-driven, metrics on, stories tracked in Multica, shipped as GitHub releases | Owner, 2026-12-23 |
| Passkeys go through an adapter, with Portunus as the default | Owner, 2026-12-24. Replaces the passkey library in the stack answer |
| Dev passwords approve at once; the setting can be changed | Owner, 2026-12-24 |
| Messages are the first connection | Owner, 2026-12-24 |
| Request and decision format | Proposed: use `votum.human-request/1` and `votum.human-decision/1` from Votum's PR |

## Depends on

| Work | State on 2026-12-23 | Needed for |
|---|---|---|
| [Portunus #346](https://github.com/mdostal/portunus/pull/346): passkeys | Open. Not yet tried with a real device | Every signed approval |
| Votum, not public yet: requests and decisions | Open | Working with Votum, and the shared format |

Gaps between that format and this brief:

- It has no "edit and approve". An edited message would need a new request.
- It has no stop switch call.
- It has no automatic answer, and its verifier needs a real signature. With Votum in use, automatic approval would have to be one of Votum's own rules.

## Release steps

When everything above is finished and tested (owner, 2026-12-24):

1. Check the repo is ready as open source: license, contributing and security notes, install steps, no private data in files or history.
2. Run the UI, including the history and log screens, through Ariadne and fix what it finds.
3. Publish the GitHub release.
4. Update the listing on the tools site.

## Checked before the architecture

| Question | Answer (2026-12-24) |
|---|---|
| Can a hook see which site a click lands on? | No. It gets the tool's own input, which has no address. The guard has to remember each tab's address from earlier results. |
| Do hooks block when they crash? | Claude Code: not by default. With `onFailure: "block"` (2.1.295 or later) a crash, a missing file and a timeout all blocked in our test on 2.1.346. Output that isn't JSON did not block. Codex: its docs give no way to make a broken hook block. |
| Do passkeys and push work on a phone over Tailscale? | They should: Tailscale Serve gives HTTPS, and pushes go out through Apple, Google or Mozilla. An iPhone needs the page on its Home Screen first. Not tried on a phone yet. |
