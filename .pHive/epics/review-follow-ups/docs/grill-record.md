# Grill Record — review-follow-ups

**Source draft:** design-discussion.md in this folder
**CONTEXT.md substrate:** present
**inconsistency_risk_signals:** absent (heuristic pass)
**round_number:** 1
**unresolved_count:** 0 (13 before the answers below)
**Generated:** 2026-12-29T02:13:21Z

Code lines are from commit e3c53a1. "Tried" means it was run against that code. The rest comes from reading.

## Summary

- Vocabulary mismatches: 1 finding
- Hidden assumptions: 8 findings
- Unresolved tensions: 3 findings
- Convention violations: 1 finding
- Posture mismatches: clean

## Vocabulary mismatches

- **V1** — "Only the owner can approve it" is no longer true for new offers.
  - Draft: point 2. Evidence: the sentence is in `src/channels.ts:10` and `web/app.js:289`. The page also shows "2 of 2" (`web/app.js:460`), or says "0 more needed" (`web/app.js:436`), when enough others approved but the owner didn't.
  - Question for planner: what do the page and the channel text say for a marked request, for an old one, and when only the owner is still missing?

## Hidden assumptions

- **H1** — An older program reads the mark as nothing and approves too early.
  - Draft: point 2, the mark `rule.ownerToo`. Tried: a request with the mark needs two approvals and only the owner approved. The old code replays the log, and the request is `approved` and can be used. `neededFor` gives 1 for every offer (`src/engine.ts:510`). Only an unknown event type stops an old program (`src/engine.ts:501`), not an unknown field.
  - Question for planner: must an older program refuse such a log, or is going back to an older version ruled out in writing?
- **H2** — The check may look at another file than the one being written.
  - Draft: point 8. The log writes to a file it opened at the start (`src/log.ts:97`), but `check` reads by path (`src/log.ts:129`). Tried: a sync tool or editor puts an identical copy in its place. The check passes, the next entry goes into the old, now nameless file, and `healthy` stays true. After a restart that entry is gone, so a used approval could count as unused.
  - Today the next History visit notices it. If time and size come from the open file, the new design never does before the daily read. The same goes for a renamed folder or a changed symlink. Reading everything again doesn't help either while the copy is identical.
  - Question for planner: is it checked that the path still leads to the open file, before each write?
- **H3** — More than "the same clock tick" can be missed.
  - Draft: point 8 and the last risk. A change of the same size that lands after the check, but before the time is remembered, is taken as our own. That span holds the write and the `fsync`, which can take long on a busy disk. The same happens during a full read, if the time is taken only after it, and at the start (`src/log.ts:96-98`).
  - Question for planner: which times are taken before and after a read or write, and what happens if they don't fit?
- **H4** — Some damage doesn't change the time at all.
  - Draft: point 8. A bad disk block or a write past the file system changes neither time nor size. A program that has the file mapped into memory may change it before the time moves. Today every History visit reads the file again, including our own last entries. "Remember after each own write" means those entries are never read back.
  - Question for planner: is that accepted, and does the page say that entries after the last full read weren't checked?
- **H5** — A passing read problem could now stop the service for good.
  - Draft: point 8, "read it all again before the next thing is written". A path that can't be reached for a moment counts as an empty log (`src/log.ts:57`), so entries are "missing" and the damage is kept until a restart (`src/log.ts:135-138`). In `append`, `#broken` is set before the checks (`src/log.ts:112`), so a read error such as "too many open files" does the same. Until now, a full read happened only when History opened.
  - Question for planner: does "couldn't read" stop only this one write, or everything until a restart?
- **H6** — An approver who is removed can block a new offer.
  - Draft: point 2. Example: two approvals, by the owner and Ana. Ana is removed from the people before answering. Only the owner can still approve, and two are needed (`src/engine.ts:76`, `:513`). Before, the owner alone was enough. Other requests already have this problem; offers get it now. The owner can still refuse.
  - Question for planner: is that accepted, and does the page say it can't be approved any more?
- **H7** — The label comparison depends on the order of its steps.
  - Draft: point 3. Capital Cyrillic В looks like B, but its small form в doesn't look like b. The same goes for Н and H. Today's code lowers the case first (`src/content.ts:69`); with that order "ВIC" and "BIC" both pass. "Amount" and "Amount:" also pass, and so does a label with a zero-width space, which gives a warning that nobody has to accept (`src/engine.ts:72`).
  - Honest labels such as "Option I" and "Option 1" are refused. And labels are checked before the key is looked up (`src/engine.ts:149-157`), so an app that asks again with the key of an old request gets an error instead of its status.
  - Question for planner: which order is used, are hidden characters and end punctuation left out, and may a known key fail?
