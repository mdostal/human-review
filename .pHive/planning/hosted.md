# Plan: a hosted Human Review with logins

> **A plan only, for the owner to decide on.** Nothing in it is built or online. [Issue 45](https://github.com/mdostal/human-review/issues/45).

## The short answer

**Recommendation: host the address and leave the data and the page with the person.** It's called a "hosted address" below (way C). Human Review keeps running on the person's own computer. The host gives it a public `https://` name and passes the encrypted traffic on, so the host can't read or change it. That keeps today's promise, adds no port, and costs about €20 to €60 a month to run at the start.

**Don't build normal hosting (way A) yet.** It's the only way that serves people who want to run nothing at all, but then the host can read every request and could approve one itself. Build it only if the owner accepts that changed promise, and only after the hosted address shows people want it.

**Skip browser-only decryption (way B).** It protects against a stolen database, not against the host, because the host still sends the page that does the decrypting. It also moves the price, placeholder and digit checks out of the service.

**Everything someone can run themselves stays free and MIT**, the relay for the hosted address included. Only running it for people is paid.

## What has to be true first

The hosted address carries the product as it is. These come before it, whatever the owner decides:

1. Portunus releases its passkey commands ([pull request 346](https://github.com/mdostal/portunus/pull/346) is merged, not released).
2. Approving has been tried on a real phone with a real passkey, not only a virtual one in Chromium.
3. At least one real sending app uses it. Without one, nobody needs a hosted version.

## Today

Human Review runs on one computer and listens only on `127.0.0.1` ([architecture](architecture.md), [other devices](../../guide/devices.md)).

- One process keeps the requests in memory and writes every event to a log. Each line carries the hash of the one before, so an edited line stops the service.
- Settings and apps are events in that log, signed with the owner's passkey.
- A passkey answer signs the hash of the exact request. Portunus, on the same computer, holds the passkeys and checks the answer.
- Pushes are empty: the phone learns only that something is waiting.
- To reach it from a phone, people use Tailscale or an office proxy. "Hosted" is already a row in that guide, marked "later".

**No third party can read or change what someone approves.** Any hosted version has to say plainly whether that stays true.

## The three ways

| | A. Normal hosting | B. The browser decrypts | C. Hosted address, data stays with the person |
|---|---|---|---|
| Where the service runs | At the host | At the host | On the person's computer |
| Where the log and passkeys are | At the host | At the host, the text encrypted | On the person's computer |
| Who sends the page | The host | The host | The person's computer |
| Person has to run something | No | No | Yes: `human-review serve` and the relay link |
| Port opened | No | No | No: the computer connects out |

### What the host can see and change

| The host, or someone who breaks in there | A | B | C |
|---|---|---|---|
| Read the text of requests | **Yes** | Not from the database. **Yes** by sending a changed page | No |
| Approve a request itself | **Yes**: it checks the passkeys and answers the app's "use" | **Yes**, the same | No: the person's own service checks the passkey |
| Show the person one text and have them sign another | **Yes** | **Yes** | Only by getting a certificate for the person's name (see risks) |
| Change or delete the log | **Yes**, and the chain can be rebuilt | **Yes** | No |
| Run the price, placeholder and digit checks | Yes | No, the service can't read the text | Yes, on the person's computer |
| See who uses it, when and how much | Yes | Yes | Yes: names, connection times and bytes |
| Stop it working | Yes | Yes | Yes. Then nothing is approved, which is safe |

The row that decides it: **in A and B, the host is the passkey check.** A passkey signs bytes; the phone doesn't show the text. Whoever sends the page and checks the answer can make an approval out of nothing. B's encryption doesn't change that.

A can be made harder, not safe: the sending app could check the passkey signature itself, against keys the person gave it, instead of trusting the host's "use". `client.ts` doesn't do that today. It still leaves the host able to read everything and to send a page that shows something else.

## Way C in detail

```mermaid
flowchart LR
  P[Phone or laptop] -->|HTTPS to olive.review.example| R[Relay at the host]
  A[Agent on another computer] -->|HTTPS, app token| R
  R -->|the same encrypted bytes| C[Link on the person's computer]
  C --> S[Human Review :7806 on 127.0.0.1]
  S --> V[Portunus]
```

- **The relay doesn't decrypt.** It reads only the name the browser asks for (SNI) and passes the bytes on to the computer that holds that name. The certificate and its key are on the person's computer, so HTTPS ends there.
- **The person's computer connects out** to the relay and keeps the connection open. No port, no router change. This is what Tailscale Funnel and Cloudflare Tunnel do, but those end HTTPS at their side; this relay must not.
- **Passkeys work**, because the page has a stable `https://` name. The name belongs to the person: `olive.review.example`, or their own, such as `review.example.com`. Moving there is `human-review move`, which exists.
- **The certificate:** the computer gets it from Let's Encrypt with a DNS check. For names under the host's domain, the relay offers a small, narrow DNS answer for that check. For their own domain, the person sets it up.
- **Agents on other computers** use the same address with an app token, as [Link another computer](../../guide/devices.md#link-another-computer) does on Tailscale today. Agents on the same computer keep using `127.0.0.1`.
- **Pushes** stay empty. The link in them uses the hosted address.
- **If the computer is off,** the page doesn't open and nothing is approved. That's the same as today, and it has to be said on the sign-up page.

### What has to be built for C

| Part | Size | Notes |
|---|---|---|
| Relay: SNI routing, out-going links, one name per link | Medium | Node, no dependencies, as the rest. Open source |
| `human-review link-hosted`: connect out, renew the certificate, show the address | Small | Reuses `move` and the address check (`/reach`) |
| Accounts at the host: sign in, pick a name, see the computer's state, pay | Medium | Sign-in with a passkey. Only for the relay |
| Settings → Devices: show "hosted address" and its warnings | Small | The red "anyone on the internet" warning applies: it is reachable from anywhere, and only the passkey and sign-in protect it |
| A watch on certificate logs for the person's name | Small | The service warns, and can stop all, when a certificate it didn't ask for shows up |

## Accounts, teams and logins

- **Two separate logins, on purpose.** The host's account is for the name, the computer link and paying. Approving still happens on the person's own service with their passkey there. A host account can't approve anything, in any way.
- **Host account sign-in:** a passkey first, an email link to get back in. No passwords.
- **Teams:** one hosted address per Human Review service. A team shares one service and adds approvers in its settings, as today ([settings per kind](../../README.md#settings-for-each-kind-of-approval)). The host account lists who may manage the name and the bill.
- **Single sign-on (SAML, OIDC):** for the host account, through a provider such as WorkOS. It does not replace the passkey for approving. A company may want its own identity to manage passkeys later. That's a change to the verifier, and [the adapter](../../guide/adapter.md) already allows another one.
- **Keeping customers apart:** in C, each customer's data never leaves their computer. The relay holds names, a link key per computer and connection records. A bug in the relay could send one customer's traffic to another's computer, but HTTPS fails there because the certificate is wrong, so the page doesn't open. Tests for that come first.
- **If A is ever built:** one process and one volume per customer (for example one small machine each), not a shared database. That keeps today's design, in which one process owns one log, and keeps one customer's bug from reading another's data.

## The log

| | C (recommended) | A (if ever built) |
|---|---|---|
| Where | The person's computer, as today | At the host, one per customer |
| How long | As long as the person keeps it | Chosen per account: 1 year to start, up to 7 |
| Export | The file itself; `human-review check-log` checks it | The same file, downloaded, checked the same way |
| Delete | The person deletes the file | A deleted part leaves a signed record of its last hash, so the rest still checks. Deleting the account removes the volume at once and backups within 30 days |
| What the host keeps | Names, connection times, bytes. 30 days | All of it, plus backups |

## Cost to run

Prices are list prices found on 2026-12-29 and **not checked against an invoice**. Hetzner raised its prices twice in 2026; check before deciding.

| | C at the start (up to a few hundred computers) | A at the start (up to 100 customers) |
|---|---|---|
| Servers | Two small servers in two regions, about €6 each a month | One small machine per customer, about €4 to €6 each: €400 to €600 for 100 |
| DNS, domain, monitoring | €10 to €30 a month | €20 to €50 |
| Backups | None, the host holds no data | €20 to €50 |
| Sign-in for teams (WorkOS) | Free up to 1 million users. SSO about $125 a month per company that uses it | The same |
| **Total, without SSO** | **about €20 to €60 a month** | **about €450 to €700 a month** |
| Looking after it | A few hours a month. If it's down, nothing is approved, which is safe | On call: if it's down, people's sending stops, and a break-in exposes everything. A security review before it opens |

**Who looks after it:** the owner, or Dostal Technology. C is small enough for one person. A isn't, mostly because of the duty that comes with holding other people's messages.

## What it would cost people

A suggestion, for the owner to change:

| Plan | Price | What |
|---|---|---|
| Run it yourself | Free | Everything, as now. The relay too, for people who want their own |
| Hosted address, one person | Free, or $3 a month | One name under the host's domain |
| Hosted address, team | $5 per approver a month | Their own domain, several managers, priority help |
| SSO for a company | From $150 a month | Covers the per-company SSO cost |

Free for one person keeps it in line with "free and open source, always". The relay costs almost nothing per person, so a free plan is affordable up to a few hundred.

## What stays free and open source

- The service, the page, the MCP server, the guard, the client and the examples. As now.
- The relay and `link-hosted`. Anyone can run their own hosted address.
- The log format and its check, so an export works without the host.
- Paid is only: running the relay, the names under the host's domain, SSO for the host account, and help.

## Open risks

| Risk | What it means | What to do |
|---|---|---|
| The host controls the DNS for names under its domain | It could get a certificate for `olive.review.example` and read or change the traffic. The only gap in "the host can't" for C | Certificate-log watch with stop all; CAA records that allow only the person's own ACME account; recommend their own domain to teams |
| People think "hosted" means "nothing to run" | C needs a computer that's on | Say it on the sign-up page. Measure how many leave because of it before deciding on A |
| Reachable from the whole internet | Today's guide keeps the page private. A hosted address is open to anyone who finds it | Passkey sign-in stays required; rate limits at the relay; the warning in settings |
| One more service to keep up | The relay needs updates, certificates and watching | Small, no dependencies, two regions. If it's down, nothing is approved |
| A carries the whole risk of holding messages | Break-in, legal requests, privacy laws (GDPR) | Don't build A until the owner accepts this, with a review by someone outside the project |
| Not tried on real phones yet | A hosted version would be the first real use for many | "What has to be true first", above |
| Prices | Server prices rose in 2026; SSO prices differ by source | Check before deciding |

## Decisions for the owner

| # | Question | Recommendation |
|---|---|---|
| 1 | Which way? | C, the hosted address |
| 2 | Is it ever acceptable that the host can read and approve (A)? | Not now. Decide again after C has been used for 3 months |
| 3 | Free for one person? | Yes |
| 4 | Which domain for the names? | A new one just for this, not `mdostal.com` |
| 5 | Who runs it? | The owner or Dostal Technology, under its own terms of service |
| 6 | When to start? | After "What has to be true first" |

## Order of work, if C is approved

1. Relay and `link-hosted` in this repo, with the refusal tests first: wrong name, wrong certificate, a link for another name, the computer off.
2. Run it for the owner and two or three testers for a month, free.
3. Host accounts and payment.
4. Open it.
