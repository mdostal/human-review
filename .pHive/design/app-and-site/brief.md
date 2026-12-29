# Design brief: app and site

One rendition. Pictures: `v1.png` (true size). Layouts of every screen: `wireframe.txt`. The mock's CSS is a working sketch: `/pantheon/scratch/human-review/brand/mock/app.css`.
Frame0 is not installed, so there is no `.f0` file. "A11y n" and "Motion n" are points in the two constraints files; they win over this brief.

## 1. The idea: two hands hold the text

The logo is an ink hand above and a blue hand below. **The text that will be signed lies between the same two edges**: a 4px ink edge on top, a 4px blue edge below. We call it the sheet.

- The sheet is the only large `card` surface on a request page, and the only thing with square corners. Everything round is a control.
- Nothing else in the app or on the site may use the ink-and-blue pair of edges. Not a dialog, not a form, not a picture.
- The blue edge has a job: it shows where the signed text ends.
- Everything else lies on `canvas`, without a box. Space, type and hairlines keep it apart.

| | What | Treatment |
| --- | --- | --- |
| **Signed** | Message, public comment, action, own fields, Votum's record without a text: `.request > .card` | The sheet. `card` ground, 18px `ink` text |
| **Read before Approve** | Warnings, conversation, post, "What Votum says", findings, failed checks | Warnings: `waiting-bg` with a 4px edge. The others: 16px `ink` on `canvas`, with a thin line at the left |
| **Context** | Why, asked by, contact, where to check | 16px `ink` on `canvas`, labels 14px `muted`, headings 16px bold. No line, no box |
| **Record** | What happened, What Votum records, Rules | After a hairline. All 14px, hashes 14px mono |
| **Answers** | `.actions` | `canvas` ground, 1px `border` on top. The only filled button is "Approve" |

## 2. Edges, type and space, everywhere

| Use | Token |
| --- | --- |
| Buttons, fields, `.one`, `.tag`, sides of the sheet, top of `.actions`, open `.kind` | 1px `--hr-border` |
| Tick boxes, busy buttons, hover on controls | `--hr-border-strong` |
| Header line, rows of a list, dividers inside the sheet, table lines, `.record` | 1px `--hr-hairline` |

- Sizes: page `h1` `--hr-text-2xl`; `h1` of a request `--hr-text-xl` on a phone and `2xl` from 640px; `h2` in Settings, History, empty `--hr-text-lg`; `h2` in a request `--hr-text-base`; signed text `--hr-text-lg`; other text `--hr-text-base`; labels, times, addresses, hashes, pills `--hr-text-sm`. `--hr-text-xs` only for `kbd`.
- `.address`: `--hr-text-sm`, not `xs`. `.meta code`: `font-size: 1em`, so thread ids are 14px too.
- Page padding: `--hr-space-4` on a phone, `--hr-space-8 --hr-space-6` from 640px. Between parts of a request `--hr-space-6`, inside a part `--hr-space-2`.
- `--hr-radius-sm` for controls, `--hr-radius-full` for pills and tags, `--hr-radius-md` for the open `.kind` and `.token`, 0 for the sheet, warnings and banners.
- No shadows. Placeholder: `color: var(--hr-muted); opacity: 1`.
- The breakpoints stay: 640 and 960px. New: below 360px for the header only.

## 3. Frame

`header#top`
- Ground `canvas`, bottom line `hairline`. It no longer competes with the sheet. Padding `4px 16px 0`; from 640px `8px 24px 0`. Not sticky.
- Phone: row 1 is `.brand` at full width, row 2 is the tabs, then Stop all at the far right. This is the page order, so Tab no longer jumps (A11y 50). Remove `order: 3` and `width: 100%` from `nav`. Set `align-items: flex-end`.
- From 640px one row: brand, tabs, Stop all.
- `.brand`: logo 32px wide (now 28), name `--hr-text-lg` bold. With `.brand:only-child` (signed out): logo 44px, name `--hr-text-xl`, 64px high. The image gets its size from CSS; the `width` in app.js may stay.
- `nav a`: at least 48px high, padding `3px 8px 0`, `border-bottom: 3px solid transparent`, `muted`, 600; nav `margin-left: -8px`. Current: `ink`, bottom border `primary`, no tint. A real border also shows in high contrast.
- `.stop`: 44px, no fill, `refused` text and edge, `margin: 0 0 6px auto`.
- Below 360px: tabs and Stop all in `--hr-text-sm`, padding 6 and 8px. Tried at 320px: one row, nothing cut.

