# Security

## Report a problem

Use [a private report on GitHub](https://github.com/mdostal/human-review/security/advisories/new). Please don't open a public issue for something that lets a message out without an approval.

Only the latest release gets fixes.

## What it protects against

| Who | Can | Can't |
|---|---|---|
| An agent that clicks in your browser | Read the list, edit a request, stop everything, raise a passkey prompt | Confirm that prompt. So it can't approve, change settings, add an app or resume |
| An agent that runs scripts in the page | Also change what the page shows, so that you confirm something else | Confirm by itself |
| Someone with an app's token | Ask for that app's kinds and use its approvals, **including automatic ones** | Answer, or see another app's requests |
| Someone who can open the page but not sign in | Try to sign in | See anything |
| A program that runs as the same system user | Read and rewrite the log, the settings and Portunus's keys | Be stopped by this design |

## What to do about the last ones

- Approve on a phone or computer that no agent uses.
- Run Human Review and Portunus as a system user of their own if agents run as you. This is the only real protection against an agent that looks for a way around it.
- Give automatic approval only to things that may go wrong, such as passwords for a test environment.

## What was checked

An independent agent reviewed the code before the first release and found 21 problems. All of them are fixed, or are listed here as limits. No person outside the project has audited it.
