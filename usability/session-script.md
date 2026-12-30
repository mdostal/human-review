# The session script

About 20 minutes per person: 5 to start, up to 10 for the setup, 5 to talk afterwards. The question is whether someone who rarely uses a terminal gets from the install line to the first approval **in under five minutes, alone**.

## Before the session

- [ ] A computer the person knows: their own, or one with the same system (macOS, Windows or Linux). A clean user account, with Human Review never installed. Node may or may not be there; note which.
- [ ] Touch ID, Windows Hello or a PIN works on that computer.
- [ ] Human Review is released with the install scripts (the script refuses before that). Note the version.
- [ ] The install line is in a text file on the desktop, ready to copy:
  - macOS and Linux: `curl -fsSL https://mdostal.github.io/human-review/install.sh | sh`
  - Windows: `irm https://mdostal.github.io/human-review/install.ps1 | iex`
- [ ] A timer, and a copy of [the notes form](notes-form.md).
- [ ] No agent app is open on the computer.
- [ ] If you record the screen, ask first, and record only the screen.

## Start (say this, in your own words)

> Thanks for helping. We're testing a program, not you. If something is hard, that's what we need to find.
>
> The program is called Human Review. When an assistant program wants to send an email in your name, Human Review holds it until you've read it and said yes.
>
> Please think aloud: say what you're looking at, what you expect and what surprises you. I won't help unless you're stuck for a while, because we want to see where it's hard.
>
> You can stop at any time.

## The task (read it out, then give them the computer)

> On the desktop there's a file with one line in it. Open the Terminal (on Windows: PowerShell), paste that line, and follow what happens until Human Review says it's done.

Start the timer when they start looking for the Terminal.

## While they work

- **Don't help** for the first 60 seconds of being stuck. After that, ask: "What are you looking for?" Help only after two minutes, and write down exactly what you said.
- Note the time at each point on the form: Terminal open, line pasted, browser opened, name typed, passkey made, sample approved, Done.
- Note every word they say about being unsure, worried or confused, as close to verbatim as you can.
- If the passkey prompt appears, watch whether they know what it wants (fingerprint, face, PIN).
- If they stop at the sample request, note whether they read it and whether they think something will be sent.
- If something fails, don't fix it in front of them. Note the exact message on the screen, and photograph it if you may.

Stop at 10 minutes, finished or not.

## Afterwards (ask these)

1. In your own words: what did you just set up?
2. What was the hardest moment?
3. Was there a point where you wanted to give up? Where?
4. When you approved the sample, what did you think would happen?
5. The page said it starts when you log in. Did you notice? Is that all right for you?
6. Would you be comfortable that it's on your computer now? Why or why not?
7. Anything you'd change?

## After the person has left

- Finish the notes form while you remember.
- Remove Human Review from the test account if it isn't theirs: run `human-review login off`, stop the service (`kill $(cat ~/.human-review/service.pid)`, or log out and back in), delete `~/.human-review` and `~/.local/bin/human-review` (Windows: `%USERPROFILE%\.human-review`, and its bin folder from the user PATH). Remove the passkey for `localhost` from the system's passwords.
