# Connect an app

An app does four things: it asks, waits, uses the approval, and says what happened. If any step fails, it doesn't send.

The app needs a token from **Settings** → **Apps**. Keep the token where only the app can read it.

Short, tested ways to connect from a shell script, a CI step, an agent over MCP and an app in another language are in [Recipes](recipes.md).

A tool that shows requests to people elsewhere and passes on their answers, such as a chat, is a channel, not an app. See [channels](channels.md).

## With the client

`src/client.ts` needs nothing but Node.

```ts
import { HumanReview } from "/path/to/human-review/src/client.ts";

const review = new HumanReview({ token: process.env.HUMAN_REVIEW_TOKEN });

const asked = await review.ask({
  key: "reply-481-1",
  kind: "message.send",
  why: "Priya has to confirm the number of people by tomorrow.",
  contactType: "existing-client",
  content: { type: "message", channel: "email", account: "olive@example.com", to: ["priya@example.com"], subject: "Re: Thursday", body: "Hi Priya, …" },
  thread: { id: "481", state: "a1", unanswered: false, messages: [{ from: "priya@example.com", at: "Mon 09:12", text: "…", mine: false }] },
});

const answer = await review.wait(asked.requestId);
if (answer.state === "approved") {
  await review.sendOnce(answer, () => readThreadState("481"), (content) => mailbox.send(content));
}
```

`sendOnce` uses the approval, calls your function with **the approved content**, and records the result. Send that content and not your draft, because the person may have edited it. [`examples/sending-app.ts`](../examples/sending-app.ts) is a whole app.

## From a shell

```bash
export HUMAN_REVIEW_TOKEN=…
human-review ask < request.json      # prints the requestId
human-review wait <id>               # exit code 0 only if approved
human-review use <id> --thread-state a1   # prints the content to send, once
human-review result <id> sent
```

For anything but a message, leave `--thread-state` out. For a message to someone you have no conversation with, use `--thread-state none`.

## What you send

| Field | |
|---|---|
| `kind` | What this is, such as `message.send`. The owner's settings for that kind apply |
| `content` | A message, an action, or your own fields, see below |
| `why` | Why this, why now. At least 15 characters |
| `contactType` | For messages: `existing-client`, `lead`, `peer`, `vendor`, `personal` or `other` |
| `thread` or `newConversation: true` | For messages: the conversation so far, or that there is none |
| `key` | Optional. Your own id. Asking again with the same key gives the same request and not a second one |
| `ifRefused`, `askedBy`, `links`, `checks`, `offer` | Optional. Shown to the person |

A **message** has `channel`, `account`, `to`, `body`, and optionally `subject` and `attachments` (name, SHA-256 and size). Its kind starts with `message`.

An **action** has `title`, `target`, and optionally `revision` and `text`. For a pull request, put the commit in `revision`, so that the approval covers that commit.

A pull request can also send its **changed lines** in `changes`, so that the person sees them on the page and doesn't approve something only GitHub shows. Each entry has `file`, `patch` and, for a renamed file, `previousFile`. `patch` is the file's unified diff without its header: hunks that start with `@@`, then lines that start with `+`, `-`, a space or `\`. That is the `patch` GitHub gives for each file of a pull request. `changes` needs `revision`, and the approval covers exactly these lines and that commit: send the lines of the commit you'll merge, and merge only that commit.

All patches together may have 100,000 characters, in up to 300 files. A longer change is refused with `too-many-changes`, which says how long it is; split it into smaller pull requests. A whole request may have 512 KB. A binary file and a file that only got a new name have no lines, so they can't be in `changes`: name them in `text`. The page says that the commit can hold more than the files you send. Hidden characters in the lines and file names give the warning `hidden-characters` and are written out on the page. So are spaces, tabs and a carriage return at the end of a line. Digits and amounts in the lines count as in the rest of an action, see below.

```json
{ "type": "action", "title": "Merge pull request 12: add the spring menu", "target": "example/cafe#12 into main",
  "revision": "9f1c2ab44e07d1b0c5a8e3f6d2b7a9c0e4f81d35",
  "changes": [{ "file": "menu.md", "patch": "@@ -1,3 +1,3 @@\n # Menu\n-Winter soup\n+Spring salad\n Bread" }] }
```

**Your own fields** are for any other kind of approval, such as paying an invoice. They have `title` and `fields`, a list of up to 50 `{ "label", "value" }` with labels that differ. Two that only look the same, such as with another kind of space or a Cyrillic letter, are refused. A value with `"format": "code"` is shown exactly as it is, in a fixed-width font, and isn't checked for placeholders. Pick your own kind, such as `invoice.pay`. Until the owner sets something for it, it follows the settings for `default`.

An amount of money in an action or in your own fields, or `offer: true`, or an offer in a message, means that the owner has to approve as well as the people in the settings. Amounts are found by their currency, so some ways to write one are missed; set `offer: true` when you know it's about money.

A kind that the settings approve automatically still waits for a person if the request has a warning, your own fields or any digit in its text: a message's subject and body, or an action's title, target, revision, text and changed lines. The owner can allow own fields and digits for a kind.

```json
{ "type": "fields", "title": "Pay invoice 2026-114", "fields": [
  { "label": "Pay to", "value": "Green Grocer Ltd" },
  { "label": "Amount", "value": "EUR 1,240.00" },
  { "label": "IBAN", "value": "DE89 3704 0044 0532 0130 00", "format": "code" }
] }
```

`thread.state` is any text that changes whenever the conversation does, such as a hash over the message ids. Read it again just before sending. If it changed, the approval is cancelled.

## Over HTTP

The service answers on `http://127.0.0.1:7806`. Send `Authorization: Bearer <token>`.

| Call | |
|---|---|
| `POST /v1/requests` | Asks. Gives `requestId`, `requestHash`, `state` and `warnings` |
| `GET /v1/requests/<id>?wait=25` | The state now, or as soon as it changes, for up to 60 seconds |
| `POST /v1/requests/<id>/use` | `{ "requestHash", "threadState" }`. Gives the content to send. Works once |
| `POST /v1/requests/<id>/result` | `{ "outcome": "sent" }`, or `failed` or `unknown` |
| `POST /v1/stop` | Stops everything, and Votum if it is connected. Only the owner can resume. `votum.stopped` is `false` if Votum could not be stopped |
| `GET /health` | 200 if the service can still write its log |
| `GET /v1/openapi.json` | The calls and their answers as OpenAPI 3.1. The tests check it against the running service. The calls for [channels](channels.md) are a proposal and not in it yet |

Every answer to an app has the header `Human-Review-API` with the version of this API, now `1.3.0`. A new optional field raises the minor version. Anything an existing app would notice gets a new path, `/v2`.

| State | What to do |
|---|---|
| `pending` | Wait |
| `approved` | Use it before `expiresAt` |
| `replaced` | The person edited it. Follow `replacedBy` |
| `denied` | Don't send. `reason` says why |
| `expired`, `cancelled` | Don't send. Ask again if it still makes sense |
| `used` | You already have your one permission |

Errors look like `{ "error": { "code", "message" } }`. The usual ones when asking are `missing-reason`, `missing-contact-type`, `missing-conversation`, `unfilled-placeholder`, `too-many-changes` and `kind-not-allowed`. An app can ask 300 times an hour and have 200 requests waiting.

If a send fails and you don't know whether it went out, record `unknown`. There is no second permission for the same request.
