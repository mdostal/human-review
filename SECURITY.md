# Security

## Report a problem

Use [a private report on GitHub](https://github.com/mdostal/human-review/security/advisories/new). Please don't open a public issue for something that lets a message out without an approval.

Only the latest release gets fixes.

## What it protects against

| Who | Can | Can't |
|---|---|---|
| An agent that clicks in your browser | Read the list, **approve or refuse the kinds set to one press**, edit a request, stop everything, raise a passkey prompt | Confirm that prompt. So it can't approve a kind that needs a passkey, change settings, add an app or resume |
| Someone who has the link in an email | Open the page, like anyone who knows the address | Answer anything with the link alone: a browser that isn't signed in has to sign in with the passkey |
| Another website you visit while signed in | Link to the page | Answer, because the cookie is `SameSite=Strict` and an answer must carry the page's own `Origin` (and `Sec-Fetch-Site: same-origin` when the browser sends it) |
| An agent that runs scripts in the page | Also change what the page shows, so that you confirm something else | Confirm by itself |
| Someone with an app's token | Ask for that app's kinds and use its approvals, **including automatic ones** | Answer, or see another app's requests |
| Someone with a channel's token | See the full text of the requests the settings let that channel carry, offer answers, and stop everything | Answer without a proof the proof check accepts, for that version, choice and person. Get a channel blocked for a person by sending bad proofs, which the owner sees |
| A program that controls Human Review, or your signed-in browser | Answer Votum's requests of the kinds whose Votum policy allows `signed-in` by name, because Votum trusts Human Review to say who pressed | Make `human-review verify` vouch for a passkey, a code or any method other than `signed-in`, check a press twice, or use it after a minute or after **Stop all** |
| Someone who can open the page but not sign in | Try to sign in | See anything |
| A program that runs as the same system user | Read and rewrite the log, the settings and the passkey file (or Portunus's keys), and answer Votum's checks of a press in place of the running service, so that Votum takes a press for the kinds its policy allows one press | Be stopped by this design |

## What to do about the last ones

- Approve on a phone or computer that no agent uses.
- Keep one press for kinds where an agent clicking **Approve** would be acceptable. It works only on an https address, never on `http://localhost`, where every port gets the cookie. A sign-in lasts seven days or until the service restarts, and **Sign out on every device** in the settings ends it at once.
- Give the mail sender a key of its own that can only send mail.
- Run Human Review, Portunus and Votum as a system user of their own if agents run as you. This is the only real protection against an agent that looks for a way around it.
- Give automatic approval only to things that may go wrong, such as passwords for a test environment.
- Allow a channel only for kinds where its proof is good enough. A channel's proof is never as strong as the passkey on your own device; that's why none is allowed out of the box.

## The built-in passkey check

Human Review checks passkeys itself unless the config names Portunus or another check. The public keys are in `passkeys.json` in its folder; each belongs to one person and one address. Only the first passkey can be made with the setup code, and only while there is none. Every later one needs a one-time code that a person gets after approving with a passkey they already have. Codes are stored as hashes and last 10 minutes. Every approval needs the device to check the person (user verification), and a count from the device that goes back is refused.

**Setup.** `human-review start` makes the setup code and puts it only into the link it opens in the browser, after `#`, so the browser doesn't send it and it isn't printed. Until somebody finishes setup, the service answers only the setup page, at `localhost`, and apps get `not-set-up`. Whoever finishes first with the code is the owner, so a program that can open a browser on this computer within those 10 minutes could take the setup: run `start` yourself and finish right away. In a terminal that shows signs of a coding agent, `start` explains this and does nothing; that is a reminder, not the protection. `setup-link` prints the link only in a person's terminal. `start` opens the link only on a service that answers as Human Review on its port (with the `Human-Review-API` header); for any other program there it names the port and makes no code. A program that copies that answer on purpose, already listening on the port, can't be told apart, and the link would go to it: that is a limit.

**This check is new and has not had an independent security review yet.** That review comes before a release that makes it the default.

## What was checked

An independent agent reviewed the code before the first release and found 21 problems. All of them are fixed, or are listed here as limits. No person outside the project has audited it.
