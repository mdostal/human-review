## Work Report: Design Review, app and site restyle (artifact_target: implementation)

Sources: `accessibility.md` (A), `motion.md` (M) and `design.md` (D) in this folder, checked against the code on this branch and `.pHive/design/app-and-site/brief.md`. The number after a letter is the finding in that critique.

- **NEW** came with this branch, **OLD** was there before. The critiques judged this; I checked it again only for finding 1.
- Paths without a folder: `app.js` and `style.css` are in `web/`.
- I read the code for every finding below. I ran only finding 1. The other measurements come from the critiques.
- 43 findings: 1 blocking, 19 significant, 23 cosmetic. Three need the owner (17, 18, 19). Three need no change (41, 42, 43).

## Findings

### Blocking

1. `web/style.css:141` — With text at 200%, the label "Subject" is printed over the start of the subject. This text gets signed, and "Read on" still counts the line as seen. [severity: blocking] [domain: accessibility] NEW, A2
   - Run again at 390px with a 32px root font (in the fallback font): the label ends at 121.5px and the value starts at 101px. A2 measured 17px of overlap. The old column was at least 72px and could grow to 128px.
   - **Fix:** set the label columns in rem: `4rem` (141), `6rem` (140, 248), `8rem` (247). Nothing changes at the normal text size.

### Significant: code fixes

2. `web/style.css:31`, `:259` — In high contrast mode every tab and every row of the queue looks current. [severity: significant] [domain: accessibility] NEW, A1
   - **Fix:** in the `forced-colors` block (270), give `#top nav a:not([aria-current])` and `.rail a:not([aria-current])` `border-color: Canvas`.
3. `web/app.js:1055`, `:1005` — "Nothing is waiting" is rebuilt every 5 seconds, and keyboard focus is lost each time. [severity: significant] [domain: accessibility] OLD, A3
   - **Fix:** in a quiet refresh, do nothing if the data is the same. If it changed and the focused element is gone, focus `main`.
4. `web/app.js:178`, `:1076` — "Votum is NOT stopped" and a stop made elsewhere are not announced. In the second case the banner is also added above the screen for anyone who has scrolled down. After an ordinary stop, the same fact stands there three times. [severity: significant] [domain: accessibility] OLD, A4 and D12
   - **Fix after "Stop all":** always send the banner's first sentence through `notice()`, with the class `hide`. The page scrolls to the top, so the banner is in view.
   - **Fix for a stop made elsewhere:** send it as a visible `notice(…, "bad")`, and clear it when the stop ends.
5. `web/app.js:871`, `:889` — After "Add app" or "Add channel", focus is lost and the token that is shown only once is not announced. [severity: significant] [domain: accessibility] OLD, A5
   - **Fix:** give the new banner `tabindex="-1"` and focus it.
6. `web/app.js:102`, `:111`, `:438` — The result message disappears after 6 seconds and the text jumps 74px while someone reads. The first press on "Read on" clears it too, so that press only moves the text. [severity: significant] [domain: motion] OLD, M1, M2, constraint A11y 29
   - **Fix, three small parts:** remove the timer. Don't clear the message in `press` when the button is a main button without `.ready`. Add `body:has(.actions) #notice:not(:has(.bad)) { position: static }`, so that the message scrolls away and doesn't cover text for the whole read.
   - **Safety:** keep the check in line 438 (`place()` against `counted`). Removing it would also cure the lost press, but then "Read on" could skip lines that were never drawn.
7. `docs/motion.css:22` — Opening the site with `#install` rolls 4,618px in about 1.1 seconds. The owner allows no opening movement. [severity: significant] [domain: motion] OLD, M3
   - **Fix:** delete lines 21 and 22, and write "three" in line 1. Limiting it to clicks would need a script.
8. `web/app.js:656` — In a Votum request the bar takes 265 of 844px, because the reason field is always open. [severity: significant] [domain: design] OLD, D5
   - **Fix:** open the field after "Refuse" or "Abstain", as `refuse` does at 514. Keep it open for an overrule, where "Let it through" needs a reason.
   - Side effect: an optional reason with an approval, which `send` accepts today (646), can no longer be written.
9. `web/app.js:798-802` — On a phone, about 1,000px of log text and filters come before the first row of History. [severity: significant] [domain: design] OLD, D1
   - **Fix:** keep Search and State, and put the rest in the existing `fold("More filters", …)`.
