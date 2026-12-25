# Human Review: architecture

Node 22 or later, TypeScript run directly, no build step and no runtime dependencies.

```mermaid
flowchart LR
  A[Sending app] -->|token| S[Server :7806]
  P[Phone or laptop] -->|HTTPS, session cookie| S
  S --> L[(Log, one JSON line per event)]
  S -->|adapter| V[Portunus: passkeys]
  S -.->|optional| T[Votum]
  S -->|empty push| N[Apple, Google, Mozilla] --> P
  G[Agent guard hook] -.->|refuses clicks, says file a request| A
```

## Decisions

| Decision | Why | Not chosen |
|---|---|---|
| One process owns the log and keeps state in memory | Using an approval once needs no locking between processes | A database: a dependency for a few events a day |
| Each log line has the hash of the one before | An edited line stops the service from starting | Plain JSON lines |
| Settings and apps are log events, signed by the owner | There is no settings file for an agent to edit | A config file |
| The settings that apply are copied into each request | The person signs what will happen. Changing settings later cannot loosen a waiting request | Looking them up at answer time |
| Same payload hash and verifier contract as Votum | Portunus works for both without changes | Our own signature format |
| Requests and answers have our own format | Votum's has no place for edits, accepted warnings or kinds. When Votum asks, its format is used untouched | Forcing our requests into Votum's |
| Pushes are empty | The text cannot leak, and no encryption library is needed | A push library |
| The guard refuses all clicks and typing on protected sites | A hook cannot tell "Send" from "Open" by its input | Guessing from button labels |

## Passkey adapter

Four operations: begin and finish enrolling, make a challenge for a payload hash and person, verify a proof. The built-in adapter runs a command with JSON on standard input, and defaults to `portunus passkey`. Another command, or a module, can be set in the config.

## What an attacker can do

| Who | Can | Cannot |
|---|---|---|
| An agent that clicks in the owner's browser | Read the queue, make an edit, stop everything, raise a passkey prompt | Confirm that prompt, so it can't answer, change settings, add or remove an app, or resume |
| An agent that runs scripts in the page | Also change what the page shows, so that the person signs something else | Sign by itself. The guard refuses scripts on this page. The safe habit is to approve on a phone that no agent drives |
| Someone with an app's token | File requests of its kinds, use its own approvals. This includes automatic ones if the owner allowed those kinds | Answer, read other apps' requests |
| A program running as the same system user | Rewrite the log, the config and Portunus's keys | Be stopped by this design. Run the service as a separate user for that |

## Not solved here

- Stop does not reach approvals that Votum already recorded. Votum has no stop call yet.
- The guard covers Claude Code and Codex browser tools. It does not cover shell commands or tools that control the whole desktop.
- No sending app exists yet. The release has a client library and an example app with a fake mailbox.
