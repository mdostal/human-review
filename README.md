<p align="center">
  <img src="docs/assets/logo.svg" alt="Human Review mark" width="64" height="64">
</p>

# Human Review

**Review and sign off on queued agent actions from the Pantheon `approval` plugin in one calm, UI-only dashboard.**

> **Early scaffold (`pages-only`)** — This repository currently contains the Pantheon Level 2 plugin contract, W3C brand tokens, SVG mark, and GitHub Pages showcase. The runtime dashboard implementation is tracked separately.

**[Pages Site](https://mdostal.github.io/human-review/)** · **[Pantheon Tools Hub](https://tools.mdostal.com)** · **[Upstream `approval` Plugin](https://github.com/mdostal/approval)**

![Human Review interactive concept preview (fictional sample data)](docs/assets/preview-light.png)

## What It Is

`human-review` is a **Level 2 (UI-only)** Pantheon plugin. It consumes the [`approval`](https://github.com/mdostal/approval) engine's capture records (`requires_plugins: ["approval"]`) and renders them for human review:

- **Pending approvals queue** — inspect held agent actions and policy rules before deciding.
- **Decision history** — browse completed approve and reject verdicts captured upstream.
- **Audit trail** — trace who decided, when, and against which capture record.
- **Strict UI-only boundary** — no engine state of its own; persistence, quorum rules, and authorization live in `approval`.
- **Catalog manifest port:** `:7806`.

## Status: Today vs. Planned

| Area | Status | Notes |
|---|---|---|
| Plugin contract, brand tokens & docs | Shipped | Manifest contract (`:7806`, `requires_plugins: ["approval"]`), MIT license, `.pHive/brand/` tokens & logo, and `/docs` GitHub Pages showcase. |
| Runtime Level 2 dashboard UI | Planned | Live client consuming `mdostal/approval` capture records — tracked separately. |

## Quickstart

Clone the repository and preview the documentation site and concept preview locally:

```bash
git clone https://github.com/mdostal/human-review.git
cd human-review
python3 -m http.server 7806 --directory docs
```

Open `http://127.0.0.1:7806/` in your browser.

### Pantheon Catalog Manifest Contract

```json
{
  "name": "human-review",
  "level": 2,
  "ui_only": true,
  "port": 7806,
  "requires_plugins": ["approval"]
}
```

## Design System & Brand

Brand assets and W3C Design Tokens live under [`.pHive/brand/`](.pHive/brand/):

- [`.pHive/brand/brand-system.yaml`](.pHive/brand/brand-system.yaml) & [`.pHive/brand/brand-guide.html`](.pHive/brand/brand-guide.html)
- [`.pHive/brand/tokens.json`](.pHive/brand/tokens.json) (wired directly into [`docs/tokens.css`](docs/tokens.css))
- [`docs/assets/logo.svg`](docs/assets/logo.svg) & [`docs/favicon.svg`](docs/favicon.svg)

## License

[MIT](LICENSE) © 2026 Mathew Dostal
