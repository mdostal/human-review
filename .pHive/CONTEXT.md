# Project CONTEXT

Human Review holds an action until a person has decided on it.

## Terminology

- **Request**: one exact message or action that an app asks to be approved.
- **Kind**: what a request is, such as `message.send`. Settings belong to a kind.
- **App**: a program with a token that files requests and uses approvals.
- **Use**: the one time an app may act on an approval.
- **Verifier**: the adapter that checks passkeys. Portunus by default.
- **Guard**: the hook that stops agents from acting on mail and social sites.

## Key paths

- `src/engine.ts`: every rule about requests. `src/http.ts`: the service. `web/`: the page.
- `guard/`: the agent hook. `examples/`: demo, sample app and sample verifier.
- `guide/`: user guides. `docs/`: the public site, whose `tokens.css` the page also uses.

## Conventions

- No dependencies. Node runs the TypeScript directly.
- The refusal is tested first. An error never ends in an approval.
- Made-up people only, at `example.com`.

## Canonical references

- [KICKOFF.md](../KICKOFF.md): the owner's brief
- [Product brief](planning/product-brief.md): current scope and decisions
