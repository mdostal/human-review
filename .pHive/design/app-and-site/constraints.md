# Accessibility constraints: app and site

Target: WCAG 2.1 AA. Advice for the design; no code was changed. Most important first within each part, and the parts are in order too.
Checked by reading web/ and docs/, the first set of pictures and its logs. No screen reader and no real phone was used.
"Script" marks a point that CSS alone can't solve. The brief keeps the behaviour of web/app.js, so each of those needs a decision.

## 1. Must not break: Approve only after every line was on the screen

How it works: `approveButton` compares the boxes of the parts to read with the window, the bottom of `#notice` and the top of `.actions`. It knows nothing else.

1. Request, Votum: put nothing else over the text. A sticky header, tab bar, Previous/Next bar or floating button would hide lines that still count as read. The header is not sticky now; keep it so.
2. Request, Votum: never cut, fold or scroll text inside its own box (no line clamp, "show more", `max-height`, inner or sideways scrolling). The outer box would count as seen while lines are hidden.
3. Request, Votum: no fade-in, reveal on scroll or `content-visibility` on the text. Lines at opacity 0 would count as read. Only the page's own view transition is taken into account.
4. Request, Votum: long words, addresses and hashes wrap at 320 px (`overflow-wrap: anywhere`). The check looks only up and down, so text cut off at the side would go unnoticed.
5. Request, Votum: keep repeated spaces and line breaks (`pre-wrap`, `break-spaces`) and the written-out hidden characters (`mark`). They are part of what is approved.
6. Request, Votum: `.actions` and `#notice` need a solid ground, no blur or gradient that shows half-hidden lines.
7. Request, Votum: `.actions` holds only the accept boxes, reason, buttons and one short line. Above half the window height it stops sticking (`after-text`); keep that rule and its look.
8. Request, Votum: the button's box keeps its height for "Read on", "Approve", "Let it through" and "Zoom out to approve" at 390 and 320 px. A wrapping label changes the bar and with it what counts as visible.
9. All forms on a phone: text in fields, menus and text areas is at least 16px. iPhone Safari zooms in on smaller text, and then the button says "Zoom out to approve".
10. Request: keep the class names the script looks for: `.actions`, `.primary`, `.danger`, `.after-text`, `.step` with `rel`, and the label "Stopped" on the stop banner.
11. Request: the message must stay the first `.card` inside the article. Edit replaces the first `.card` it finds, so a warning or conversation styled as `.card` above it would be replaced instead.

## 2. Reading and answering

12. Request, Votum: "Read on" and "Approve" look the same today, a filled Blue Pencil button in the same place. Make them differ in more than the word, for example outline against filled. Script: the button carries no class or attribute for its state.
13. Request, Votum: nothing tells a screen reader that "Read on" became "Approve" (4.1.3). Plan one short status line in the bar, such as "You have seen every line". Script.
14. Request, Votum: don't draw "Read on" as disabled and don't disable it. It works: it scrolls to the first unread line.
15. Request, Votum: pinch zoom blocks approval by design. So the text must be readable without it: request text 18px or more, sizes in rem, and no loss at 200% browser zoom (1.4.4). Never forbid zooming.
16. Request, Votum: the order on the screen is the order in the page: warnings, then the unanswered conversation or the post, then the text, then the answers (1.3.2). No CSS `order` here.
17. Request, Votum: keep warnings above the text as symbol, words and edge. Several warnings stay separate lines of a list, never a count or an icon alone.
18. Votum comment: "Public" stays a word in the banner and in the card. Amber alone says "waiting" everywhere else.
19. Votum comment: the field "Where" says "under the post below", but the post comes above the comment. Correct the words, not the order. Script, one word.
20. Request: each accept box keeps its whole sentence as its label and stays directly above the buttons. Pressing anywhere on the sentence ticks it.
21. Votum: the reason label says when it is needed; keep that in words. An asterisk or placeholder is not enough (3.3.2).
22. Request, Votum: Refuse stays an outlined button with its word, at least 8px from Approve. In the Votum overrule it reads only "No", so the question must be visible in the bar or as its label.
23. Request: single keys a, r, j and k act anywhere outside a field and can't be switched off (2.1.4, level A). Speech input can press them by accident. The passkey limits the harm for a, but not the failure. Script: offer a switch in Settings.
24. Request: show the key hint only where the keys work, and don't make it the only place that explains an action.
25. Request: after "Back" from Refuse or Edit the focused button is removed and focus is lost (2.4.3). It should return to Refuse or Edit. Script.
26. Request, edit: Save and Back sit below a 12-row text area. Keep them reachable by scrolling with the phone keyboard open; don't pin them over the text.
27. Queue, Previous/Next: keep "5 of 7" between them as text. Both are links, so keep link behaviour.

## 3. Messages, errors, loading and empty states

28. All: `#notice` is the one live region that exists before its text. Keep the element and place messages in it. Don't replace it with pop-ups.
29. Request: "Approved. X can use it once, until..." vanishes after 6 seconds. That is short for a slow reader or a magnifier. Keep it until the next action, or show it in the page as well. Script.
30. Sign-in, add a passkey: errors appear only at the top and stay away from the field. Keep the notice sticky, and leave room beside the field for the same words (3.3.1). Script.
31. Add a passkey: the wrong-code message ends in `wrong_code`. Say what to do: get a new code on the computer. The text comes from the service, not from the style.
32. All: every error keeps its three facts: what happened, whether anything was approved or sent, what to do next. No icon-only or colour-only error.
33. Loading: show the word "Loading…", not only grey bars or a spinner. A skeleton is hidden from screen readers and must not look like request text.
34. Loading: the word arrives together with its `role="status"`, so some screen readers stay silent. An always-present status area is safer. Script.
35. Buttons while busy: the only sign is opacity 0.6. Text then falls to 3.07:1 (main, light) and 3.14:1 (Refuse, dark). Keep the text at full strength and show busy another way, preferably with a word.
36. Load error, empty queue: keep a real `h1` and, on the error, a real "Try again" button.
37. Load error, sign-in, empty queue on a phone: the content stretches to fill the height, so gaps are huge and "Try again" is about 150px tall. Pack the content at its natural height (`align-content: start` or `center`).
38. Stopped, log damaged: these banners stay in the page above the content, not as closable messages. "Votum is NOT stopped" must stay the first words.
39. History, no match: "Nothing matches" is announced through the count line. Keep that line in view and next to the results.

