# Use another passkey check

Portunus is the default, but Human Review only needs something that does four things. Set it in `verifier` in `~/.human-review/config.json`.

## A program

```json
"verifier": { "command": ["/usr/local/bin/my-check"], "proofType": "my-check" }
```

Human Review runs it with these arguments. It answers with one JSON object. An `error` in the object, any exit code but 0, or no answer within 10 seconds counts as a no.

| Arguments | JSON on standard input | Answer |
|---|---|---|
| `register-begin` | `person`, `code` | `registrationId`, `publicKey` |
| `register-finish` | `person`, `code`, `registrationId`, `credential` | `registered: true` |
| `challenge --payload-hash <hex> --person=<name>` | | `challengeId`, `publicKey` |
| `verify --json` | `format`, `payloadHash`, `person`, `proof` | `verified: true`, `userVerified: true`, and the same `payloadHash` and `person` |

`publicKey` goes to the browser's `navigator.credentials`, with binary values as base64url. Optional settings are `env` (extra environment variables) and `timeoutSeconds`.

## A module

```json
"verifier": { "module": "/opt/my-check.ts", "options": { "origin": "https://review.example.com" } }
```

The file exports `create(options)`, which gives an object of the type `Verifier` in [`src/verifier.ts`](../src/verifier.ts). [`examples/local-verifier.ts`](../examples/local-verifier.ts) shows a small one. **Don't use that one for real approvals:** it forgets everything on restart and anyone with the code can enrol.

## What it has to guarantee

- `verify` says yes only if this person's own device signed a challenge made for exactly this `payloadHash`, and the device checked the person (user verification).
- Each challenge works once and expires.
- Nobody can enrol without something that only the owner can hand out.

Human Review trusts this answer completely, so a mistake here is a way around everything else.
