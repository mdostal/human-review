## Product Discovery Brief

Built from [KICKOFF.md](../../KICKOFF.md) and the owner's answers on 2026-12-23. Items marked *(assumed)* were not said by the owner.

### Problem Statement

People who let agents use their signed-in accounts cannot stop a wrong action before it happens. A rule in a prompt does not help, because the agent decides whether the rule applies.

### Target Users

- **Primary persona:** one owner running several agents, who needs to approve or refuse quickly from a phone or laptop.
- **Secondary persona:** a team that wants two or more people to approve some actions.
- **User evidence:** reports from people who run agents this way. KICKOFF.md lists five failures to prevent.

### Competitive Landscape

- **Existing alternatives:** the approval prompts built into agent tools, GitHub's required reviews, and Portunus's own approval prompts for secrets. *(assumed)*
- **Key gaps:** each covers one tool or one kind of action. None covers a message sent by a browser click. *(assumed)*
- **Build rationale:** one place to be asked, with the same proof, for every kind of action.

### Value Proposition

- **Core differentiator:** the approval is tied to a person's passkey and to the exact content.
- **Unfair advantage:** Votum and Portunus already have the matching request format and passkey check, in open PRs.
- **Switching motivation:** one queue and one history in place of a prompt in each tool.

### Success Metrics

- **Primary metric:** zero actions of a covered kind that went out without a valid approval or an owner-set automatic rule.
- **Secondary metrics:** time to approve on a phone (under 15 seconds); share of requests rejected or edited.
- **Minimum success bar:** all five failures from KICKOFF.md pass as end-to-end tests.

### MVP Scope

See the [product brief](product-brief.md#features).

### Technical Constraints

- **Platform:** web, with a small server. The agent guard is a separate installable part.
- **Performance:** no special requirements.
- **Compliance:** none identified. The repo is public, so tests and docs use made-up people only.
- **Infrastructure:** self-hosted, port 7806. Passkeys need HTTPS and a stable hostname.
- **Integrations:** Portunus (passkey check), Votum (optional), Claude Code and Codex (agent guard).

### Key Decisions Made

See [Decisions](product-brief.md#decisions) in the product brief.

### Open Questions

See [To check before the architecture](product-brief.md#to-check-before-the-architecture).

### Session Notes

KICKOFF.md had settled most of the discovery. The owner's main addition was that every kind of approval has its own settings, including automatic answers. The owner was firm that this stays a small tool and that wider rules belong in Votum.
