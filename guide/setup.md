# Set it up

## The short way

On a Mac or Linux, in your own Terminal (not in an agent's):

```bash
curl -fsSL https://mdostal.github.io/human-review/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://mdostal.github.io/human-review/install.ps1 | iex
```

It installs Human Review for you alone, with no administrator password, and opens the setup page in your browser. There you type your name, make a passkey and approve a sample request. That's all: nothing else is switched on until you choose it in **Settings**.

- **To read the script first,** download it, open it, then run it: `curl -fsSLo install.sh https://mdostal.github.io/human-review/install.sh`, then `less install.sh`, then `sh install.sh`. On Windows: `irm https://mdostal.github.io/human-review/install.ps1 -OutFile install.ps1`, read it in Notepad, then `powershell -ExecutionPolicy Bypass -File install.ps1`. The script checks what it downloads against SHA-256 sums written in it, and installs nothing if one is wrong. It needs Node 22.18 or later and downloads Node from nodejs.org if you have none.
- **It starts when you log in,** so agents always find it. `human-review login off` stops that.
- **Later:** `human-review start` opens the page again. Your passkey works on this computer, at `localhost`. For your phone, see [Your phone and other computers](#your-phone-and-other-computers).
- **Run it yourself.** Setup makes you the owner. In a terminal that looks like a coding agent's, `start` explains this and does nothing.
- **To start over,** run `human-review reset`. It stops the service that `start` started, moves the old files to a folder and deletes nothing.

The scripts work from the first release after 0.3.0. Until then, use the long way.

## Your phone and other computers

The short way starts with **this computer only**: the page is at `http://localhost:7806`, and nothing else can open it. To approve from your phone or another computer, the page needs an address with HTTPS that those devices can reach, and a passkey made at that address. A plain `http://` address or a bare IP doesn't work for passkeys.

[Other devices](devices.md) shows how, step by step: your own devices through Tailscale, or an office network. In short, give the page its new address with `human-review move --origin`, restart `human-review serve`, run `human-review start` to make your passkey there, and then add the phone with a link from **Settings**.

## The long way

You need a computer that stays on and Node 22.18 or later. Portunus, and Python 3 for it, are optional.

## 1. Get Human Review

```bash
git clone https://github.com/mdostal/human-review.git
cd human-review
git checkout v0.3.0
ln -s "$PWD/src/cli.ts" ~/.local/bin/human-review
```

There is no npm package, because Node doesn't run TypeScript from `node_modules`.

## 2. Get an address with HTTPS

Passkeys and notifications need HTTPS and a name that doesn't change. The service itself listens only on this computer, so something has to stand in front of it.

With [Tailscale](https://tailscale.com), only your own devices can open the page:

```bash
tailscale serve --bg 7806
```

It prints an address such as `https://computer.example.ts.net`. Another reverse proxy works too, if it passes the `Host` header on unchanged.

To try it on the same computer, use `http://localhost:7806` instead. For an office network, and for agents on other computers, see [Other devices](devices.md).

## 3. Set up Portunus, if you want it

Without it, Human Review checks passkeys itself; skip to the next step. With Portunus, Portunus checks the passkeys. The commands for that are merged ([pull request 346](https://github.com/mdostal/portunus/pull/346)) but not in a release yet, so install the version that Human Review is tested with:

```bash
pipx install 'pantheon-portunus[passkey] @ git+https://github.com/mdostal/portunus@021bbbea4765d39118179d16266b124e449f4725'
```

Tell it your address in `~/.portunus/passkey-config.json`:

```json
{"rp_id": "computer.example.ts.net", "origins": ["https://computer.example.ts.net"]}
```

Passkeys belong to `rp_id`. If you change it later, everyone has to set up a new passkey.

Then run `portunus approval enroll` to add an authenticator app. Without it, any program that can open a terminal as you can make a code and add its own passkey.

## 4. Start Human Review

```bash
human-review init --owner you@example.com --origin https://computer.example.ts.net
human-review serve
```

With Portunus, add `--portunus "$(which portunus)"` to `init`.

To keep it running on Linux, save this as `~/.config/systemd/user/human-review.service` and run `systemctl --user enable --now human-review`:

```ini
[Unit]
Description=Human Review

[Service]
ExecStart=%h/.local/bin/human-review serve
Restart=on-failure

[Install]
WantedBy=default.target
```

If Node isn't on the service's `PATH`, put its full path in front: `ExecStart=/path/to/node %h/.local/bin/human-review serve`.

## 5. Add your phone

1. Open the address on the phone. On an iPhone, add the page to the Home Screen and open it from there, or it can't notify you.
2. Choose **Set up a passkey on this device**.
3. On the computer, run `portunus passkey enroll-code --person you@example.com`, and type the code on the phone.
4. Sign in, then choose **Turn on** under **First steps**, or **Settings** → **Turn on notifications**.

A notification says only that something is waiting. It holds no text and can't approve anything.

**Approve on a device that no agent uses.** An agent that can run scripts in your browser could change what the page shows you.

## 6. Connect an app

Under **Settings** → **Apps**, name the app and choose which kinds it may ask for. You see its token once. Then follow [the API](api.md), and [install the guard](guard.md) so that agents can't go around it.

## More people

Add them under **Settings** → **People**, then set who can approve each kind. Each person needs their own enrolment code. If a request waits for two approvals, they have to come from two people.

## Votum

Votum adds rules and votes for larger setups. It isn't public yet. If you run it, add its socket and the file with its token to `~/.human-review/config.json`:

```json
"votum": { "socket": "/run/user/1000/votum/votum.sock", "tokenFile": "/home/you/.votum/human-review.token" }
```

The token needs the scope `relay`.

- **Requests** show in the same list, and your signed answer goes back to Votum. A message is shown whole, like Human Review's own. A public comment under somebody's post says **Public: everyone can read this** above its text and shows the post first, with its author, address and text. The address is a link only when it is a plain https address. You can't edit either here: refuse it and say what to change. A request in a format or with a field that this version doesn't know is shown without buttons.
- **The last word:** when a vote falls short, Votum can ask the owner. **Let it through** needs a reason, **Keep it blocked** doesn't. A blocked version can't go ahead without a person's approval, even if reviewers vote again.
- **History** shows Votum's requests together with the own ones, marked "Votum", and comments also "Public". The owner sees all of them, other people only what they were asked. If Votum is down or too old for this, a notice says that its items are missing.
- **Stop all** stops Votum too, also when an app calls it. If that fails, the page says so in red and you can try again. Resuming Human Review doesn't resume Votum: only `votum resume` can, on Votum's computer. Until then the history says that Votum is stopped. If Votum is resumed while Human Review is still stopped, the page says so and can stop it again.
- **One press for Votum** ([votum#18](https://github.com/mdostal/votum/issues/18)): for the kinds whose Votum policy allows the method `signed-in` by name, an answer can be one press in a browser signed in with the passkey, on an https address. Votum checks it itself, once, by running `human-review verify --json` with a `human-review.proof-verify/1` check. The running service answers through `verify.sock` in its folder, which only its own system user can open, so Votum has to run as that user. It says yes only for the method `signed-in` on the channel `page`, for exactly the person and the answer that were pressed, once, within a minute, and never for a passkey, a code or any other method. **Stop all** voids every press that wasn't checked yet. Without the running service, or when the folder or the socket can be reached by another system user, it answers `unavailable`; the folder has to be yours alone (`chmod 700`), or the service doesn't start with Votum. An offer and **Let it through** always take the passkey. What it means: for those kinds, Votum trusts Human Review to say who pressed, so a program that controls Human Review or your signed-in browser could answer them, and so could any program that runs as the same system user, because it can answer Votum's check in place of the service. Keep money, secrets, deletions and rule changes with the passkey. The page still asks for the passkey on Votum's requests until Votum's requests say which kinds allow one press.
- **Notifications** come once for each request, also for one that arrived while Human Review was off. The first start with this version can repeat one for a request that already waits.

## Portunus requests

Portunus can send its own requests here too, such as an agent that asks to read a password. You answer them with the same passkey, and **Portunus checks the signature itself**. Human Review only carries the request and the answer. Portunus listens on no port and holds no token of Human Review: the service runs Portunus's command line. Add to `~/.human-review/config.json` the absolute path of the same `portunus` that holds the secrets, and its home:

```json
"portunus": { "command": ["/home/you/.local/bin/portunus"], "env": { "PORTUNUS_HOME": "/home/you/.portunus" } }
```

Nothing else of the service's environment is passed on, so the home must be given here. `timeoutSeconds` (15 by default) limits each call. Then turn it on in Portunus, at its terminal, with the address of this page. It must be one of the `origins` in `passkey-config.json`:

```sh
portunus review config --enable --url https://computer.example.ts.net --approver you@example.com
```

- **Requests** show in the same list, at `/portunus/<requestHash>`: the question, the item (reference, kind, service, account), the reason, what happens if you refuse, who asked, marked **not verified**, and what an approval allows: the action, once or not, the access, for how long, starting when you approve. Links, an amount and a merchant are shown when there are any. A secret is never shown.
- **The answer** goes back to Portunus. If Portunus says no, the page says why, and nothing is tried again. If Portunus can't be reached, nothing is approved. If it didn't confirm the answer, the page says to look at the terminal before answering again.
- **What Portunus no longer lists** goes away here too, for example when it was answered at the terminal. Portunus keeps the record, so these requests aren't in History.
- **Some requests never come here:** rotations, the most powerful items and whatever you keep to the terminal (`portunus review config --terminal-only <item>`).
- A request in a format or with a field that this version doesn't know is shown without buttons.
- **Notifications** come once for each request.

## Requests by email

Human Review can email each waiting request to the people who may answer it. The email holds the full text and the warnings, and one button, **Review and approve**, that opens the request on the page. **The link alone approves nothing.** Opening it, a preview or a mail scanner that follows it only shows the page. Without `mail` in the config, nothing changes.

Add the sender and everyone's address to `~/.human-review/config.json`:

```json
"mail": {
  "from": "review@example.com",
  "to": { "you@example.com": "you@example.com" },
  "sender": { "type": "smtp", "host": "smtp.example.com", "port": 465, "security": "tls", "user": "review@example.com", "key": { "env": "HUMAN_REVIEW_MAIL_KEY" } }
}
```

- **`sender`** is one of:
  - `smtp`, with `security` `tls`, `starttls`, or `none` only for a mail server on this machine. `user` and `key` go together.
  - `http`, a mail service that takes a JSON POST with `from`, `to`, `subject`, `text` and `html` and a `Bearer` key, at an `https` `url`.
  - `command`, an absolute path and its arguments. It gets the whole message on its standard input, such as `["/usr/sbin/sendmail", "-t"]`.
- **The key** comes from the service's environment (`{ "env": "NAME" }`) or from a command that prints it (`{ "command": ["/absolute/path", "..."] }`), which gets only `PATH` and `HOME`. A key is never written in the config, never on the settings page and never in the log. If an error message holds the key, it is removed.
- **`to`** names who gets email, person by person. Nobody else does.
- **`waitSeconds`** (10 by default) collects what arrives together into one email.

**The button opens the page's own address**, the `origin` in the config. It has to open where you read the email: with `http://localhost:7806` that is only this computer, and the email, the start of the service and **Settings** → **This device** say so. To answer from a phone or another computer, use an address they can reach, such as the Tailscale one from step 2.

Use a key that only sends mail, and only for this. Then, under **Settings** → **This device**, choose **Send me a test**.

- **Which requests:** those whose kind notifies (**Also notify phones and email** in the kind's settings), each version once, also after a restart. Not one that will be decided by itself before anyone could read it.
- **In the email:** hidden characters are written out as `[U+200B]` and the warnings say the same as on the page. Addresses in the text are broken, like `example[.]com` and `https[:]//`, so that a request can't put its own links or buttons in the email. The only button is Human Review's own.
- **An old email:** when the request was changed or answered since, the page says so and shows the request as it is now.
- **If an email can't be sent,** it is tried again twice, the page says so, and nothing is approved. The log notes each email sent or failed, without its text, and what the mail server said without any address. **Send me a test** works once a minute.
- Requests from Votum and Portunus get an email too. The page asks for your passkey on them, because they check the answer themselves, and the email and the page say so. Votum may take one press for the kinds its policy names; see the Votum part above.

## One press

For some kinds, a browser that is signed in with your passkey can answer with one press, without touching the passkey again. In a browser that isn't signed in, you sign in with the passkey once. Choose it per kind under **Settings** → **Kinds of approval** → **On the page, an answer takes**: **One press in a signed-in browser** or **A passkey each time**.

- **A new install** starts with one press for `message.send` and `pull-request.merge`, and a passkey for the rest: money, secrets, deleting, settings, and every kind the settings don't name. `default` can't be one press. An install from before this version keeps the passkey everywhere until you change it.
- **Only on an https address.** On `http://localhost` every answer needs the passkey, because a browser sends a localhost cookie to every port, so any program listening on another one could use it.
- **The sign-in lasts seven days**, or until the service restarts. **Settings** → **This device** → **Sign out on every device** ends it everywhere.
- **Another website can't use it.** The cookie is `SameSite=Strict`, and a one-press answer must come with this page's own `Origin` and, when the browser sends it, `Sec-Fetch-Site: same-origin`.
- **The history** shows whether an answer was one press or a passkey, and whether it came from an email. An answer through a forwarded email still counts, but isn't marked as coming from an email. The filter **One press, signed in** finds them, and the export holds both.
- **What it doesn't stop:** a program that controls your signed-in browser, such as an agent that clicks in it, can now approve these kinds. Only a passkey touch stops that. Keep one press for kinds where that is acceptable, and approve on a device that no agent uses.

## Files

Everything is in `~/.human-review`, or in the folder that `HUMAN_REVIEW_HOME` names.

| File | What it holds |
|---|---|
| `config.json` | The owner, the address, the port, how passkeys are checked and how email is sent, without its key |
| `log.jsonl` | Every request, answer, use and setting, **with the full text of the messages**. Back it up, and don't share it |
| `verify.sock` | Where `human-review verify` asks the running service about a press. Only with Votum |
| `votum-seen.json` | Which of Votum's requests you were notified about, as hashes |
| `portunus-seen.json` | The same for Portunus's requests |
| `push.json` | The devices that get notifications, and the key for that |

## The log

The top of **History** says whether the log is intact: how many entries it has, when it was checked and the hash of the last entry. The service looks before each approval and use whether something else touched the file, and then reads all of it again. Otherwise it does so once a day. If it was changed, cut off or written to by something else, it names the first broken entry, and from then on nothing is approved or used until it is fixed. The service doesn't start with a damaged log.

The owner can export the log from History. The file is the log itself, with every text, so keep it like the log. To check an export, or the log, without a running service:

```sh
human-review check-log human-review-log-2026-12-28.jsonl --last-hash <the last hash History showed>
```

`--last-hash` also finds entries that are missing at the end, and `--entries <n>` checks the number. Without a file it checks `log.jsonl`. It prints `Intact: …` and exits with 0, or names the first broken entry, prints what to do and exits with 1.

If the log is damaged:

1. Stop the service and keep the damaged file as it is.
2. Move it aside, or put back an export that `check-log` passes.
3. Everything after that export is lost: revoke the apps' tokens, or wait until their approvals have expired.
