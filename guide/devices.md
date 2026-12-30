# Use it from your other devices

Human Review runs on one computer and listens only there, on `127.0.0.1`. To approve from your phone, or to let an agent on another computer ask, something on that computer has to pass the page on under a name the other devices can reach.

**Passkeys need HTTPS and a name.** A plain `http://` address works only as `http://localhost` on the computer itself. A bare IP address, such as `https://192.168.1.20`, doesn't work for passkeys at all. Every way below gives the page an `https://` address with a name.

## The ways to run it

| Way | Address | Who can open it | What it needs |
|---|---|---|---|
| This computer only | `http://localhost:7806` | Only this computer | Nothing |
| Private network with Tailscale | `https://<computer>.<tailnet>.ts.net` | Your devices in your Tailscale network | Tailscale on this computer and on each device |
| Office network | `https://review.office.example.com` | Devices on the office network | A proxy, a DNS name in the office, and a certificate the devices trust |
| Hosted | | | Later. Not part of this guide |

Nothing is open to the internet unless you choose it. **Settings** → **Devices and computers** shows the address, who can open it, and a red warning when anyone on the internet can, for example with Tailscale Funnel.

Passkeys belong to one address. If you change the way later, everyone sets up a passkey again at the new address (see the end of this guide). The log stays.

## Private network with Tailscale

1. Install [Tailscale](https://tailscale.com/download) on this computer and sign in.
2. Run `tailscale serve --bg 7806`. It prints the address, such as `https://computer.example.ts.net`. If it says that HTTPS isn't on for your tailnet, follow the link it prints to turn it on.
3. Check that Funnel is off for it: `tailscale funnel status` must not list this address. Funnel would share the page with the whole internet.
4. If you use Portunus, tell it the address in `~/.portunus/passkey-config.json`: `{"rp_id": "computer.example.ts.net", "origins": ["https://computer.example.ts.net"]}`. With Human Review's own passkey check, the default, skip this.
5. Give Human Review the address: `human-review init --origin https://computer.example.ts.net ...` the first time, or `human-review move --origin https://computer.example.ts.net` if it ran on localhost before. Then restart `human-review serve`.
6. Install Tailscale on the phone or the other computer and sign in with the same account.
7. On that device, open the address with `/reach` at the end. The page says whether passkeys and notifications work there.
8. Set up a passkey there. With Human Review's own check: after a move, first run `human-review start` on this computer and make your passkey for the new address; then, on the new address, make a link for the device in **Settings** and open it there. With Portunus: open the address, choose **Set up a passkey on this device**, and type the code from `portunus passkey enroll-code --person you@example.com`.

No port is opened. Tailscale carries the traffic between your own devices.

## Office network

The office needs three things: a proxy in front of Human Review, a name in the office DNS that points at that computer, and a certificate for the name that every device trusts.

### The proxy

The proxy must pass the `Host` header on unchanged, because Human Review refuses a page that was asked for under another name. This [Caddy](https://caddyserver.com) setup was tested with Caddy 2.11 and a private certificate. Save it as `Caddyfile`:

```
{
	admin off
}

review.office.example.com {
	tls internal
	reverse_proxy 127.0.0.1:7806
}
```

Run it with `caddy run --config Caddyfile`. Caddy passes `Host` on by itself. With nginx, set `proxy_set_header Host $host;`.

`tls internal` makes a certificate from Caddy's own authority. With your company's certificate, write `tls /path/to/cert.pem /path/to/key.pem` instead.

### The certificate

- **Your company's own authority.** Devices the company manages usually trust it already. With `tls internal`, the devices have to trust Caddy's authority: its root is in `~/Library/Application Support/Caddy/pki/authorities/local/root.crt` on a Mac, or `~/.local/share/caddy/pki/authorities/local/root.crt` on Linux. Install it on each device as a trusted root. On an iPhone, that is a profile, and then **Settings** → **General** → **About** → **Certificate Trust Settings**.
- **A public certificate through a DNS check.** If the company owns a domain, such as `example.com`, a public authority such as Let's Encrypt can sign `review.office.example.com` after a check in the domain's DNS. The page doesn't have to be reachable from the internet for that, and every device trusts the certificate without a change. Caddy needs the module for your DNS provider for this, from [caddy-dns](https://github.com/caddy-dns).

### The name and the port

1. In the office DNS, point `review.office.example.com` at this computer's address in the office.
2. Open port 443 (TCP) on this computer, for the office network only. Don't forward it from the internet.
3. Never open port 7806. Human Review listens only on `127.0.0.1` anyway.
4. Tell Portunus and Human Review the address, as in steps 4 and 5 for Tailscale, and set up passkeys at the new address.
5. On each device, open `https://review.office.example.com/reach` to check it.

If the name points at an address on the internet, settings warn that anyone may be able to open the page.

## Link another computer

An agent on another computer can ask for approvals through the same address. Its token can ask, wait, use an approval and stop, and nothing else: it can't answer, see other requests or change settings.

1. On the other computer, get Human Review as in [setup](setup.md), step 1. It doesn't need Portunus or its own service.
2. Here, under **Settings** → **Devices and computers** → **Link another computer**, name the computer and choose the kinds its agents may ask for.
3. Paste the command the page shows on the other computer. It checks the address and the token, and keeps them in `~/.human-review/link.json`, readable only by you.
4. From then on, `human-review ask`, `wait`, `use`, `result`, `stop` and `mcp` work there without more setup.

The API answers on the network address too, so an app there can also call `https://<address>/v1/...` itself, with `HUMAN_REVIEW_URL` set to the address and `HUMAN_REVIEW_TOKEN` to the token. See [the API](api.md).

Each request says which computer it comes from, also after the computer is removed. **Devices and computers** lists the linked computers with when each was last seen. **Remove** refuses its token from that moment on.

## Change the way later

To move, for example from localhost to Tailscale:

1. Set up the new way, as above.
2. Run `human-review move --origin https://computer.example.ts.net`. It changes the address and prints what comes next.
3. With Portunus, change `rp_id` and `origins` to the new name. Restart `human-review serve`.
4. Set up a passkey at the new address on each device, and turn notifications on again there. Passkeys for the old address don't work at the new one. With Human Review's own check, `human-review start` opens the page for the owner's new passkey, once; the owner then makes a link for everyone else in **Settings**.
5. On each linked computer, run `human-review link <new address>`. It keeps its token.

The log stays as it was. The history shows the move as **Address changed**, with the old and new address.

## Links in notifications and emails

They use the address in the config. With `http://localhost`, they work only on this computer, and settings say so. Give the page an address the other devices can reach first.
