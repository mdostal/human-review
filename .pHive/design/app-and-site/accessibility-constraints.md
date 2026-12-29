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