- **H8** — "Repeated spaces show" isn't complete.
  - Draft: point 4. With `white-space: pre-wrap`, spaces at the end of a wrapped line still don't show. Recipients, subject, link labels and check names aren't named, and channels show the text in their own way.
  - Question for planner: which fields count, and must spaces at a line's end show?

## Unresolved tensions

- **U1** — "The setting's number stays" but not the setting's people.
  - Draft: point 2. Example 1: an invoice needs one approval, by Ana. The owner was left out on purpose. Once a price is found, the owner alone approves it and Ana isn't needed. Example 2: Ana and Ben must both approve. Now the owner and Ana are enough, without Ben. Before this change, prices in own fields and actions gave no warning, so Ana, or Ana and Ben, had to approve.
  - An app can bring this about by itself with `offer: true` or a `$1` (`src/content.ts:158`). With one approval needed there are no "remaining places", so it is also unclear whether Ana may approve at all.
  - Question for planner: does the owner take one of the places, or come on top of the setting's own approvals when the owner isn't among the approvers?
- **U2** — A false alarm costs more than the draft says.
  - Draft: point 2 and the first risk. A kind that approves by itself then waits without an end (`src/engine.ts:384-387`), it isn't refused. The pattern matches words such as "refund", "quote" and "10k" (`src/content.ts:139-144`), so an action on "refund-service" stops being automatic.
  - Requests that were already waiting have no warning, so they can still approve themselves after the update.
  - Question for planner: do the broad words count in targets and code, or only amounts, and is the endless wait named as a risk?
- **U3** — "At most a day old" against "on the next visit".
  - Draft: point 8 and the last risk, which calls it "the daily full read". If nobody opens History, no full read ever happens.
  - Question for planner: does the service do the daily read by itself, or is the promise only about what History shows?

## Convention violations

- **C1** — An MCP batch can lose an approval that was already used.
  - Draft: point 5. An error should never cost a send, and MCP version 2025-06-18, which the server offers first (`src/mcp.ts:10`), has no batches any more; 2025-03-26 has them.
  - One array for all answers means the slowest call holds up the rest. With `use_approval` and a `wait_for_answer` of 600 seconds in one batch, the approval is used at once, but its content comes up to ten minutes later. If the client gives up before, the content is lost and can't be fetched again. A ping in the batch waits too, against the comment at `src/mcp.ts:133`.
  - Calls in a batch run at the same time, so `report_result` can arrive before `use_approval`. Two calls with one id give two answers nobody can tell apart; if answers are kept by id, one is lost. There is no limit on the number of calls.
  - Question for planner: are batches refused for the version without them, and otherwise, what limits the wait and what happens to a repeated id?

## Notes

- Clean: replaying an old log. Warnings and rule are stored in the request, so old requests keep their result if `approversOf` and `neededFor` both look at the mark.
- `ruleFor` returns the settings' own object (`src/engine.ts:422`). The mark must go on a copy, or it ends up in the settings.
- When a request is made, enough approvers always exist, with the owner added. H6 needs a later change of the people.
- A backup, `chmod` or hard link costs only one more read, as the draft says.

## Answers

- **V1** — In own fields and actions the page says "The owner has to approve it too." The same text for channels is part of issue 18, because channels leave out own fields until then.
- **H1** — No mark in the log any more. Going back is described in the changelog.
- **H2** — Yes, before each approval, use and write.
- **H3** — Taken before a read, and after a write together with a check of the size. A change of the same size during our own write is found by the daily read.
- **H4, H6** — Accepted, see the design.
- **H5** — A missing file stops only what is asked meanwhile. Other read errors while writing stop everything, as before.
- **H7** — The order is in the design. Hidden characters and end punctuation are left out. An old request whose labels are refused now can't be asked for again with its key; accepted, because own fields are new.
- **H8** — `break-spaces`, for labels, values, titles, warnings and lists.
- **U1** — The owner comes on top; nobody in the setting is replaced.
- **U2** — Only amounts count outside messages.
- **U3** — The first approval, use or visit after a day reads it.
- **C1** — Batches are refused, and the version that needs them is not offered.
