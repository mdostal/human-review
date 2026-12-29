# Changelog

## Unreleased

- **Trying it with people** ([#39](https://github.com/mdostal/human-review/issues/39)): `usability/` has a session script and a notes form for watching someone who doesn't write software do the setup, and noting where they get stuck.
- **Install scripts** ([#39](https://github.com/mdostal/human-review/issues/39)): `curl -fsSL https://mdostal.github.io/human-review/install.sh | sh` on macOS and Linux, and `install.ps1` on Windows. They install into your own folders with no administrator rights. If there is no Node 22.18 or later, they download Node 24 from nodejs.org. Both downloads are checked against SHA-256 sums written in the script, and a wrong one installs nothing. Each script says at the top how to download and read it before you run it. They become usable with the first release made with `scripts/release.mjs`.
- **Starts when you log in** ([#39](https://github.com/mdostal/human-review/issues/39)): `start` adds Human Review to the things your computer starts when you log in, and says so in one line. `human-review login off` stops that, and `start` leaves it off from then on; `login on` turns it on again. It is a LaunchAgent on macOS, an autostart entry on Linux desktops and a file in the Startup folder on Windows, none of which needs administrator rights. If the port is taken by another program, `start` says which port to try.
- **The setup page** ([#39](https://github.com/mdostal/human-review/issues/39)): four steps, your name, your passkey, a sample request and done. The sample looks like a real request and is approved with the passkey, but nothing is sent and nothing is written to the log. Done offers adding your phone, connecting an app and Settings, all optional. Setup starts with this computer only; "Add my phone" leads to the guide part on reaching it from other devices ([#44](https://github.com/mdostal/human-review/issues/44)). A link from Settings for another passkey fills in the name and code by itself. The code in a link is removed from the address as soon as the page has read it.
- **`human-review start`** ([#39](https://github.com/mdostal/human-review/issues/39)): starts the service and opens the setup page in your browser. You need no `init`: until somebody finishes setup, the service shows only the setup page, and the first passkey makes that person the owner and signs that browser in. The setup code is only in the link, never in the terminal. `setup-link` prints the link for another browser, `reset` starts over and keeps the old files in a folder. In a coding agent's terminal, `start` says to run it yourself.
- **A built-in passkey check** ([#39](https://github.com/mdostal/human-review/issues/39)): without `--portunus`, `init` sets Human Review to check passkeys itself, with no other program. It knows ES256 and RS256 and refuses a device count that goes back. A second passkey, for yourself or someone the owner added, needs an approval with a passkey you have: Settings then gives a link that works once, for 10 minutes. Portunus still works as before when the config names it. Not reviewed independently yet; see [Security](SECURITY.md#the-built-in-passkey-check).
- **Everything on a request has to be read before Approve**, also the reason, the notes on passed checks, the links and what Votum records. Before, only the title, the message or action, the conversation, warnings and findings counted, and the rest could be missed. The reason keeps its line breaks.
- **Other devices** ([#44](https://github.com/mdostal/human-review/issues/44)): a new guide, [Other devices](guide/devices.md), covers the ways to run it (this computer only, Tailscale, an office network) with full steps for Tailscale and for an office proxy with a private certificate. **Settings** → **Devices and computers** shows the address, who can open it, a red warning when it is open to the internet (for example with Tailscale Funnel), and a link to `/reach`, a page that says on another device whether passkeys and notifications work there. **Link another computer** makes a token that can only ask and one command to paste there, `human-review link`; requests say which computer they come from, the list shows when each computer was last seen, and **Remove** refuses its token. `human-review move --origin` changes the address and says what to set up again; the log stays and the history shows **Address changed**. New call `GET /v1/me`; the API version is now `1.3.0`. The service still listens only on `127.0.0.1`.
- **Portunus requests** ([#40](https://github.com/mdostal/human-review/issues/40)): with `portunus` in the config, Portunus's own requests show in the waiting list, at `/portunus/<requestHash>`. The page shows the question, the item, the reason, what happens if you refuse, who asked (not verified) and what an approval allows, never a secret. The passkey answer goes back through Portunus's command line, and Portunus checks it. A no from Portunus is shown and not tried again; if Portunus can't be reached, nothing is approved. See [Setup](guide/setup.md#portunus-requests).

## 0.3.0 (2026-12-29)

- **Read on:** a press that comes too early, such as while the page fades in, reads on as soon as the lines on the screen count. **Approve** doesn't count in its first 0.3 seconds, so a press meant for **Read on** can't approve. While the button has the focus, only a held Enter is ignored; other keys move the page again.
- **For screen readers and keyboards** ([#27](https://github.com/mdostal/human-review/issues/27)): each page has its own title, without what a request says. Every **Remove** button says what it removes. An error in a form stands at its field. "Loading" and "Copied" are announced. **Back** puts the focus where it was. The keys can be switched off in the settings, for each device.
- **Channels:** when a proof check can't run, the answer says how many seconds to wait.
- **The changed lines of a pull request** ([#29](https://github.com/mdostal/human-review/issues/29)): an action can send them in `changes`, file by file, and the page shows each line, added, removed or unchanged, with the commit they belong to. They need `revision`, and the approval covers exactly those lines and that commit. They count as part of what has to be read before **Approve**. All patches together may have 100,000 characters; a longer change is refused with `too-many-changes` and its length. Hidden characters in the lines and file names are found and written out, and so are spaces, tabs and a carriage return at the end of a line. The page says that the commit can hold more files than the app sent. Channels get the lines quoted. The API version is now `1.2.0`.
- **The waiting list filters** by app, kind and warning ([#28](https://github.com/mdostal/human-review/issues/28)). The filter stays folded until you use it, the list says how many it leaves out, and **Show all** brings them back. A request opened by its address is shown even when the filter leaves it out.
- **Keys:** `g` goes to the first request and `/` to the filter, besides `j` and `k`. Still no key approves or refuses.
- **After an answer** the page shows the request that came after it in the list, under the same filter, instead of the first one. Each one still has to be read to its end before Approve works.
- **First steps** ([#30](https://github.com/mdostal/human-review/issues/30)): until everything is set up, the empty page lists the passkey, notifications, the first app and the first request, each marked done or not, with a way to do it. Notifications turn on right there. The list goes away when all is done. With Votum, only the passkey and notifications are listed.
- **The site** shows how it works in a diagram: your app, Human Review, your phone, and back to the app.

## 0.2.0 (2026-12-29)

**New look**

- A new logo: two hands that make an eye. New colours, the typeface Atkinson Hyperlegible, and light and dark designed alike. The page follows your device.
- Three small movements, and only fades if your device asks for less motion.
- **The title** counts as something to read before **Approve**, like the rest. Before, a very long title on a low screen could be approved before all its lines had been on it. That was so in 0.1.0 too.
- Fixed: after a failed load, the list came back only when something new arrived.
- **A message you haven't answered** is quoted whole in its warning, above the new one.
- **Approving despite a warning** takes a second press, **Approve anyway**, instead of a tick box.
- **Keys:** only `j` and `k` are left, to move between requests. The keys that approved or refused are gone.
- **The list** says what each request is about and names its warnings in words.
- **Votum:** approving no longer asks for an optional reason. Letting something through against the vote still needs one.
- The [site](https://mdostal.github.io/human-review/) is redone, with a demo to try.

**Everything else**

- **Who approved, how, and what it was used for** ([#8](https://github.com/mdostal/human-review/issues/8)): each request shows what was asked (app, agent, kind and the hash of the exact content), each answer (who, on the page or through which channel, which proof, who checked it, when), the use (which app, when, sent, failed, unknown or never used) and what came after (replaced by an edit, expired, or cancelled because the conversation moved on). An automatic decision names the setting that made it. Answers from before read **Passkey, on the page**.
- **History** says at the top whether the log is intact, with the number of entries, when it was checked and the last hash. A damaged log names its first broken entry, stops every approval and use, and says what to do; every page says it is damaged. The owner can export the log, and `human-review check-log <file> --last-hash <hash>` checks the export without a running service. History filters by person, channel, proof, app, kind, state, dates and approved but never used, and can show settings changes (what changed, who confirmed it), apps, channels and stops in the same timeline.
- **Your own kinds of approval:** an app can send its own fields, such as for paying an invoice, and the page shows each field clearly. A value can be marked as code, to be shown exactly.
- **MCP server:** `human-review mcp` lets an agent ask, wait, use the approval and report. It can't approve, resume or change settings.
- **API version and description:** `GET /v1/openapi.json` describes the API, the header `Human-Review-API` gives its version, and the tests check both against the running service.
- **Recipes**, each tested: a shell script, a CI step, an agent over MCP and a Python app over HTTP. The demo prints a token for your own first request.
- **Channels** (a proposal, see [guide/channels.md](guide/channels.md)): another tool, such as a chat, can show a request and pass on the answer with a proof of who gave it. The proof holds for one version of the request, one choice, one person and a few minutes. The owner connects and removes a channel with the passkey, and the settings of each kind say which channels and proofs are enough; out of the box none are. A text too long for a channel is answered on the page, a request counts the first valid answer only, and after 5 failed proofs the channel is blocked for that person until the owner unblocks it. **Stop all** stops channels too. The log keeps the channel, the kind of proof and who checked it, never a code. A made-up chat channel and code check are in `examples/`. What an app wrote over several lines is quoted line by line, everything else stays on one line, and the conversation's id is in the text, so an app can't make up lines that look like Human Review's. One proof is checked at a time per person and channel, and each try counts before the check. The default kind can't allow channels, a new channel can't take over a removed one's permission by its name, and a channel can wait for the list to change. The verifier has to limit wrong codes itself.
- **Log format:** once a channel was connected, the log holds events that version 0.1.0 doesn't know, and 0.1.0 won't start with it ("The log has an unknown event"). Going back after that needs a copy of the log from before the first channel.
- **Votum's messages** are shown whole, with the conversation, the warnings and the same steps as Human Review's own.
- **Votum's public comments** (`votum.human-request/3`) are shown with **Public: everyone can read this** above their text and the post they go under: its author, its address and its text. They are marked Public in the list and the history. A comment whose post changed says so. A comment in any other format, or one that breaks a limit, can't be answered.
- **What Votum says**, such as that an earlier round may have been sent already, stands above the message.
- **When a panel says no**, the owner has the last word: the votes with their reasons, the findings and the link come first, then **Let it through** (needs a reason) or **Keep it blocked** (doesn't). The history then says "You kept it blocked". A Votum that can't record a no yet says so.
- **Read on** goes to the next part you haven't seen. **Approve** comes only after every line of the warnings, what Votum says, the conversation, findings and the message has been on the screen, also on low screens and after a jump to the end. A line counts only once the browser drew it: fast presses, taps while the page is frozen and a held Enter key skip nothing. The reason, who asked, the links and what Votum records stand below, and reading them isn't enforced. While you are zoomed in with two fingers, nothing counts as read.
- **The conversation** stands next to the message, with its id.
- **Recipients** stand one by one, and an attachment's hash is shown whole.
- **History** holds Votum's requests too, page by page, with search over all of it and a full page for each.
- **Stop all** stops Votum too, says so when that failed, and shows when Votum was resumed since, also while a request is open. It works while the list still loads.
- **A lost answer:** when nobody confirmed your answer, the page says that it isn't known whether it counts.
- **Notifications** also for Votum's requests that arrived while Human Review was off.
- **Hidden characters:** thousands more are found and written out, such as unassigned ones that show nothing.
- **Offers and money:** an amount in an action or in an app's own fields, and an offer in a message, need the owner's approval on top of what the settings say. Before, the owner alone decided about an offer in a message, even if the settings asked for two people. Amounts are found by their currency, so some ways to write one are missed.
- **Approving by itself:** a kind that is approved without a person now waits for one if the request has an app's own fields or any digit in its text, because it could be an amount nobody recognised. The page says why it waits. The owner can allow that for a kind in the settings. New installations allow it for `portunus.password.dev`; in an existing one with changed settings, allow it there if the names of your test passwords have digits.
- **Refusing after approving:** whoever approved can still refuse while others are asked. If someone who has to approve was removed, the page says that the request can't be approved any more.
- **A check that couldn't run** doesn't count as a failed proof on a channel, if the program can't be started or the verifier says `unavailable`. The next try then has to wait 10 seconds.
- **An app's own fields** say above them that the app chose the names and that this isn't a message. Labels that look the same are refused, and repeated spaces show.
- **The log** is read again only when something else touched it, or after a day, so History opens quickly with a long log. A change is noticed before the next approval or use, also when the file's size stays the same.
- **MCP:** a line that isn't a request, or is a batch, gets an error instead of ending the server. The version 2025-03-26, which needs batches, is no longer offered.
- **approve-then-run.sh** keeps the token from the approved command, and the command's exit code when the result can't be reported.
- **When you update:** a request that already waited to be approved by itself now waits for a person if it has own fields or a digit. A message with an offer, or an action with money or `offer: true`, that only the owner approved, and that wasn't used yet, waits again if the setting also needs someone else.
- **Going back to an older version:** first disconnect the channels, because it leaves an app's own fields out of their text. Then answer or cancel every waiting request that has own fields, names money or has `offer: true`: an older version takes the owner's approval alone as enough. Do the same with every waiting request of a kind that approves by itself, because an older version may approve it without a person. It doesn't start with this log once someone tried a proof on a channel, and 0.1.0 not once a channel was added. It also refuses to save settings that allow digits for a kind, so switch that off first; it is on for `portunus.password.dev` unless you changed it.
- Fixed: a kind called `constructor` showed program code instead of its name.
- Fixed: "Waiting" wasn't marked in the menu while a request was open.
- Fixed: an error in the browser's console when the next page opened before the last one had faded in.
- Fixed: a Votum that took over 5 seconds left the page empty.
- Fixed: the word "null" at the top of the page while everything is stopped.

## 0.1.0 (2026-12-24)

The first release.

- **Requests:** apps ask for one exact message or action. Requests with no reason, no contact type or an unfilled placeholder are refused.
- **Page:** list, request, edit, refuse with a reason, history and settings, for phones and computers.
- **Approvals:** signed with a passkey, for one text and one use. Cancelled if the conversation moves on.
- **Settings per kind:** who approves, how many, how long it lasts, and what no answer means.
- **Notifications** without content, and **Stop all**.
- **Log** that shows if it was changed.
- **Passkey check as an adapter**, with Portunus as the default.
- **Votum's requests** in the same list.
- **Guard** for Claude Code and Codex. It is not tested in Codex yet.
