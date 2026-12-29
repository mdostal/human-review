## Work report: design critique (step 3)
**Verdict: needs_optimization.** Nothing is blocking. The new sheet, the outlined "Read on" and the quiet lists make a clear order. What is left is mostly text that is said twice, nearly all of it older than this branch.

Pictures are in `third/`. Line numbers without a file are `web/app.js`. The wide history picture shows five filters per row, but `web/style.css:265` now says four, so I did not judge that grid.

**Five-second test:** merge, sign-in, empty queue and load error pass. Message, Votum message and Votum comment pass for "what is asked", but on a phone none of the text to be sent is in the first view. History fails on a phone: no history row in the first view.

## Findings: app
1. **significant, OLD. History starts with about 1,000px of tools on a phone.** `history.phone.light`: log text, search, eight filters and two tick boxes come before the first row. Fix: keep Search and State, and put the rest in the existing `fold()` (880) as "More filters".
2. **significant, OLD. History shows events twice.** `history.wide.light`: "App added" and "Settings changed" are in the timeline and again below it. In `history-no-match.phone.light` they appear under "Nothing matches.", because that list ignores the filter. Fix: delete the bottom list (804) and keep the tick box.
3. **significant, OLD. The log's 64-character hash is printed twice in one paragraph** (714, 716; `history.phone.light`). Fix: remove "Last hash …" for the owner, because the command below holds it. Keep it for others, who don't get the command.
4. **significant, NEW. "There is more to read." repeats the button "Read on"** and costs a line in the bar (`message.view.phone.light`; 431). Fix: give `p.seen` the class `hide`. Screen readers keep it, and the button's change to a filled "Approve" shows the rest.
5. **significant, OLD. The bar covers the text it is about.** `votum-message.view.phone.light`: it takes 265 of 844px, because the reason field is always open. An app's own request opens that field only after "Refuse" (514). Fix: do the same for Votum's Refuse and Abstain. Keep the field open for "Let it through", which needs a reason.
6. **significant, OLD. An unanswered request has a record of things that have not happened** (580-583; `merge.phone.light`). App, agent, kind and time repeat the page, followed by "Nobody has answered yet." and "Not used: it waits for an answer." Fix: with no answers yet, show only the two hashes, without the three headings.
7. **significant, OLD. "Public" is said three times before the comment text** (title, banner 614, strip 335; `votum-comment.wide.light`). Fix: remove the banner. The strip has to be on screen before "Approve" appears; the banner does not (634).
8. **significant, OLD. A settings row contradicts itself.** `settings.wide.light`: "1 approval; no answer: approve at once", then "! Needs no person". Fix: for a kind that approves at once, write only "! Approved at once, without a person" (906, 915).
9. **significant, OLD. Codes stand where names exist.** "message.send" is in the request header (479), rail (249), history rows (763), app list (839) and "Add an app" (893), although `KINDS` (898) has names. Fix: drop the kind from the header and rail, and use the name elsewhere. The code stays in the record and in "Kinds of approval".
10. **significant, OLD. A record opened from History underlines "Waiting"**, above a link "Back to history" (`record.phone.light`; 165). Fix: mark History when the page is a `.single`.
11. **significant, OLD. An error shows a code word.** `add-passkey-error.phone.light`: "The passkey check said no: wrong_code." Fix in `src/verifier.ts:50`: "This code is wrong or too old. Get a new one."
12. **cosmetic, OLD. Stopping is said three times:** message, red banner, bar (`stopped.phone`; 178, 196, 511). Fix: keep the banner and the bar, and hide the message visually. It should still be announced, which also serves the accessibility finding.
13. **cosmetic, OLD. "Has a warning" is on five of seven rail rows** (`message.view.wide.light`), so it does not help to choose, and it adds a line to each. Fix: put "⚠" before the time, with the words in `.hide`.
14. **cosmetic, OLD. "Where to check" is a heading over "No source linked."** (`votum-message.phone.light`; 358). Fix: with no links, make it a row under Why: "Source: none linked".
15. **cosmetic, OLD. "What Votum records" is as loud as the reasons** (`votum-comment.wide.light`). The brief (section 1) wants 14px after a hairline, but 632, 688 and 689 lack the class. Fix: add `className: "record"`.
16. **cosmetic, OLD. "Nothing matches." appears twice in a row** (`history-no-match.phone.light`; 781-782). Fix: keep the count line, and leave the list empty.
17. **cosmetic, OLD. Settings warns in amber about channels nobody uses** (`settings.wide.light`; 856). Fix: show the banner only when `channels.length > 0`.
18. **cosmetic, OLD. The bar explains the default every time.** "Until someone answers, it keeps waiting." (453) wraps to a second line on a phone. Fix: return "" for `wait`, and speak only when silence has an effect.
19. **cosmetic, OLD. Wide pages start at different left edges.** Queue at 64px, History and Settings at 160px, with 152px empty at the right of the queue (`votum-overrule.wide`, `settings.wide`). Fix: give `.queue` and `.wide` the same centred width of 1064px.
20. **cosmetic, OLD. With one request the rail repeats the title next to it** (271; from the code, no picture). Fix: show it only when `items.length > 1`, as `.step` does (276), and let the request use one centred column.
21. **cosmetic, OLD. The key hints are missing in Votum's bar, though the keys work there** (513, 656-661, 1042). Fix: show them once, under the rail, and remove them from the bar.