10. `web/app.js:804` — History shows settings changes, apps and stops twice when the box is ticked. The lower list also ignores the filters. [severity: significant] [domain: design] OLD, D2
    - **Fix:** delete the lower list **and tick "Settings, apps, channels and stops in the timeline" from the start**.
    - **Safety:** deleting the list alone, as D2 proposes, would hide who changed a rule or resumed sending until someone finds the box. `test/page.test.ts:272` looks for the old heading.
11. `web/app.js:580-583` — A request that nobody has answered shows "Answered" and "Used" sections about things that have not happened. [severity: significant] [domain: design] OLD, D6
    - **Fix:** while it is pending without answers, show only the "Asked" list.
    - **Safety:** D6 wants to keep only the hashes. That would also remove the exact time, and together with D9 the kind would be nowhere on the page.
12. `web/app.js:479`, `:249`, `:763`, `:839`, `:893` — Codes such as "message.send" stand where names exist. [severity: significant] [domain: design] OLD, D9
    - **Fix:** use `nameOf(KINDS, kind)` in the request header, the rail and the History rows. Use `kindText(kind)` (name and code) in the app list and "Add an app", because a permission is given there.
    - **Safety:** don't drop the kind from the header, as D9 proposes. It decides which rule applies.
13. `web/app.js:165`, `:1005` — A record opened from History underlines "Waiting", above a link "Back to history". [severity: significant] [domain: design] OLD, D10
    - **Fix:** in `update`, call `put(content)` before `frame()`, and let `frame` choose History when `main` holds a `.single`.
14. `src/verifier.ts:50` — A wrong code gives "The passkey check said no: wrong_code." [severity: significant] [domain: design] OLD, D11, constraint A11y 31
    - **Fix:** for the reason `wrong_code` only: "This code is wrong or too old. Get a new one."
    - **Safety:** line 50 also serves sign-in and approvals. One sentence for every reason, as D11 can be read, would call a refused passkey a wrong code.
15. `docs/index.html:49-50`, `:95-98` — The site's pictures show the previous app: green "Approve", rounded cards. [severity: significant] [domain: design] OLD, A8, brief §10
    - **Fix:** take new pictures after all other fixes, and check each `alt`. The phone crop is not "on a laptop". Decide 17 first, because it removes half of the pictures.
16. `docs/index.html:60-65`, `:145`, `:157` — Two places on the site say something that is wrong or comes too late. [severity: significant] [domain: design] D22 (NEW), D24 (OLD)
    - **Fix, demo:** put From (`olive@example.com`) and To inside the sheet. Keep `id="asked"` on the text alone, because `docs/app.js:3` compares it. In the app these fields are inside and get signed.
    - **Fix, install:** move "The part it needs is not in a Portunus release yet", with its link, into step 2, and delete the bullet at 157.

### Significant: needs the owner's decision

17. `docs/index.html:91-100` — The site shows the same email twice, and on a phone the second picture is too small to read. [severity: significant] [domain: design] OLD, D23
    - The brief (§10) asks for this picture at full width.
    - **Recommended:** remove the section, and move its sentence about warnings to step 3 of "How it works".
18. `web/app.js:1040-1049` — The single keys a, r, j and k can't be switched off (WCAG 2.1.4, level A). Speech input can press them by accident. [severity: significant] [domain: accessibility] OLD, constraint A11y 23
    - A switch in Settings is a new feature. Removing the keys is simpler and also ends finding 38, but takes something away.
    - **Recommended:** remove a and r, or all four if nobody uses them. The passkey limits the harm until then.
19. `web/app.js:658` — In a Votum overrule the button says only "No", and its question scrolls away with the banner at 613. [severity: significant] [domain: accessibility] OLD, constraint A11y 22
    - **Recommended:** "Don't let it through", next to "Let it through". The owner chooses the words. Check that both fit at 320px.

### Significant: small screens and enlarged text

20. `web/style.css:30` — With text at 200% the tabs don't fit: "Settings" is cut by 4px at 390 and 14px at 320, and the page scrolls sideways. [severity: significant] [domain: accessibility] age not checked, A2
    - **Fix:** `flex-wrap: wrap` on `#top nav`.

### Cosmetic: code fixes