`#notice .notice`
- **Green only means approved.** "Approved…" keeps `.good`, with "✓". Errors keep `.bad`, with "✕". Everything else ("Stopped…", "Stopping…", "Refused…", "Saved…", "Votum has your answer.") is neutral: `subtle` ground, `ink` text, 4px `border-strong` edge at the left.
- Script: `notice(message, kind = "")`, the timer runs for `kind !== "bad"`, and only the approved message passes `"good"`. Times stay as they are.
- The two symbols are CSS `::before`, with an empty alternative text: `content: "✓" / ""`, after a plain fallback.

`.banner`
- 4px left edge in the state colour, ground of that state, text `ink`, `strong` in the state colour. Radius 0. Padding `12px 16px`. `.request > .banner { margin: 0 }`, because the grid already leaves room.
- `.bad` (stopped, log damaged, can't be answered), `.wait`, `.public`. `.banner.good` for a new token stays green; that is a result, and it holds the token.
- Links and buttons inside stay as they are. The order in the page doesn't change.

Buttons
- 48px high for answers and forms, 44px elsewhere. `line-height: 1.2`, padding `0 16px`, in `.actions` on a phone `0 8px`.
- Plain: `card` ground, `border` edge. Hover and `:active`: `subtle`. `.danger`: `refused` text and edge, always outlined.
- Busy: `opacity: 1`, `subtle` ground, `border-strong` edge, `ink` text, `cursor: progress`.

Fields
- 48px high, 16px text, 1px `border`, radius sm. `select` and dates padding `0 12px`, so that all have one height.
- Tick box: still the native input, with `appearance: none`, 22px, 2px `border-strong`, `card` ground, radius 4px. Checked: `primary` ground, tick drawn in `on-primary` with `::after`. In `@media (forced-colors: active)` set `appearance: auto` and no `::after`.
- `.check, .accept`: 44px, gap 12px, line height 1.35. The whole label is the target.

State words `.pill`
- As now: 14px, 600, own ground. `display: inline-flex; gap: 6px`.
- Clock for waiting. app.js: for `wait` the symbol span becomes `h("span", { className: "clock", ariaHidden: "true" })` without "●".
- `.clock`: 13px circle, 2px edge in `currentColor`; `::after` draws the hands as an L of two 1.5px lines. No picture file: the page's security rules allow no `data:` images.
- `.rail .pill`: no ground and no padding, so the list of requests stays quiet.

Lists (`.history`, `.events`, `.plain`): `hairline` between rows, no boxes, text starts at the page edge. Padding `12px 0`.

## 4. Queue and request

Phone, from top to bottom: header, `.step`, `header`, warnings, unanswered conversation, sheet, Why, Where to check, What happened, `.actions` at the bottom of the screen. This is today's order.

- `.step`: Previous and Next become text links (`primary`, 600, 44px high, at least 72px wide), no box. "1 of 7" between them in `muted`. They step back behind the answers.
- `.request header`: line of `meta`, then `h1`. In the record of an old request the pill comes below.
- `.warnings`: rows with 4px between them. Ground `waiting-bg`, 4px left edge `waiting`, no other edge, `ink` text 600, padding `10px 12px 10px 44px`. "⚠" stands at the left in `waiting`, placed absolutely. Don't make the `li` a grid: hidden characters inside it would fall apart into cells.
- `.thread li`: no ground and no box. 2px line at the left, padding-left 14px, 16px between messages. Theirs: line `hairline`. `.mine`: 24px further in, line `border`. The name is `ink`, bold; it carries the meaning, not the line.
- `.request > .card` (the sheet): `background: card; border: 1px solid border; border-top: 4px solid ink; border-bottom: 4px solid primary; border-radius: 0; padding: 16px`. On a phone `margin-inline: -8px`; from 640px `padding: 24px` and no margin.
  - `.field` labels: 64px wide in `.card[aria-label]` (message, comment) on a phone and 96px from 640px. Everywhere else 96px and 128px.
  - `.one` keeps its edge. One frame per address shows how many there are.
  - `.body`: 18px, line height 1.55, `hairline` above, at most 70 characters wide. `pre-wrap` and `break-spaces` stay.
- `.request > .card.edit` (a draft, nothing to sign yet): no hands. 1px `border-strong`, `--hr-radius-md`, `card` ground. After "Save and review" the text lies between the hands again.
- `.links a`: 44px high. The address on its own line, 14px mono.
- `.checks strong`: `approved` or `refused` with its word, as now.
- `.record`: hairline above, 24px padding, all 14px. `h3` 14px bold `muted`, **normal case, no letter spacing**.

`.actions`
- Solid `canvas`, 1px `border` above, padding `8px 16px 12px` plus the safe area, 8px between parts. From 640px as wide as the text. `.after-text` stays as it is.
- Order: accept boxes, (reason), buttons, **status line**, `.meta`.
- Main button without `.ready` ("Read on", "Zoom out to approve"): `card` ground, 2px `primary` edge, `primary` text. With `.ready` ("Approve", "Let it through"): `primary` ground, `on-primary` text. Both 48px high and `transition: none`. The longest label wraps to two lines at 320px and still fits.
- Script: in `approveButton`, where `button.readyAt` is set, also add the class `ready` and set the status text.
- Status line, `p.seen` with `role="status"`: "There is more to read." and then "You have seen every line." 14px, 600, `ink`, one line at every width, so the bar never changes its height. Only there when the main button is.
- `.keys`: a line of its own from 960px, `kbd` in `--hr-text-xs`.
- `html { scroll-padding-bottom: 50vh }`, which is the tallest that the sticky bar can be.
- Refuse and Edit forms: as now, in the new field style. "Refuse" on the left, "Back" on the right.
- Bar at 390px: about 200px with one accept box, now 178. Today's header is 8px higher.

From 960px
- Columns: `.rail` 280px, gap `--hr-space-16`, request at most 720px.
- `.rail a`: rows with `hairline`, padding `12px 12px 12px 14px`, `border-left: 4px solid transparent`. Current: `subtle` ground, left edge `primary`. No white card, because white means signed.

## 5. Votum request

The same page. Differences:
- `.banner.public`: `waiting-bg`, 4px `waiting` edge, "Public comment." first. In the sheet `.comment .public` stays above From, with the same look, then the text.
- `.says`: no box. 4px `border-strong` line at the left, padding-left 14px, `h2` 16px, text 16px `ink`. Amber stays for warnings.
- `.post`: like a conversation, one 2px `hairline` line at the left, no ground. Its `.body` is 16px, because it isn't what is signed.
- Let it through or not: the banner "The vote didn't let this through…" is `.wait`. Findings are plain text with bold titles, 12px apart. The sheet holds Votum's record.
- The reason field sits above the buttons, 48px. Five parts in the bar at most: about 270px at 390.
- `.banner.bad` for an unknown format: only this and the title on the page, no `.actions`.
- Answered requests (`.single`): "Back to history" is a 44px link. The sheet keeps its two edges, because this text was signed.

## 6. History

- `.wide`: at most 960px (now 820).
- `.banner.good.log`: no ground. "✓ The log is intact." in `approved`, the rest 14px `muted`, hashes mono and wrapping. It is a fact, not an approval. `.banner.bad.log` stays a full red banner.
- `.filters`: between two hairlines, 16px padding, gap 12px, labels 14px 600. Two columns on a phone, four when there is room.
- `.switches`: the two boxes touch because `form > fieldset:not(:only-child) { gap: 0 }` wins. Use `form.filters > .switches { gap: 4px 24px }`.
- `.history > li`: title 16px 600, pill at the right, details 14px `muted` below. Hover `subtle`. Whole row is the link.
- Events in the list: no ground, title weight 400, no pill. That tells them from requests.
- Fault: `.history li` and `.events li` also hit the inner `.changes li`, which gives a stray line and words spread across the page. Write `.history > li` and `.events > li`.
- "Nothing matches." and "Nothing has been asked yet.": 16px `muted`, 32px above and below, next to the count line.

## 7. Settings

- `.wide > section:has(> h2)`: `hairline` above, 24px padding above. From 960px a ledger: `position: relative; padding-left: 240px`, and the `h2` stands at the left (`position: absolute; left: 0; top: 24px; width: 208px`). On a phone the `h2` stands above.
- `.kind`: closed it is a row with a `hairline`, no box, at least 48px high; summary 16px 600, code and rule in 14px `muted`. Open: `card` ground, 1px `border`, `--hr-radius-md`, 16px inside and 12px space around. The native triangle stays.
- Forms at most 440px wide, also "Add an app". Fields and the submit button 48px.
- `.plain li`: at least 56px, so "Remove" (44px) doesn't touch the lines.
- `.pill.wait` "! Needs no person" stays, on its own line.
- `.token`: `card`, `border`, mono 14px, wraps.
- Not the owner: `.banner.wait` on top, disabled fields in `subtle` with `ink` text at full strength.

## 8. Sign-in, add a passkey, empty, error, loading

- Phone: `main > .narrow, main > .empty { flex-grow: 0; align-content: start }`. This ends the towers. Keep the growing rule for the request, because it holds the bar at the bottom.
- `.narrow`: at most 420px, 32px from the top (from 640px `8vh`), gap 24px. `h1` 28px, `.lead` 18px `muted`. The main button is as wide as the form on a phone. The link below is 44px high. No box around it.
- Add a passkey: steps 16px, 8px apart, command in mono 14px, code field in mono. Errors: `#notice .bad` above, as now.
- `.empty`: centred, 64px from the top (`14vh` from 640px), gap 12px. Logo 96px wide, `h1` 28px, text `muted`, at most 36 characters wide.
- `.empty .card` ("To finish setting up"): not a card any more. Full width, left aligned, `hairline` above, 36px space, links 44px high, no dots.
- Load error: the same place, no logo and no red. "Try again" is a plain button, 48px, at least 160px wide.
- Loading: `main > .meta[role="status"]`, 16px `muted`, where the heading will be. No bars and no spinner.

## 9. Motion

No new movement. Corrections from the constraints: `::view-transition-group(root)` in the same 150ms rule, `#log li + li`, `:active` ground, no transition on the main button in `.actions`. All of it in docs/motion.css, also the `transition: none`.

## 10. The site, docs/index.html

It says the same thing in the same way: the made-up message lies between the two hands, all else is plain.

- Header: `canvas`, as now, logo 32px. On a phone the four links in one row, 44px high.
- Sizes from the tokens: `h1` `clamp(2.25rem, 5.2vw, 3rem)`, `h2` `--hr-text-xl` to `--hr-text-2xl`, `h3` and `.lead` `--hr-text-lg`, text `--hr-text-base`, `.small` `--hr-text-sm`.
- Section lines: `hairline`. Section padding 64px wide, 40px on a phone (now up to 76).
- Hero: the same two columns. `.phone`: 6px `#0F1E33` edge, radius 32px, **no shadow**. In dark the edge is `border`, or it would disappear. New pictures of the restyled app, scrolled so that the whole sheet with both edges is visible.
- Try it: `.try` keeps two columns. `.try .card` loses its box.
  - Left, "What you see": `#asked` is the sheet (same edges, `card`, 18px, padding 16px). `.pill.wait` gets the clock with `::before`. Buttons 48px.
  - Right, "What the agent tries": 1px `hairline` line at the left, padding-left 24px; on a phone the line is above instead. `textarea` on `card`.
  - `#log`: `min-height` for four lines of two at 390px (`13em`).
- What an approval covers: `.grid` was four equal columns. Now a list: rows with `hairline`, term at the left (160px, 112px on a phone, bold), sentence at the right. Remove the blue lines above each item.
- You see what you need to decide: text, then the picture at full width, 1px `hairline`, radius 0. New pictures and `alt` texts if they show something else.
- Rules: table with `hairline`, first column 600. Scrolls sideways as now.
- How it works: `.steps` one below the other, number at the left in `secondary`, `--hr-text-xl`, 40px column; title and sentence at its right. No blue lines.
- Install: `.code` stays `subtle`, radius md. "What isn't there yet" loses its box: `hairline` above, normal text.
- From 860px the sections "covers", "rules", "how" and "install" get the class `split`: heading at the left (272px), content from 320px, like Settings. "Try it" and the big picture keep the full width. That gives the page a rhythm without cards.
- Footer links 44px high. `hairline` above.

## 11. What stays exactly the same

- Every word, except "●", and the status line, which is new.
- The order of everything in the page, the routes, the keys, all requests to the service.
- The way "Read on" counts lines, `.after-text`, `whileShown`, `#notice` as the one live region.
- The class names the script and the tests use: `.actions .primary .danger .after-text .step .card .history .what .pill .hide`, the label "Stopped", `rel="next"`.
- The message as the first `.card` in the article. Nothing sticky but `#notice`, `.actions` and `.rail`.
- Tokens, fonts, logo files, light and dark by the device.
- No folding, no cut text, no fade on text that is to be read.

## 12. Changes in web/app.js, all of them

1. `pill`: clock span instead of "●". 2. `notice`: neutral by default, "good" only for approved. 3. `approveButton`: class `ready` and the text of the status line. 4. `p.seen` in the two action bars.

## 13. Check before it is done

- Each screen in light and dark at 390, 320 and 1280px; also with the fallback font, at 200% zoom and in high contrast.
- Run "Read on: at every size" in test/page.test.ts. The height of the bar must be equal before and after "Approve".
- Look for capitals, 12px text outside `kbd`, green that doesn't mean approved or passed, and `border` on something that isn't a control or the sheet.
