## Work Report: accessibility critique of the app and site restyle (implementation)

**Verdict: needs changes. 0 blocking, 5 significant (2 NEW, 3 OLD), 3 cosmetic.**
- NEW/OLD is measured against `origin/main` (4f1078f). Local `main` is stale (125683a) and would mark unrelated work as NEW.
- "Ran" means I reproduced it in headless Chromium with the test service. "Code" means I read it but did not run it.
- I did not use a real screen reader or a real phone.

## Findings

**1. Significant, NEW. In high contrast, every tab and every queue row looks current.** (Ran; constraint 47 not met)
- `web/style.css:31` and `:259` use `solid transparent` borders. Forced colours paint transparent borders too.
- All 3 tabs and all 7 rail rows computed to the same `rgb(255,255,0)`, and the picture shows three underlined tabs. `aria-current` is still correct, so only sighted users are affected.
- Brief §3 says "a real border also shows in high contrast". It does, but on every item.
- Fix: in the `forced-colors` block (`:270`), set the border to `Canvas` for tabs and rail links without `aria-current`.

**2. Significant, NEW. With text at 200%, a label covers the signed text.** (Ran; WCAG 1.4.4, constraints 15 and 66)
- `web/style.css:141` fixes the label column at `64px`, while the text is in rem. With the root font at 32px, at 390 and 320px wide, "Subject" runs 17px into its value and hides the start of "Re:".
- On `origin/main` the column was `minmax(72px, 128px)`, which has room for the word.
- Page zoom is not affected. This hits people who set a larger default font size.
- Fix: size the columns in rem (4rem, 6rem, 8rem; also `:140`, `:247`, `:248`), or stack them when narrow.
- Same setting, smaller problem: the tab row is too wide, so "Settings" is cut by 4px at 390 and 14px at 320, and the page scrolls sideways by 12 and 20px. Let `#top nav` wrap (`:30`). I did not check whether that part is OLD.

**3. Significant, OLD. "Nothing is waiting" drops keyboard focus every 5 seconds.** (Ran; WCAG 2.4.3; not in the constraints)
- I focused the "History" tab and waited 6.5s; focus was on `<body>`.
- `web/app.js:1055` calls `show({ quiet: true })`, and `update` (`:1005`) rebuilds the header and `main` even when nothing changed.
- By the same code, a request in an unknown format at `/` should do this too, because it has no `.actions`.
- Fix: skip the update when the data is the same, or put focus back on the matching link.

**4. Significant, OLD. Important stop messages are not announced.** (Code; WCAG 4.1.3)
- `web/app.js:178`: when Votum keeps running, the live region is emptied. "Votum is NOT stopped" appears only in a banner without a live role.
- `web/app.js:1076`: a stop made elsewhere is prepended silently while someone reads a request.
- Fix: send the same first sentence through `notice()`.

**5. Significant, OLD. After "Add app" or "Add channel", focus is lost and the one-time token is not announced.** (Code; WCAG 2.4.3 and 4.1.3)
- `web/app.js:871` and `:889` replace the form that holds the focused button. The text says "It is shown only now".
- Fix: give the new banner `tabindex="-1"` and focus it.

**6. Cosmetic, OLD. The site's log has broken list semantics.** (Code; WCAG 1.3.1)
- `docs/index.html:74`: `role="log"` on the `<ol>` replaces its list role, so its `<li>` items have no list.
- Fix: put the `<ol>` inside a `<div role="log">`.

**7. Cosmetic, OLD. A busy button shows no word.** (Code; constraint 35, half met)
- The contrast part is fixed (`web/style.css:43`). The state is still only a colour change, a cursor and `aria-busy`.

**8. Cosmetic, OLD. The site's pictures still show the previous app.** (`site.wide.light.png`; constraint 71)
- They have green Approve buttons and rounded cards. The `alt` texts fit these pictures; check them again when the new ones arrive.
- On a phone the second picture is a crop, but its `alt` still says "on a laptop" (`docs/index.html:98`).

## Earlier constraints
- **Met, seen in code or pictures:** 1, 3, 5, 6, 10–14, 16–21, 27, 28, 36, 37, 40–43, 45, 46, 50–52, 54, 55, 58–60, 62, 63, 67, 68, 70, 73, 74.
- **Met in my run:** 76 on the message request at 390px. With WCAG text spacing nothing was cut and the bar kept its 202px. 75 holds there at 320px with normal text.
- **Not met:** 47 (finding 1), 66 (finding 2). **Partly met:** 15, 35.
- **Waiting for new pictures:** 71.
- **Still open, outside the four script changes the brief allows:** 23, 25, 29, 30, 31, 34, 53, 64, 65, 72.
- **Also open:** 22. In the Votum overrule the button says only "No", and the question is in a banner that scrolls away.
- **Not tested:** 8 (bar height before and after "Approve"; brief §13 has the test for it) and 78 with the fallback font.
- Any number not listed here was not checked separately.

## Changes Made
None. The repo is untouched and my probe files are removed.

## Remaining Issues
- 22 and 23 need a design decision: the wording in the bar, and a switch for the single-key shortcuts (WCAG 2.1.4, level A).
- Findings 3, 4 and 5 need script changes beyond brief §12. I would add 3 to this round, because it affects the app's resting screen.

## Summary
The restyle improves accessibility in several places. "Read on" and "Approve" now differ in fill as well as word, and a live status line says when every line has been seen. Tab order matches the screen, and state no longer depends on colour alone. The supplied contrast and touch-size logs are clean, and I saw nothing in the pictures that contradicts them. It introduces two regressions, both small CSS fixes: high contrast mode and enlarged text. The other significant problems are older focus and announcement gaps in `web/app.js`.
