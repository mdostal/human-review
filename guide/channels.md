# Channels: answer from a chat, a text or a call

By default a person answers on Human Review's own page, with a passkey. A **channel** can also carry the question to them, such as a chat bot, a phone agent or a mobile app, and carry the answer back. Human Review doesn't build channels. [Cardea](https://github.com/mdostal/cardea) is one.

**This contract is a proposal.** It has to be agreed with the issues for Portunus (the proof), Cardea (the channel) and Votum (the rules) before anyone builds against it.

## Who does what

| Part | Does | Never does |
|---|---|---|
| **Channel** | Gets the waiting requests, shows or reads the full text, passes what the person says to the verifier, sends back yes or no with the proof | Approves by itself. Asks, uses an approval, resumes after a stop, changes settings |
| **Verifier** | Checks who the person is, with a code, a key or a pass, and gives the channel a proof for one exact answer. [Portunus](https://github.com/mdostal/portunus) by default, and replaceable | Sees the request's content. Decides whether its proof is enough |
| **Human Review** | Checks the proof itself, decides by the settings whether this channel and this kind of proof are enough, and records the answer | Sees a code, a phrase or a recording |

A code or pass goes from the channel straight to the verifier. It is never sent to Human Review.

## The path

1. An app asks for an approval, as now.
2. The channel lists the waiting requests it may carry: `GET /v1/channel/requests`.
3. It shows or reads the person the request's `text`, all of it.
4. The person says yes or no. The channel asks Human Review for a challenge for exactly that answer, and reports that the person got the full text: `POST /v1/channel/requests/<id>/challenge`.
5. The channel gives the verifier the `payloadHash` from the challenge and what the person entered or said. The verifier checks the person and gives back a proof.
6. The channel sends the answer and the proof: `POST /v1/channel/requests/<id>/answer`. Human Review has the verifier confirm the proof, checks it against the settings, and only then records the answer.
7. The channel tells the person what was recorded.

If anything fails on the way, nothing is approved.

## Connecting a channel

The owner connects a channel in **Settings** → **Channels**, with their passkey. Human Review gives a token once, which starts with `hrc_`. Removing the channel also needs the passkey, and the token stops working at once.

A channel has a name and the **longest text it can carry**, in characters. A text that is longer is answered on the page.

The token works only on `/v1/channel/…`. An app's token doesn't work there, and a channel's token doesn't work anywhere else.

## Settings: which channels and proofs are enough

Each kind of approval can have `channels`:

```json
"message.send": {
  "approvals": 1, "approvers": ["olive@example.com"], "noAnswer": "wait", "approvalLastsSeconds": 86400, "ask": ["push", "queue"],
  "channels": { "allow": ["Chat"], "proofs": ["totp", "hardware-code"] }
}
```

- `allow` names the connected channels that may carry this kind.
- `proofs` names the kinds of proof that are enough, as the verifier names them, such as `totp`, `hardware-code`, `key-pair` or `master-pass`.
- Without `channels`, only the passkey on the page counts. **That is how every kind starts.**
- `default` can't have `channels`, because it also covers kinds nobody has thought about. Name each kind a channel may carry. A kind the settings don't name never goes through a channel.
- A channel is named by its name. After a channel is removed, a new one can't take its name while a kind still allows that name, so it can't inherit what was allowed for the old one. Take the name out of the settings first, or choose another.

The page always works, whatever the settings say.

## Calls

Send `Authorization: Bearer <channel token>` to `http://127.0.0.1:7806`. Errors look like `{ "error": { "code", "message" } }`, as for apps.

### `GET /v1/channel/requests?wait=25&after=<version>`

The waiting requests that this channel may carry. With `wait`, it waits up to that many seconds, at most 60: while the list is empty, or, with `after`, while the list is still the one with that `version`. Send the `version` of the last answer as `after`, so that a channel with requests it can't carry yet doesn't ask again and again.

```json
{
  "stopped": false,
  "requests": [{
    "requestId": "…", "requestHash": "…", "kind": "message.send",
    "people": ["olive@example.com"],
    "text": "Mailer asks to send this email.\n…",
    "textHash": "<SHA-256 of text>", "characters": 412, "fits": true,
    "mustAccept": ["unanswered"], "proofs": ["totp"],
    "pageUrl": "https://review.example.com/r/…",
    "automaticAt": null
  }],
  "version": "<SHA-256>"
}
```

- `people` are those who may still answer and aren't blocked on this channel.
- `text` is what the person must get, whole: who asks, why, the message or action, the warnings and the conversation with its id. Show it as it is.
  - What an app wrote over several lines (the message, an action's text, its own fields' values and each message in the conversation) is quoted: every line starts with `> `. Everything else is on one line, with ` / ` where the app had a line break. So a line without `> ` was always written by Human Review, and an app can't make up a second recipient or a second message. A phone agent may read `> ` as "quote".
  - The changed lines of a pull request are quoted too, file by file, and end with a sentence that the commit can hold more files.
  - Hidden characters are written out as `<U+…>`. So are spaces, tabs and a carriage return at the end of a changed line, such as `<U+0020 ×2>` for two spaces.
- `version` changes whenever anything in the answer does.
- `fits` is false when `text` is longer than this channel can carry. Then send the person `pageUrl` instead.
- `mustAccept` are warnings that the person has to accept separately before saying yes. Read each one out and ask.

### `GET /v1/channel/requests/<id>`

One request's state now: `pending`, `approved`, `denied`, `replaced` and so on. A channel uses it to learn that the request was answered elsewhere.

### `POST /v1/channel/requests/<id>/challenge`

```json
{
  "requestHash": "…", "person": "olive@example.com", "choice": "approve",
  "reason": "optional; required for reject", "acknowledged": ["unanswered"],
  "shown": { "textHash": "…", "full": true }
}
```

`shown` is the channel's report that the person got the full text with this hash. Without it, nothing goes on. The answer:

```json
{
  "nonce": "…", "expiresAt": 1800000300000,
  "payload": {
    "purpose": "human-review.channel-answer/1",
    "requestHash": "…", "choice": "approve", "person": "olive@example.com",
    "channel": "Chat", "nonce": "…", "expiresAt": 1800000300000,
    "acknowledged": ["unanswered"]
  },
  "payloadHash": "<SHA-256 of the canonical JSON of payload>",
  "proofs": ["totp"]
}
```

A challenge works once, for five minutes, for this request, choice, person and channel. The payload is hashed the same way as everything else in Human Review (see `src/canonical.ts`): keys sorted, no spaces, empty members dropped.

### `POST /v1/channel/requests/<id>/answer`

```json
{ "nonce": "…", "requestHash": "…", "choice": "approve", "proof": { "…": "whatever the verifier gave" } }
```

`requestHash` and `choice` are said again, and must be those of the challenge. The answer:

```json
{ "recorded": true, "state": "approved" }
```

### `POST /v1/channel/stop`

Stops everything, as the button does. A person on a call may say "stop". Only the owner can resume, on the page.

### Refusals

| Code | Meaning | What the channel does |
|---|---|---|
| `stopped` | Everything is stopped | Says so. Nothing can be answered until the owner resumes on the page |
| `too-long` | The text doesn't fit this channel | Sends `pageUrl` |
| `not-shown` | `shown` is missing, not full, or for another text | Shows the current text and asks again |
| `channel-not-allowed` | The settings don't allow this channel for this kind | Sends `pageUrl` |
| `no-proof-check` | No verifier for channels is set up | Sends `pageUrl` |
| `blocked` | Too many failed proofs for this person on this channel | Sends `pageUrl`. The owner was told |
| `busy` | A proof for this person on this channel is being checked | Waits for that answer, then sends the same answer again. The challenge still works |
| `answered-elsewhere` | Someone answered first, on the page or on another channel | Tells the person that their answer didn't count |
| `too-late` | The challenge is unknown, used or older than five minutes | Asks for a new challenge |
| `changed` | `requestHash` or `choice` differs from the challenge | Asks for a new challenge |
| `proof-refused` | The verifier said no, or the proof is for something else | Counts as a failed proof |
| `verifier-unavailable` | The verifier gave no answer. With `retryAfterSeconds` it wasn't asked, and the challenge still works | Tells the person, and sends `pageUrl` from the list. Counts as a failed proof unless it certainly never looked at the proof |
| `proof-not-enough` | The proof is good, but its kind isn't in `proofs` for this kind | Sends `pageUrl` |
| `not-yours`, `warning-not-accepted`, `missing-reason`, `hash-mismatch` | As on the page | |

## A request is answered once

Each person approves a request once, and can still refuse it while others are asked. If two channels answer, or a channel and the page, the first valid answer counts, and the other gets `answered-elsewhere`. Human Review checks this again after the verifier said yes, so two answers at the same moment can't both count.

## Failed proofs

After **5 failed proofs in a row** for one person on one channel, that channel is blocked for that person, and the owner gets a notification. A good proof resets the count.

Human Review checks one proof at a time for each person and channel; another answer meanwhile gets `busy`. Each try counts before its proof is checked, so a restart meanwhile still counts as a failure until a good proof comes. A check that takes longer than 30 seconds or ends without an answer is a failed proof, because that may be how a program says no. Only a program that can't be started, or a verifier that says `unavailable`, doesn't count; the next try for this person on this channel then has to wait 10 seconds. A proof that the settings don't accept for the request doesn't reset the count. The page and other channels still work, so an attacker on one channel can't lock anyone out of the passkey. The owner unblocks the person in **Settings** → **Channels**, with the passkey.

## What the log keeps

For every answer through a channel: the person, the choice, the channel, the kind of proof, who checked it, the time, the request hash and a hash of the proof. Never a code, a phrase or a recording, and never the proof itself. Failed proofs are kept with the reason, and blocks with the person and the channel.

Answers on the page have no channel. They mean a passkey on the page.

## The verifier

Set it as `proofs` in `~/.human-review/config.json`, like the [passkey check](adapter.md). Without it, channels can carry requests, but every answer has to be given on the page.

### A program

```json
"proofs": { "command": ["/home/you/.local/bin/portunus", "proof"] }
```

Human Review runs `verify --json` and writes this to standard input:

```json
{ "format": "human-review.proof-verify/1", "payloadHash": "…", "person": "olive@example.com", "channel": "Chat", "proof": { "…": "…" } }
```

It answers with one JSON object:

```json
{ "verified": true, "payloadHash": "…", "person": "olive@example.com", "method": "totp", "checkedBy": "portunus" }
```

`payloadHash` and `person` must be the ones it got. `method` is the kind of proof, in lowercase words joined by dashes. Any other answer, an `error`, an exit code other than 0 or no answer within 10 seconds counts as a no. If it can't check at all, for example because it is offline, it answers `{ "verified": false, "reason": "unavailable" }`. It must say that before it looks at the proof, because such a try isn't counted.

**Portunus doesn't have this command yet.** Its side is the issue "one proof, several methods".

Human Review has this command too, for the other direction: `human-review verify --json` lets Votum check a one-press answer given on Human Review's page. It answers only for the method `signed-in` on the channel `page`, with `"checkedBy": "human-review"` and `"factors": ["signed-in"]`, once for each press. It is never a verifier for Human Review's own channels. See the Votum part of Setup.

### A module

```json
"proofs": { "module": "/opt/my-proofs.ts", "options": {} }
```

The file exports `create(options)`, which gives an object with `verify(input)`. It resolves with `{ method, checkedBy }` and rejects in every other case. An error with the `code` `unavailable` means that it couldn't check at all. [`examples/code-verifier.ts`](../examples/code-verifier.ts) is a made-up one.

### What it has to guarantee

- It gives a proof only after this person proved who they are, for exactly this `payloadHash`.
- `verify` says yes to each proof once, and only within a short time.
- It never puts a code, a phrase or a recording in the proof, its answer or its errors.
- **It limits wrong codes itself.** Human Review never sees a code, only proofs, and a wrong code usually gives no proof at all, so the channel has nothing to send and Human Review counts nothing. The limit of 5 above only counts proofs that a channel sent and the verifier refused. A verifier has to count wrong codes, phrases or passes per person itself, refuse more after a few, and tell the owner.

Human Review trusts `verify` completely, so a mistake there is a way around everything else.

## An example

[`examples/chat-channel.ts`](../examples/chat-channel.ts) is a made-up chat channel with a made-up verifier. It shows the whole path, and the tests run it.