## 4. Colour and contrast

40. All: brand text pairs pass. The tightest is waiting on its own ground in light, 5.32:1. Don't put opacity on any of them.
41. All: `hairline` is decoration only, far below 3:1. Buttons, fields, cards and checkboxes use `border` or stronger (1.4.11).
42. Sign-in, Settings in dark: the placeholder is the browser's #757575 on #142031, 3.56:1. Set it to `muted` (8.85:1).
43. Request, Settings in dark: tick boxes are the browser's grey (#3B3B3B with #858585), about 3:1 against each other. Give them the brand's `border_strong` edge and card ground, and keep the native control.
44. History, record, site: a state is always symbol and word (1.4.1). Waiting and refused are only 11.0 apart for deuteranopia in light. The site's "Waiting for you" pill has no symbol.
45. All: symbols are hidden from screen readers or are plain decoration; the word carries the meaning. The brand's clock for waiting replaces today's dot.
46. All: links inside text stay underlined, also in banners. Blue against ink is not enough on its own.
47. Queue, menu: current item and current tab use `box-shadow` and a tint, which vanish in Windows high contrast. Use a real border as well.
48. All: focus ring 3px in `focus` with a 2px gap, on every ground. Check it on the filled button, in the sticky bar and inside boxes with `overflow: hidden`, which cut it off.
49. Settings: the first measurement reports control edges at 1.75:1 (light) and 2.18:1 (dark, open form) without naming the element. Find them before signing off.

## 5. Keyboard and focus

50. Menu on a phone: the page order is logo, tabs, Stop all, but the screen shows logo, Stop all, tabs. Tab then jumps down and back up (2.4.3). Match the two orders.
51. Request, Votum: a focused link must not sit behind the sticky bar. `scroll-padding-bottom` is 240px, but the bar may grow to half the window. Match it to the tallest sticky bar.
52. All: after a page change focus goes to `main`, which rightly shows no ring. Keep `tabindex="-1"` and the skip link, visible on focus.
53. Site: Approve and Refuse in the demo are disabled as soon as one is pressed, so focus is lost. Prefer to keep focus somewhere useful, such as the state line. Script.
54. Site: the rules table scrolls sideways and can be focused. Keep its role, name and focus ring.
55. Settings: keep native `details` and `summary`, with a visible open/closed sign, a focus ring and the whole row pressable.
56. All: nothing may appear on hover only. The time and hidden-character hints are `title` texts that touch and keyboard users never see, so never move needed facts there.

## 6. Touch targets

57. All: 44 by 44 px or more, a product rule here (WCAG 2.1 AA sets no size). Primary answers on a phone: 48 px high.
58. Request: source links are 33 px high ("The conversation", "Pull request"). Make them 44, with the address outside the link or on its own line.
59. Settings: tick-box rows are 44 px over the whole label. Keep the label as the target, not only the 22 px box.
60. Site: footer links are 43 px high. Raise them to 44.
61. All on a phone: Stop all stays apart from the tabs and from Approve. It acts at once, and only the owner's passkey undoes it.
62. Request: respect the safe area at the bottom, so Approve and Refuse don't sit on the home bar.

## 7. Structure and names

63. All: one `h1` per screen, then `h2`, then `h3`. Choose the size by class, not by heading level. Loading has no heading; that is fine for a moment.
64. History, Settings, sign-in: the browser title is set only by the queue, so other screens keep an old or general title (2.4.2). Use "History, Human Review" and so on. Script.
65. Settings: every "Remove" and "Unblock" button has the same name. Name the person, app or channel in it, visibly or hidden. Script.
66. Request, record: label and value pairs stay `dl`. At 320 px or 200% text they may stack, label first.
67. Record: "Asked", "Answered" and "Used" are shown in capitals by CSS, against the brand rule. Use normal case.
68. History: a row is one link with title, state and details. Don't nest buttons or links in it, and keep the state word inside.
69. History: all filters keep visible labels. If they fold away on a phone, say in words how many are active.
70. Sign-in, add a passkey: keep `autocomplete`, visible labels above the fields and the example outside the label. Allow pasting the code.
71. Site: pictures of the app need new `alt` text if the restyle changes what they show. Decorative logos keep an empty `alt`.
72. Site: "Copied" on the Copy button and the demo's state pill are not live regions. The demo's log is one, so what matters must be said there.

## 8. Motion, small screens and text settings

73. All: with reduced motion nothing moves. Keep every movement in motion.css, 220ms or shorter, with no loops.
74. Request: "Read on" jumps at once. Don't give the app smooth scrolling: lines count only when the page is still, so it slows the reader down.
75. All: no sideways scrolling at 320 px or 400% zoom (1.4.10). The site's table is the only exception.
76. All: wider letter, word and line spacing must not cut text (1.4.12). Set minimum heights, never fixed heights. Pills don't wrap now, so long states need room.
77. All: at least 14px for everything that must be read. Web addresses at 12px and thread ids at 12.6px break the brand's own rule; an address is something to check before approving.
78. Light and dark: the same states, edges and rings in both. Test each screen in both, at 390 and 320 px, with the fallback font too.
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
