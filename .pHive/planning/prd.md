# Human Review: requirements

From the [approved brief](product-brief.md). Each requirement is a test. "Refused" always means nothing is sent.

## Asking

- **R1.** An app with a token files a request with a kind, exact content and a reason. It gets an id and a state.
- **R2.** A message without a contact type or a reason, or with a clear unfilled placeholder, is refused before the owner sees it. Doubtful ones, such as "TBD", are a warning to accept.
- **R3.** An app may only use kinds the owner gave it. A kind without its own settings uses the default ones.
- **R4.** Seven messages filed in five minutes are seven waiting requests, and none can be sent.

## Deciding

- **R5.** The page shows the exact content, who asked, why, links, warnings, and for a message the conversation. Hidden characters are made visible.
- **R6.** Every answer needs a passkey over the request, the choice, the reason and the warnings the person accepted. A signature for one request never fits another.
- **R7.** If the owner's last message is still unanswered, approving needs a separate "send anyway".
- **R8.** A message that looks like an offer is flagged. Only the owner can approve it, and it is never automatic.
- **R9.** An edit makes a new version. Earlier approvals do not count for it.
- **R10.** When a kind needs two approvals, they must come from two people. One "no" ends it.

## No answer

- **R11.** Wait: it stays pending. Deny: refused after the set time. Approve: approved after the set time, and recorded as automatic.
- **R12.** Automatic approval does not happen for an edited message, while stopped, with a warning or a failed check on the request, or for time when the service was down.

## Using an approval

- **R13.** The app uses an approval once. It is refused if it was used, has expired, has another hash, or the conversation changed.
- **R14.** Stop blocks every use, including approved ones. Anyone signed in and any app can stop. Only the owner's passkey resumes.
- **R15.** Service down, damaged log or verifier error: nothing is approved and nothing can be used.
- **R16.** The app records the result: sent, failed or unknown. It never gets a second permission for the same request.

## Settings and history

- **R17.** Changing settings, or adding or removing an app, needs the owner's passkey.
- **R18.** History lists each request, answer, use and result, with who and when. Editing the log is detected.

## Around it

- **R19.** The passkey check is an adapter. Portunus is the default. Another one can be set without changing code here.
- **R20.** A push says that something is waiting and nothing else.
- **R21.** With Votum connected, its requests for a person show in the same queue, and the signed answer goes back to Votum.
- **R22.** The agent guard refuses clicks and typing on mail and social sites, refuses direct send tools, and tells the agent to file a request. If it cannot tell which site it is on, it refuses.
- **R23.** An agent in the same browser cannot approve, change settings or resume.