## Findings: site
22. **significant, NEW. The demo breaks the sheet's rule.** `site.wide.light`: "To" lies outside the two edges, but in the app From and To are inside, because they are signed. "From: Mail sender" is the app, not the sender. Fix: move From (`olive@example.com`) and To into the sheet, and keep `#asked` on the text only, because `docs/app.js:3` reads it.
23. **significant, OLD. The same email is shown twice**, in the hero and in "You see what you need to decide" (`docs/index.html:91-100`). At 390px the second picture is too small to read (`site.phone.light`). Fix: remove the section, and move its sentence on warnings to step 3 of "How it works".
24. **significant, OLD. The main obstacle comes last.** Step 2 says "Install Portunus" (145), and only the final list says that the needed part is not released (157). Fix: move that sentence into step 2 and delete the bullet.
25. **cosmetic, OLD. The Approvals column says "1" in all five rows** (108-114) and squeezes the table on a phone. Fix: remove the column and write "Each needs one approval to start with."
26. **cosmetic, OLD. "On the left … On the right"** (56) is wrong up to 860px, where the parts are stacked (`site.phone.light`). Fix: "You are the person and the agent. This runs in your browser, and nothing is sent." The two headings do the rest.
27. **cosmetic, OLD. The last buttons compete.** "What it can't stop" (152) and "Security" in the footer (168) open the same page. Fix: keep the footer link, and make the button a text link under "What isn't there yet".

## Agree or disagree with earlier reports
- I agree with all of them. On the message that disappears after 6 s: keep "Approved…" until the next press, and don't add a close button.
- The page fade when a request replaces "Nothing is waiting" is fine, because it reuses what exists. It is not needed for this release.

## Ranked simplifications: app
1. History: Search and State stay, the other filters fold away (1).
2. History: delete the second event list and the second hash (2, 3).
3. Bar: hide the status line and the "keeps waiting" sentence, about 50px on a phone (4, 18).
4. Votum: open the reason field only after Refuse or Abstain (5).
5. Unanswered request: only the hashes instead of "What happened" (6).
6. Names instead of codes, and no kind in the header or rail (9).
7. Say it once: public, stopped, nothing matches, approved at once (7, 8, 12, 16).
8. Rail: only with two or more requests, with a "⚠" instead of a line (13, 20).

## Ranked simplifications: site
1. Remove "You see what you need to decide" and its picture (23).
2. Put From and To inside the demo's sheet (22).
3. Say at step 2 that Portunus is not ready yet (24).
4. Remove the Approvals column (25).
5. Two buttons at the end instead of three, and a shorter demo intro (26, 27).
