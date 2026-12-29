## Work Report: animations-critique, app and site (artifact_target: implementation)

**Verdict:** nothing blocking. The movements themselves are sound and safe for approving. The real motion problem is a result message that shifts the text without any animation.

**Ran** (headless Chromium, 390×844; load average about 80, so treat ms as approximate):
- App: page fade, four quick mouse clicks on Next, keys j and k, press and hold, Approve to message, message expiry, failed passkey twice, a request arriving on the empty queue.
- Site: demo log, menu link, opening with a hash.
- Reduced motion: press, message, site log, menu link and opening with a hash.

**Only read:** Votum requests, Stop banner, Settings, dialogs, the wide layout, origin/main. I did not look at the photographs. No Safari, real phone or fps profile.

## Findings

**Significant**
1. **OLD: text jumps while someone reads.** `web/app.js:102` removes the result message after 6 s. On the next request the text jumped from y=229 to y=155 (74px) in one frame at scroll 0. At scroll 300 the browser compensated and nothing moved. The brand file says "Nothing moves while a person reads". Fix: drop the timer and keep the message until the next navigation.
2. **OLD: the first "Read on" is lost while a message shows.** `press` clears the message (`:111`), the text moves, so `:438` only looks again. Measured: press 1 scrolled 0px and the text jumped 74px; press 2 scrolled 654px. Fix: "Read on" must not clear the message; only a real answer should.
3. **OLD: the site has an opening movement for deep links.** `docs/motion.css:22`: opening `index.html#install` rolled 4,618px in about 1.1 s. The owner ruled out opening animations. With reduced motion it jumps, correctly.

**Cosmetic**
4. **NEW: site "Approve" passes through unreadable colours.** `docs/motion.css:11,16` now also fades `color`; origin/main faded only the ground. When the demo turns it off or on, one sampled frame had text rgb(145,155,170) on rgb(133,170,212), about 1.2:1. The state pill has already changed. Fix: no colour transition on the site's `.primary`, as in `.actions`.
5. **NEW: "Read on" shows no press with reduced motion.** Held and at rest are identical (white, no transform), because `web/style.css:163` beats `button.primary:active` (`:39`). "Approve" is fine: rgb(5,83,166) to rgb(6,63,128). Fix: a `subtle` ground on `:active` for the not-ready state, at once.
6. **OLD, partly: a busy button still answers a press it ignores.** Held "Refuse" with `aria-busy` shrank to 0.98 and turned red (`docs/motion.css:17`, `web/style.css:41`). The scale is old, the red ground is new. Fix: exclude `[aria-busy="true"]` from both.
7. **OLD: mouse clicks during the page fade are lost.** Of four clicks on Next 90ms apart, two hit `HTML`. `::view-transition { pointer-events: none }` did not help when tried. Accept it: the fade is short, and keys work (3 of 3).
8. **OLD: the demo log still grows at 390px.** 128px became 142 and 167px, so everything below moves by up to 39px. `docs/styles.css:65` has `min-height: 8em`; the brief asks for 13em.

**Sound, measured**
- Page fade: 150ms on group, old and new; 169 to 198ms start to finish when spaced. Quick keys skip cleanly to the next page.
- In the approve run, "Approve" became ready only after the fade ended (4375 against 4350ms).
- "Read on" to "Approve" has no colour transition, and its class and word change in the same frame.
- Message: opacity 0 to 1 from -8px; its box has full height from the first frame, so its slide does not move the text.
- Failed passkey twice: the text stayed still (scrolled down), and the message arrived again each time.
- Reduced motion: no view transition, no transform; message and log only fade.
- The site plays no animation when opened without a hash.

**Effect on the accessibility findings:** none is made worse by an animation. Two cautions:
- The empty queue has no entrance animation today. Adding one to `.empty` would replay it every 5 s, on top of the lost focus.
- Findings 1 and 2 shift more at 200% text size, because the message is taller (reasoned, not measured).

## Where movement would help (one, plus one optional; I found no honest third)

| | What | Trigger | Duration, easing | Reduced motion | Why |
| --- | --- | --- | --- | --- | --- |
| **A. Recommended** | The existing page fade | A request replaces "Nothing is waiting" | 150ms, as now | Changes at once | Measured: no transition, a whole request replaces the calm screen between two frames. In `load` (`web/app.js:1009`), don't treat this one change as `quiet`. `fading` then already blocks counting. Never fade the other 5 s refreshes. |
| **B. Optional** | Site demo state pill: opacity 0 to 1, word and colour already final | The state changes, for example after "Priya wrote back" | 150ms linear | Same fade | The button and the pill are in different columns, so the cancelled approval is easy to miss. Not on page open. |

A must not put focus on an answer button. "Read on" should keep jumping at once: smooth scrolling would delay counting.

## Movement that should go
- **Follow** (`docs/motion.css:21-22`). 4,618px in 1.1 s is a blur, so it does not show where you went, and it causes finding 3. Removing it also ends the hidden rule that the app may never use the class `hero`.
- **The colour fade on the site's `.primary`** (finding 4).

With A the app gains no new kind of movement. Without Follow there are three: arrive, turn the page, press.

## Changes Made
None in the repo, no commits. My browsers are closed and my scratch folder is removed.

## Remaining Issues
- Owner's decision: remove Follow, or keep it for clicks only, which needs script.
- `/pantheon/scratch/tmp/` holds many `human-review-chrome-*` profiles. I could not tell whose they are, so I left them.

## Summary
Keep arrive, page fade and press. Fix 1 and 2 first, since they disturb the person who is reading to approve. Then remove Follow, correct 4 to 6 and 8, and add A.