21. `web/app.js:431` — "There is more to read." repeats "Read on" and takes a line of the bar. [severity: cosmetic] [domain: design] NEW, D4
    - **Fix:** add the class `hide` to `p.seen`. This departs from brief §4. It is still announced, and the counting doesn't change.
22. `web/app.js:453` — "Until someone answers, it keeps waiting." explains the default on every request. [severity: cosmetic] [domain: design] OLD, D18
    - **Fix:** return `""` for `wait`. Keep both other sentences, because there silence has an effect.
23. `web/app.js:714`, `:716` — The owner sees the last hash twice in one paragraph. [severity: cosmetic] [domain: design] OLD, D3
    - **Fix:** leave out "Last hash …" when the command below is shown. Keep the whole hash in the command, and keep the sentence for everyone else: it is what a copy of the log is checked against.
24. `web/app.js:906`, `:915` — "1 approval; no answer: approve at once" stands above "! Needs no person". [severity: cosmetic] [domain: design] OLD, D8
    - **Fix:** change only the warning: "! Can be approved without a person".
    - **Safety:** don't replace the summary, as D8 proposes. The number of approvals still counts when a warning or an amount makes the request wait, and the rule can also act after a delay.
25. `docs/motion.css:11-19` — On the site, "Approve" fades through colours of about 1.2:1. [severity: cosmetic] [domain: motion] NEW, M4
    - **Fix:** change `.actions .primary` to `.primary` in lines 12 and 19.
26. `web/style.css:163` — With reduced motion, "Read on" shows no sign of a press. [severity: cosmetic] [domain: motion] NEW, M5
    - **Fix:** the same selector with `:active` gets `background: var(--hr-subtle)`.
27. `docs/motion.css:17`, `web/style.css:41` — A busy button still shrinks and turns red when pressed, although it ignores the press. [severity: cosmetic] [domain: motion] partly NEW, M6
    - **Fix:** add `:not([aria-busy="true"])` to both `:active` rules.
28. `docs/styles.css:65` — The demo's log grows by up to 39px at 390px and pushes the page down. [severity: cosmetic] [domain: motion] OLD, M8
    - **Fix:** `min-height: 13em`, as the brief says.
29. `docs/index.html:74` — `role="log"` on the `<ol>` takes away its list role. [severity: cosmetic] [domain: accessibility] OLD, A6
    - **Fix:** put the `<ol id="log">` inside a `<div role="log" aria-label="What happened">`.
30. `web/app.js:274` — "! Has a warning" is on most rows of the rail and adds a line to each. [severity: cosmetic] [domain: design] OLD, D13
    - **Fix:** "⚠" before the time, with the words in `.hide`. The warnings on the request itself don't change.
31. `web/app.js:358`, `:492`, `:611` — "Where to check" is a heading over "No source linked." [severity: cosmetic] [domain: design] OLD, D14
    - **Fix:** without links, a row under Why: "Source: none linked". Keep the row: a missing source matters to the person who decides.
32. `web/app.js:632`, `:688`, `:689` — "What Votum records", "What happened" and "Rules" are as loud as the reasons. [severity: cosmetic] [domain: design] OLD, D15
    - **Fix:** add `className: "record"`.
33. `web/app.js:781-782` — "Nothing matches." stands there twice. [severity: cosmetic] [domain: design] OLD, D16
    - **Fix:** keep the count line, which is announced, and leave the list empty.
34. `web/app.js:856` — Settings warns in amber about a proof check for channels that nobody has. [severity: cosmetic] [domain: design] OLD, D17
    - **Fix:** show it only when `channels.length > 0`.
35. `web/style.css:175`, `:254` — Queue, History and Settings start at different left edges on a wide screen. [severity: cosmetic] [domain: design] OLD, D19
    - **Fix:** from 960px, `max-width: 1064px; margin-inline: auto` for `.queue` and `.wide`.
36. `docs/index.html:105-114` — The Approvals column says "1" in all five rows. [severity: cosmetic] [domain: design] OLD, D25
    - **Fix:** remove the column and write "Each needs one approval to start with."
37. `docs/index.html:56` — "On the left … On the right" is wrong when the two parts are stacked. [severity: cosmetic] [domain: design] OLD, D26
    - **Fix:** "You are the person and the agent. This runs in your browser with a made-up message, and nothing is sent."
38. `web/app.js:656-661` — Votum's bar doesn't show the keys, though they work there. [severity: cosmetic] [domain: design] OLD, D21
    - **Fix:** wait for decision 18. If the keys stay, add the existing `.keys` line to this bar. Don't move it under the rail (see 41).
