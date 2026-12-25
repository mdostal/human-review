# Human Review: kickoff brief

> **Kept as history.** The plan was approved on 2026-12-24 with two changes: the owner sets per kind of approval what no answer means, including automatic approval, and the passkey check can be swapped. The current documents are the [README](README.md) and [`.pHive/planning`](.pHive/planning/).

Input for `/plugin-hive:kickoff`, then `/plugin-hive:plan`. This is the problem, the scope and the open choices. It is not a story list.

## Goal

No message, form or post goes out under a person's name unless that person approved that exact content.

**First release:** outgoing email and LinkedIn messages from one sending app, approved on a phone or laptop.

## Its place next to Votum (decided 2026-12-22)

Human Review is the human interrupt: a required review by a person, and nothing more. Votum is the larger product that includes it.

- **On its own:** every request needs a person. It keeps its own small request store and log.
- **Inside Votum:** Votum decides when a person is needed and holds the requests and the log. Human Review shows the request and returns the signed decision.

Both use the same request and decision format, so an app can start with Human Review alone and add Votum later without a rewrite.

## Failures it must prevent

Each one becomes an acceptance test.

| # | What can go wrong | What must happen instead |
|---|---|---|
| 1 | "Respond to my messages" is read as permission to send. Seven go out in five minutes. | Seven requests wait. None is sent. |
| 2 | A message contains a commercial offer the owner never agreed to. | The request is flagged as an offer. It always needs the owner. |
| 3 | A sales-style question goes to a peer whose profile nobody has read. | No contact type or no reason: the request is refused before it reaches the owner. |
| 4 | A second email goes out while the first is unanswered, even though the agent has read the thread. | The screen shows the earlier message first. Approval needs a separate "send anyway". |
| 5 | The owner learns what was sent by reading the replies. | Every request, decision and send is in one list. |

## Scope

1. **Queue.** One request at a time, readable on a phone, most urgent first.
2. **Request page.** Exact text, recipient, sending account, conversation, reason, rule results. Edits create a new version, and the approval covers that version.
3. **Proof of person.** Passkey (WebAuthn) with user verification required. The signed challenge includes the content hash, so a signature cannot be moved to another message.
4. **Notification.** A push with a link. The push never contains the message text and never approves by itself.
5. **Stop switch.** Blocks every send at once, including ones already approved.
6. **History.** What was asked, decided and sent, by whom and when.
7. **Agent guard.** A hook for Claude Code and Codex that refuses direct sends in mail and social tabs and tells the agent to file a request.

**Not in scope:** rules, personas and vote counting (Votum), document and architecture review (Consus), drafting, contact management, sending. The sending app sends.

## Flow

```mermaid
sequenceDiagram
  participant A as Agent
  participant S as Sending app
  participant V as Votum
  participant H as Human Review
  participant P as Person
  A->>S: draft + recipient + reason
  S->>V: request (content hash, thread state)
  V-->>S: needs a person
  V->>H: pending request
  H->>P: notification
  P->>H: approve with passkey
  H->>V: signed approval
  S->>S: re-read the conversation
  S->>V: use approval (once, same hash)
  V-->>S: allowed
  S->>S: send, record result
```

## The hard part: agents share the browser

An approval queue only works if agents cannot go around it. The failures above are browser clicks on Send, not API calls. A queue alone stops none of them.

| Level | What it is | Stops | Does not stop |
|---|---|---|---|
| 1 | Agent hooks that refuse actions in mail and social tabs | Honest mistakes, which is every case above | An agent that finds another route |
| 2 | The same check inside the browser tool itself, for every agent | Agents whose hooks are off or missing | Direct access to the browser process |
| 3 | Sending accounts signed in only where a separate sender process runs | Everything short of a compromised machine | Convenience: agents lose those tabs |

Recommended: ship level 1 first, plan level 2, decide on level 3 after a month of use.

Research before planning, because the design depends on it:

- **Can a hook see which site a click lands on?** It receives the tool's input, which may not include the tab's address. If not, level 2 comes first.
- **Do hooks fail closed?** A crashed Claude Code hook lets the call through by default; its documentation describes an `onFailure: "block"` setting (v2.1.295 or later). The Codex page we read did not say what a crashed local hook does. Test both.
- **Passkeys on a private hostname.** WebAuthn needs HTTPS and a stable domain. Check the address the phone will use.

## Existing work to reuse

- Brand, tokens and Pages concept in this repo.
- The current concept says the engine is a separate `approval` plugin. This brief replaces that with Votum. Move over its fail-closed panel rules and tests.
- Consus already has a decision queue and operator sign-in. Its session cookie lives in the browser, so an agent using that same browser is signed in too. That is why this needs a passkey per approval.

## Done when

- All five failures above pass as end-to-end tests with a fake mailbox.
- A changed character, a reused approval, an expired approval and a new message in the thread are each refused.
- With Human Review switched off, or Votum switched off where it is in use, nothing sends.
- The same tests pass on its own and behind Votum.
- An agent driving the same browser cannot approve its own request.
- Approving a normal message on a phone takes under 15 seconds.

## Decisions for the owner

| # | Question | Recommendation |
|---|---|---|
| 1 | Does Votum replace the older `approval` engine? | **Decided: yes.** |
| 2 | What may skip approval at the start? | Nothing. Add exceptions later from real history. |
| 3 | Do agents keep signed-in mail and social tabs? | Yes for reading, with sends blocked. Revisit after a month. |
| 4 | How long does an approval last? | 24 hours, and it ends early if the thread changes. |
| 5 | Where does the notification go? | Phone push with a link. |
| 6 | Is this repo still public? | Yes. Tests and docs use made-up people only. |

## Kickoff answers

- **Name:** Human Review
- **Project type:** `consumer-app`
- **Has a UI:** yes
- **Shipping means:** `github-release`
- **Shape:** web UI plus a small server for passkeys and notifications; the hook is a separate installable part
- **Users:** one owner first; more approvers later
- **Method:** test-driven. The refusal cases come first.
- **Stack:** to be settled in kickoff. Votum is zero-dependency Node 22 or later. WebAuthn verification should use a maintained library, not our own code.
- **Port:** 7806 (reserved for this plugin; the retired Delphi used it too)
- **Works with:** Votum. Agree the shared request and decision format first. The first release must also run without Votum.
