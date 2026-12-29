# Follow-up fixes from the review of main

Source: triage entry t-001. Scale: small. None of this blocks the running service. That channels left out an app's own fields was fixed with issue 18; the wording for channels follows here. The first draft was changed after the questions in grill-record.md; the answers are at the end.

## Goal

What the person sees is what the app asked for, and can't be mistaken for something else. Tools around it don't fall over.

## Approach

1. **Own fields say what they are.** The card gets the heading "The app's own fields" and a line that the app chose the names and that this is not a message.
2. **Money counts everywhere.** An amount of money in own fields (label and value, code values too) or in an action (title, target, text) gives the offer warning. Only amounts count there, not words such as "refund".
   - The setting's rule always holds: the same number of approvals, by the same people. The owner has to approve as well, on top if the setting doesn't name them. So an app can't use an amount, or `offer: true`, to get around an approver.
   - A kind that approves by itself waits for a person with own fields or any number, because a list of currencies always has gaps. The owner can allow it for a kind (`approveNumbers`).
   - The same holds for offers in messages, since ordinary words such as "ALL 3" can look like money.
3. **Labels that look the same are refused.** Compared after Unicode's compatibility form, without hidden characters, with lookalike Cyrillic and Greek letters as Latin ones before the case is lowered, white space as one space, no punctuation at the end, and 1, l, i and | as one, 0 and o as one.
4. **Repeated spaces show** in every label, value, title and list line, also at the end of a line.
5. **MCP:** whatever isn't an object, a batch included, gets error -32600. Version 2025-03-26 is no longer offered, because it needs batches.
6. **Lookups by a name from outside** use `Object.hasOwn`.
7. **approve-then-run.sh:** the command runs without `HUMAN_REVIEW_TOKEN`. If the result can't be reported, a line says so and the command's own exit code stays.
8. **Log check:** the log remembers which file it writes, its size and its change time, taken from the open file before each full read and after each own write. Before each approval, use or write, the file at the path has to match. If it doesn't, all of it is read again first. A full read also happens at the first look after a day.
   - An identical copy in the file's place stops the service, because new entries would go to the old file.
   - A file that is out of reach stops approvals only until it is back.

## Accepted

- "Option I" and "Option 1" can't both be labels. Lookalikes are a list, not all of Unicode.
- Damage that changes neither time nor size, such as a bad disk block, is noticed only by the daily read.
- An approver who was removed can leave a request that nobody can approve, as with every other kind. It can still be refused, also by whoever approved it.
- Going back to an older version: that version counts the owner's approval alone as enough when money is named. Answer or cancel such requests first. The changelog says so.

## Done when

Each fix has a test that fails without it, the full `npm test` passes with Chrome, the tests with the real Portunus and Votum pass, and an independent review is recorded on the pull request.
