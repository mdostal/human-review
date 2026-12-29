# Motion constraints: app and site

Advice for the design; no code was changed. Most important first within each part. "A11y 12" means point 12 in accessibility-constraints.md.
Checked by reading the code and by timing motion.css in Chromium on a small test page. Not tried on a real phone or in Safari.
"Script" marks a point that CSS can't solve; it needs a decision, because web/app.js should keep its behaviour.

**In short:** keep the four movements in docs/motion.css, correct three details, and add none. The new look comes from type, colour and space.

## 1. Must NOT move: reading and approving

`approveButton` counts lines only when the text boxes, the bottom of `#notice` and the top of `.actions` are the same in two frames in a row, and never while `fading`.

1. The text to approve, warnings, conversation and post: no animation or transition of any kind. Movement of the box delays "Approve". A fade is worse: the box is still, so unseen lines count as read (A11y 3).
2. "Read on" to "Approve": change at once, in 0ms. `button` has a 150ms colour transition, so a different look for the two (A11y 12) would fade by itself. "Approve" works from the first frame, so it must look like it from the first frame. Blue text on white turning into white on blue also passes through a moment of almost no contrast. Set `transition: none` on the main button in `.actions`, or put the colour transition only on `:hover`.
3. `.actions`: no slide-in, no height or padding transition, no shadow that grows on scroll. It opens for Refuse and changes to `after-text` at once. Its top edge decides which lines count.
4. `#notice`: only the `.notice` inside it may move, by transform or opacity. `#notice` must always be as high as its message. Never make the message `position: absolute` or `fixed`: it would cover lines that count as read.
5. "Read on" jumps at once, as now. No smooth scrolling in the app (A11y 74): nothing counts while the page rolls, and a second press then does nothing.
6. Never use the class `hero` in the app. Both share motion.css, and `html:has(.hero)` switches smooth scrolling on.
7. No `view-transition-name` on any part. A single page fade is what `fading` covers, and named parts would fly across the text.

## 2. The four movements: keep, with these corrections

8. **Turn the page** (request to request, tab to tab). Reason: two requests can look alike, so a fade says "this is another one".
   - Value: 150ms fade of the whole page. No slide, not even for Previous and Next.
   - Correct this: it now lasts 250ms, not 150. motion.css sets old and new, but the browser's own `::view-transition-group(root)` stays at 250ms. Measured from ready to finished: about 270 to 300ms now, 170 to 220 with the fix. Until then no line counts and presses don't reach the page. Add `::view-transition-group(root)` to the same rule.
   - Reduced motion: no fade; app.js skips it. Keep that check.
9. **Arrive** (messages in `#notice`, new lines in the site demo's log). Reason: the result appears away from the finger, so the eye needs a hint.
   - Value: opacity 0 to 1 and 8px down, 220ms, `cubic-bezier(0.22, 1, 0.36, 1)`, once. Same for good and bad; an error gets no shake.
   - Correct this: the site's first log line is in the HTML, so it animates when the page opens. The owner wants no opening animation. Use `#log li + li`. "Waiting again." after a reset then appears at once, which is fine.
   - Leaving: at once, no exit animation. It would hold space above the text for longer.
   - Reduced motion: 150ms fade, no move.
10. **Press** (all buttons, and links that look like buttons). Reason: it answers the finger before the server or passkey does.
    - Value: hover colour 150ms; pressed `scale(0.98)`, 150ms. Not on "Read on"/"Approve" colours, see 2.
    - Correct this: also give a pressed colour (`:active`, the hover ground), at once. With reduced motion there is no scale, and a touch screen has no real hover, so a press may show nothing.
    - Reduced motion: colour only.
11. **Follow** (menu links on the site). Reason: you see where on the page you went.
    - Value: the browser's own smooth scroll, site only. Keep `scroll-padding-top: 72px`.
    - Reduced motion: jumps at once.

## 3. Loading and waiting

12. Loading: the still word "Loading…" after 300ms, as now. No spinner, shimmer or grey bars. Bars could be taken for lines of a request, and a loop breaks the brand rule. The real page then comes with the 150ms fade.
13. "Loading…" itself appears at once, without a fade. Before 300ms the old page stays; don't dim it.
14. Style "Loading…" at body size (1rem), in `muted`, in the place where the page's heading comes. It is small and lost in the corner now.
15. Busy buttons (`aria-busy`): a still state, on in 0ms. Full-strength text, `subtle` ground, `border_strong` edge, `cursor: progress`. Drop opacity 0.6 (A11y 35). No pulse and no turning ring: the passkey prompt can stay open for a long time, and it already covers the page.
16. A busy word such as "Waiting for your passkey" is better than any motion. Script. Keep the button's height and width, so the bar doesn't grow.
17. Waiting requests: the clock symbol stands still. "Without an answer it is refused by itself in…" gets no bar, ring or changing colour.

## 4. Must NOT move: everything else

18. Empty queue, stop banner, log-damaged banner, pills: no arrival animation. With nothing waiting, `refresh` rebuilds all of `main` every 5 seconds, so an animation on `.empty` or `.banner` would play again every 5 seconds. Its quiet update has no fade today; keep that.
19. The empty queue is a calm screen: a still logo and a sentence. No loop, no celebration. The same goes for "Approved".
20. Times such as "6 seconds ago" change every 10 seconds: no fade or rolling digits. Use `tabular-nums` and leave room, so nothing beside them shifts.
21. `details` in Settings: open and close at once. The open/closed sign changes without turning. Animated height pushes the form around.
22. History: filters replace the rows at once while a person types. No staggered rows, no moving into place.
23. Menu: the current-tab mark doesn't slide. `frame()` builds the menu anew each time, so a transition there wouldn't run anyway.
24. Light to dark: at once.
25. Site: no reveal on scroll, parallax, counters, video that plays by itself, or logo that draws itself. The first screen is complete in its first frame. The phone picture stands still.
26. Site demo: the state pill changes at once, word and colour together. Give `#log` a `min-height` for four lines that wrap at 390px (now 7em), so buttons below don't move after each press.

## 5. Movement that is there without an animation

27. Request: "Saved as a new version. Check it, then approve." takes space above the text and goes after 6 seconds, so the text can jump while someone reads. Better to keep it until the next action, which also settles A11y 29. Script.
28. Request: every press clears the message first. If one is showing, the page shifts, and "Read on" then only looks again and doesn't scroll. The reader has to press twice. Read in the code, not tried. Script.
29. All: fonts use `font-display: swap`, so late fonts move the lines. If the text's height changes, counting starts again from zero. Preload the Latin text font in both `index.html` files, and choose a fallback close in width.
30. All: pictures and logos keep `width` and `height`, so nothing shifts when they load.

## 6. Rules for whoever builds it

31. All motion stays in docs/motion.css, with `--hr-dur-fast` (150ms), `--hr-dur-base` (220ms) and `--hr-ease-out`. Only opacity, transform and button colours. No new library, no `will-change`, no `transition: all`.
32. style.css and docs/styles.css load after motion.css, so a `transition` or `animation` there wins over the reduced-motion rules. Put none there.
33. Movement goes inside `prefers-reduced-motion: no-preference`; outside it only fades and colours. The brand file says "nothing moves": a fade is allowed, a change of place or size is not.
34. Check with reduced motion on and off: open each screen, wait 12 seconds on the empty queue, press Next, Read on, Refuse and Back. Then run the test "Read on: at every size" in test/page.test.ts.