39. `docs/index.html:152`, `:168` — "What it can't stop" and "Security" open the same page, and three buttons compete. [severity: cosmetic] [domain: design] OLD, D27
    - **Fix:** make the button a text link under "What isn't there yet", with the same words.
40. `web/app.js:712` and `web/style.css:187` — See 9: the log's status is part of what stands before the first row on a phone. [severity: cosmetic] [domain: design] OLD, D1
    - **Fix:** only the shorter text from 23. Don't fold the status: whether the log is intact must be visible without a press.

### Cosmetic: no change

41. `web/app.js:271` — With one request, the rail repeats the title next to it. [severity: cosmetic] [domain: design] OLD, D20
    - Hiding it needs a second wide layout, for a small gain.
42. `web/style.css:43` — A busy button shows no word. [severity: cosmetic] [domain: accessibility] OLD, A7
    - `aria-busy` is set, the contrast is fixed, and the passkey prompt covers the page. A changing word could also change the height of the bar.
43. `docs/motion.css:8` — Mouse clicks during the 150ms page fade are lost. [severity: cosmetic] [domain: motion] OLD, M7
    - Short, harmless and keys work. The obvious CSS cure was tried and didn't help.

## Where a critique was overruled

| Point | Critique | Decision |
| --- | --- | --- |
| Text at 200% | A2: significant | **Blocking.** It is a WCAG AA failure on the text that gets signed, and it is new |
| Old pictures on the site | A8: cosmetic | **Significant.** The site would show an app that no longer exists |
| "Public" said three times | D7: remove the banner | **Rejected, it weakens safety.** Constraint 18 wants the word in the banner and in the card. The banner comes before the post, and `test/page.test.ts:193` checks that order |
| Lower event list | D2: delete it | Only with the box ticked from the start (10) |
| Unanswered record | D6: hashes only | The "Asked" list stays (11) |
| Kind in the header | D9: drop it | It stays, as a name (12) |
| Row in Settings | D8: significant, replace the summary | Cosmetic, change only the warning (24) |
| Status line, double hash | D3, D4: significant | Cosmetic (21, 23) |
| Rail and key hints | D20 and D21 | They contradict each other: without a rail, hints under the rail are gone. 41 stays as it is, 38 waits |
| "Follow" on the site | M: owner's decision | Code fix. "No opening movement" and "few movements" already decide it (7) |
| Page fade when a request replaces "Nothing is waiting" | M: recommended, D: not needed | **Not in this round.** Nothing is broken without it. M's idea of ending the quiet refresh there would also scroll and move focus |
| Fade on the demo's state pill | M: optional | **No.** It would be a new movement, and the log already says it |

## Changes Made

None.

## Remaining Issues

**The owner decides:** 17 (second picture), 18 (single keys), 19 (words for "No").

**The owner should know:** 7 removes one of the four agreed movements. 21 hides a line that the brief asked for. 8 ends the optional reason on a Votum approval.

**Suggested order:** 1 and 2, then 3 to 6, then the rest of the app, then the site, and the pictures (15) last.

**After the fixes:**
- Run "Read on: at every size" in `test/page.test.ts`. 6, 8, 21 and 22 change the bar or the message. No critique checked the height of the bar before and after "Approve" (constraint 8).
- Look at the request at 320 and 390px with text at 200%, and in high contrast.

**Older accessibility points still open, not counted above:** 25 (focus after "Back"), 30 (errors next to the field), 34 (Loading not announced), 53 (focus in the demo), 64 (page titles), 65 ("Remove" without a name), 72 (Copied not announced). All are small script changes outside this restyle.

**Nobody tested:** a real screen reader, a real phone, Safari, or the fallback font.

## Summary

The restyle does what the brief asked. The text to be signed stands out, "Read on" no longer looks like "Approve", and no critique found a movement that lets anyone approve something unseen. One new fault blocks it: with enlarged text a label covers the start of the subject, which four CSS values cure. The other significant points are mostly older: lost focus, messages that are not announced, a result message that moves the text, and facts that are said twice. Nearly all fixes remove something or change one line. Five proposed simplifications (D2, D6, D7, D8, D9) went too far, because they hid something a person needs before approving or when checking the rules. They are narrowed or rejected above.

## Verdict

needs_revision
