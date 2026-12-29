import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { test } from "node:test";
import { checkConfig } from "../src/config.ts";
import { buildMessage, defang, onlyHere, parseMailConfig, portunusItem, readKey, renderMail, requestItem, senderOf, votumItem, writeOutHidden } from "../src/mail.ts";
import { OWNER, SAM, action, message } from "./helpers.ts";
import { service } from "./service.ts";

type Sent = { to: string; subject: string; text: string; html: string };
const catcher = () => {
  const sent: Sent[] = [];
  return { sent, send: async (to: string, mail: Omit<Sent, "to">) => { sent.push({ to, ...mail }); } };
};
const code = ({ status, body }: any) => [status, body.error?.code];
const answerOf = (asked: any, over = {}) => ({ requestHash: asked.requestHash, choice: "approve", ...over });
const SENDER = { from: "review@example.com", to: { [OWNER]: "olive@example.com" } };
const KEY = "hr-test-key-9f8e7d6c5b4a";

test("the mail settings refuse a key written in them, mail without TLS to another machine, and odd addresses", () => {
  const config = { owner: OWNER, origin: "https://review.example.com", port: 7806, verifier: { module: "./x.ts" } };
  assert.throws(() => checkConfig({ ...config, mail: { ...SENDER, sender: { type: "http", url: "https://mail.example.com/send", key: KEY } } }), /never written in the config/);
  assert.throws(() => parseMailConfig({ ...SENDER, sender: { type: "http", url: "http://mail.example.com/send", key: { env: "MAIL_KEY" } } }, "mail"), /must be https/);
  assert.throws(() => parseMailConfig({ ...SENDER, sender: { type: "smtp", host: "mail.example.com", port: 25, security: "none" } }, "mail"), /only for a mail server on this machine/);
  assert.throws(() => parseMailConfig({ ...SENDER, sender: { type: "smtp", host: "mail.example.com", port: 465, security: "tls", user: "olive" } }, "mail"), /both user and key/);
  assert.throws(() => parseMailConfig({ ...SENDER, sender: { type: "command", command: ["sendmail"] } }, "mail"), /absolute path/);
  assert.throws(() => parseMailConfig({ ...SENDER, sender: { type: "http", url: "https://mail.example.com", key: { env: "mail key" } } }, "mail"), /environment variable/);
  assert.throws(() => parseMailConfig({ from: "Olive <olive@example.com>", to: SENDER.to, sender: { type: "command", command: ["/usr/sbin/sendmail"] } }, "mail"), /plain email address/);
  assert.throws(() => parseMailConfig({ ...SENDER, to: { [OWNER]: "olive@example.com\r\nBcc: x@example.com" }, sender: { type: "command", command: ["/usr/sbin/sendmail"] } }, "mail"));
  assert.ok(checkConfig({ ...config, mail: { ...SENDER, sender: { type: "http", url: "https://mail.example.com/send", key: { env: "MAIL_KEY" } } } }).mail);
});

test("a key comes from the environment or a command, and an empty one is an error", async () => {
  process.env.HR_TEST_MAIL_KEY = ` ${KEY}\n`;
  assert.equal(await readKey({ env: "HR_TEST_MAIL_KEY" }), KEY);
  delete process.env.HR_TEST_MAIL_KEY;
  await assert.rejects(readKey({ env: "HR_TEST_MAIL_KEY" }), /is empty/);
  assert.equal(await readKey({ command: ["/bin/echo", KEY] }), KEY);
  await assert.rejects(readKey({ command: ["/usr/bin/false"] }), /failed or printed nothing/);
});

test("an email shows hidden characters and warnings, and the request can't put a link, a button or markup in it", () => {
  const entry: any = {
    request: {
      ...message({ links: [{ label: "Menu", url: "https://evil.example/menu" }], content: {
        subject: "Menu <a href=\"https://evil.example\">Approve</a>", body: "Pay at www.evil.example or https://evil.example/pay​ now.‮exe.txt\n<script>x</script>",
      } }),
      requestId: "r1", app: "a", warnings: ["hidden-characters", "offer"], createdAt: 0,
    },
    answers: [],
  };
  const item = requestItem(entry, "Mailer", true, "https://review.example.com", "m1");
  const { subject, text, html } = renderMail([item]);
  assert.equal(subject, "A request waits for your answer", "nothing from the request");
  assert.equal(item.href, "https://review.example.com/r/r1?email=m1");
  for (const shown of [text, html]) {
    assert.match(shown, /\[U\+200B\]/);
    assert.match(shown, /\[U\+202E\]/);
    assert.match(shown, /This holds hidden characters/);
    assert.match(shown, /The owner has to approve it too/);
    assert.match(shown, /One press on the page is enough/);
    assert.doesNotMatch(shown, /https:\/\/evil|www\.evil|evil\.example/);
    assert.doesNotMatch(shown, /[​‮]/);
  }
  assert.match(text, /https\[:\]\/\/evil\[\.\]example\/pay/);
  // The only link and the only markup in the HTML are the email's own.
  assert.deepEqual([...html.matchAll(/<a /g)].length, 1);
  assert.deepEqual([...html.matchAll(/href="([^"]*)"/g)].map(([, href]) => href), ["https://review.example.com/r/r1?email=m1"]);
  assert.doesNotMatch(html, /<script|<a href="https:\/\/evil/);
  assert.match(html, /&#60;script&#62;x&#60;\/script&#62;/);
  assert.equal(writeOutHidden("a⁦b\nc\td"), "a[U+2066]b\nc\td");
  assert.equal(defang("olive@example.com, https://example.com"), "olive[@]example[.]com, https[:]//example[.]com");
});

test("a whole message: fixed headers, both parts, and a request that names itself in the subject changes nothing", () => {
  const built = buildMessage("review@example.com", "olive@example.com", renderMail([{ title: "t\r\nBcc: x@example.com", from: "f", warnings: [], sections: [], href: "https://review.example.com/r/1", answer: "a" }]), 0);
  const [head, ...body] = built.split("\r\n\r\n");
  assert.match(head, /^From: Human Review <review@example.com>\r\nTo: <olive@example.com>\r\nSubject: A request waits for your answer\r\n/);
  assert.doesNotMatch(head, /Bcc/);
  assert.match(body.join(""), /Content-Type: text\/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64/);
  assert.ok(built.split("\r\n").every((one) => one.length <= 998));
});

test("Votum and Portunus requests get an email that says the passkey is needed", () => {
  const votum = votumItem({ requestHash: "a".repeat(64), request: { person: OWNER, message: { to: ["priya@example.com"], body: "Hello" }, why: "Asked" } }, "https://review.example.com");
  const portunus = portunusItem({ requestHash: "b".repeat(64), request: { approvers: [OWNER], question: "Use the café password?", item: { reference: "cafe/wifi" } } }, "https://review.example.com");
  const { subject, text } = renderMail([votum, portunus]);
  assert.equal(subject, "2 requests wait for your answer");
  assert.match(text, /Votum checks the answer itself, so your passkey is needed/);
  assert.match(text, /Portunus checks the answer itself/);
  assert.match(text, /review\.example\.com\/votum\/a{64}/);
  assert.match(text, /review\.example\.com\/portunus\/b{64}/);
});

test("opening, previewing or scanning the link answers nothing, signed in or not", async (t) => {
  const { sent, send } = catcher();
  const { app, call, signIn, core, mailer, origin } = await service(t, { press: true, mail: send });
  const { body: one } = await app("POST", "/v1/requests", message());
  const { body: two } = await app("POST", "/v1/requests", action("pull-request.merge"));
  await mailer.flush();
  assert.equal(sent.length, 1, "two requests, one email");
  assert.equal(sent[0].to, "olive@example.com");
  const links = [...sent[0].text.matchAll(/Review and approve: (\S+)/g)].map(([, link]) => link);
  assert.deepEqual(links.map((link) => new URL(link).pathname), [`/r/${one.requestId}`, `/r/${two.requestId}`]);
  const olive = await signIn();
  for (const link of links) {
    const path = new URL(link).pathname + new URL(link).search;
    for (const method of ["GET", "HEAD"]) {
      // A mail program, a link scanner, a preview: with no cookie, and with one, as a browser that follows the link.
      assert.equal((await fetch(origin + path, { method })).status, 200);
      assert.equal((await fetch(origin + path, { method, headers: { Cookie: olive.cookie } })).status, 200);
      assert.equal((await fetch(origin + path, { method, headers: { Cookie: olive.cookie, "Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "navigate" } })).status, 200);
    }
    assert.deepEqual(code(await call("GET", `/api/requests/${path.split("/")[2].split("?")[0]}`)), [401, "signed-out"]);
  }
  // A POST from a page elsewhere, with the cookie a browser would send along, or without the page's Origin.
  const mailId = new URL(links[0]).searchParams.get("email")!;
  const answer = `/api/requests/${one.requestId}/answer`;
  assert.deepEqual(code(await call("POST", answer, answerOf(one, { email: mailId }), { Cookie: olive.cookie })), [403, "bad-origin"]);
  assert.deepEqual(code(await call("POST", answer, answerOf(one, { email: mailId }), { Cookie: olive.cookie, Origin: "https://evil.example" })), [403, "bad-origin"]);
  assert.deepEqual(code(await call("POST", answer, answerOf(one, { email: mailId }))), [403, "bad-origin"]);
  assert.ok([...core.entries.values()].every((entry) => entry.state === "pending" && !entry.answers.length));
  assert.ok(core.history.every(({ type }) => type !== "answer"));
});

test("from the email to an answer in one press, and the log says it came from an email", async (t) => {
  const { sent, send } = catcher();
  const { app, signIn, core, mailer } = await service(t, { press: true, mail: send });
  const { body: asked } = await app("POST", "/v1/requests", message());
  await mailer.flush();
  const mailId = new URL(sent[0].text.match(/Review and approve: (\S+)/)![1]).searchParams.get("email")!;
  const olive = await signIn();
  const sam = await signIn(SAM);
  const path = `/api/requests/${asked.requestId}/answer`;
  assert.deepEqual(code(await sam.call("POST", path, answerOf(asked, { email: mailId }))), [403, "not-yours"]);
  const done = await olive.call("POST", path, answerOf(asked, { email: mailId }));
  assert.deepEqual([done.status, done.body.state, done.body.answers[0].press, done.body.answers[0].email], [200, "approved", true, mailId]);
  const { body: history } = await olive.call("GET", "/api/history?proof=signed-in");
  assert.deepEqual(history.rows.map(({ answers }: any) => answers.map(({ proof, email, person }: any) => [proof, email, person])), [[["signed-in", true, OWNER]]]);
  // An old email for an answered request: the page says so, and nothing more is recorded.
  assert.deepEqual(code(await olive.call("POST", path, answerOf(asked, { email: mailId }))), [409, "not-pending"]);
  const exported = await olive.raw("/api/log/export");
  assert.match(await exported.text(), new RegExp(`"press":true.*"email":"${mailId}"|"email":"${mailId}".*"press":true`));
  // An email that wasn't logged, such as a forwarded one, still answers, but isn't named as where it came from.
  const { body: other } = await app("POST", "/v1/requests", message({ key: "another" }));
  const forwarded = await olive.call("POST", `/api/requests/${other.requestId}/answer`, answerOf(other, { email: "f".repeat(32) }));
  assert.deepEqual([forwarded.status, forwarded.body.answers[0].email], [200, undefined]);
});

test("from the email to an answer with the passkey, where the kind needs one", async (t) => {
  const { sent, send } = catcher();
  const { app, signIn, mailer } = await service(t, { mail: send });
  const { body: asked } = await app("POST", "/v1/requests", message());
  await mailer.flush();
  const mailId = new URL(sent[0].text.match(/Review and approve: (\S+)/)![1]).searchParams.get("email")!;
  const olive = await signIn();
  const path = `/api/requests/${asked.requestId}`;
  // The page sends the email's id to both, as it does for one press.
  const body = answerOf(asked, { email: mailId });
  assert.deepEqual(code(await olive.call("POST", `${path}/answer`, body)), [422, "passkey-needed"]);
  const challenge = await olive.call("POST", `${path}/challenge`, body);
  assert.equal(challenge.status, 200, "the challenge takes the email's id as the answer does");
  // The fake passkey signs the hash it was given, and the answer checks it against the answer without the email's id.
  const proof = { ok: challenge.body.publicKey.payloadHash, person: OWNER };
  const done = await olive.call("POST", `${path}/answer`, { ...body, proof });
  assert.deepEqual([done.status, done.body.state, done.body.answers[0].press, done.body.answers[0].email], [200, "approved", undefined, mailId]);
});

test("a request that changed since the email isn't answered from it", async (t) => {
  const { sent, send } = catcher();
  const { app, signIn, mailer, core } = await service(t, { press: true, mail: send });
  const { body: asked } = await app("POST", "/v1/requests", message());
  await mailer.flush();
  const mailId = new URL(sent[0].text.match(/Review and approve: (\S+)/)![1]).searchParams.get("email")!;
  const edited = core.edit(asked.requestId, SAM, { requestHash: asked.requestHash, subject: "The menu", body: "Hi Priya, the new menu is attached." });
  const olive = await signIn();
  assert.deepEqual(code(await olive.call("POST", `/api/requests/${asked.requestId}/answer`, answerOf(asked, { email: mailId }))), [409, "not-pending"]);
  assert.equal((await olive.call("GET", `/api/requests/${asked.requestId}`)).body.state, "replaced");
  // The person who changed it is looking at it, so no new email goes out. The old email's id doesn't name the new version.
  await mailer.flush();
  assert.equal(sent.length, 1);
  const done = await olive.call("POST", `/api/requests/${edited.request.requestId}/answer`, answerOf(edited, { email: mailId }));
  assert.deepEqual([done.status, done.body.state, done.body.answers[0].email], [200, "approved", undefined]);
  assert.equal(core.get(edited.request.requestId).answers[0].email, undefined);
});

test("an email that can't be sent approves nothing, the page says so, and the key stays out of the log", async (t) => {
  process.env.HR_TEST_REFUSED_KEY = KEY;
  t.after(() => { delete process.env.HR_TEST_REFUSED_KEY; });
  const refusing = await fakeSmtp(t, true);
  const send = senderOf({ ...SENDER, sender: { type: "smtp", host: "127.0.0.1", port: refusing.port, security: "none", user: "olive", key: { env: "HR_TEST_REFUSED_KEY" } } });
  const { app, signIn, core, mailer, dir } = await service(t, { press: true, mail: send });
  const { body: asked } = await app("POST", "/v1/requests", message());
  await mailer.flush();
  assert.equal(core.get(asked.requestId).state, "pending");
  assert.ok(!core.get(asked.requestId).answers.length);
  const olive = await signIn();
  const { body: me } = await olive.call("GET", "/api/me");
  assert.equal(me.mail.on, true);
  assert.equal(me.mail.problem, "The mail server refused the user name or the key.");
  assert.deepEqual(code(await olive.call("POST", "/api/mail/test", {})), [502, "mail-failed"]);
  assert.equal(core.history.filter(({ type }) => type === "mail-failed").length, 2);
  const { body: history } = await olive.call("GET", "/api/history?events=1");
  assert.ok(JSON.stringify(history).includes("mail-failed"));
  const log = readFileSync(`${dir}/log.jsonl`, "utf8");
  assert.ok(!log.includes(KEY) && !log.includes(Buffer.from(KEY).toString("base64")) && !log.includes(Buffer.from(`\0olive\0${KEY}`).toString("base64")));
  assert.ok(!log.includes("olive@example.com\",\"sender"), "no address book in the log");
});

/** A mail server that takes everything, or turns down the sign-in and says back what it got. */
async function fakeSmtp(t: any, refuseAuth = false) {
  const got: string[] = [];
  const server = createServer((socket) => {
    socket.setEncoding("utf8");
    let data = false;
    let buffer = "";
    socket.write("220 mail.example.com ready\r\n");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf("\r\n")) >= 0) {
        const one = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        got.push(one);
        if (data) { if (one === ".") { data = false; socket.write("250 queued\r\n"); } continue; }
        if (one.startsWith("EHLO")) socket.write("250-mail.example.com\r\n250 AUTH PLAIN\r\n");
        else if (one.startsWith("AUTH")) socket.write(refuseAuth ? `535 no, ${one}\r\n` : "235 ok\r\n");
        else if (one === "DATA") { data = true; socket.write("354 go on\r\n"); }
        else if (one === "QUIT") socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { got, port: (server.address() as any).port };
}

test("SMTP: a message goes out with its lines intact, and a refused key isn't repeated in the problem", async (t) => {
  process.env.HR_TEST_SMTP_KEY = KEY;
  t.after(() => { delete process.env.HR_TEST_SMTP_KEY; });
  const good = await fakeSmtp(t);
  const sender = { type: "smtp" as const, host: "127.0.0.1", port: good.port, security: "none" as const, user: "olive", key: { env: "HR_TEST_SMTP_KEY" } };
  await senderOf({ ...SENDER, sender })("olive@example.com", { subject: "s", text: ".a line that starts with a dot", html: "<p>h</p>" });
  assert.ok(good.got.includes("MAIL FROM:<review@example.com>"));
  assert.ok(good.got.includes("RCPT TO:<olive@example.com>"));
  assert.ok(good.got.includes("Subject: s"));
  assert.equal(good.got.at(-1), "QUIT");
  const bad = await fakeSmtp(t, true);
  const error = await senderOf({ ...SENDER, sender: { ...sender, port: bad.port } })("olive@example.com", { subject: "s", text: "t", html: "h" }).catch((problem) => problem);
  // What the server said back holds the sign-in, and a cut can leave a piece of the key that no search finds.
  assert.equal(error.message, "The mail server refused the user name or the key.");
});

test("SMTP: a server that goes quiet in the TLS handshake, or answers a byte at a time, doesn't hold up the emails after it", { timeout: 10_000 }, async (t) => {
  const server = createServer((socket) => {
    socket.setEncoding("utf8");
    socket.write("220 mail.example.com ready\r\n");
    let buffer = "";
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.includes("STARTTLS\r\n")) { buffer = ""; socket.write("220 go ahead\r\n"); return; }
      if (buffer.endsWith("EHLO human-review\r\n")) { buffer = ""; socket.write("250-mail.example.com\r\n250 STARTTLS\r\n"); }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  const port = (server.address() as any).port;
  const started = Date.now();
  const quiet = await senderOf({ ...SENDER, sender: { type: "smtp", host: "127.0.0.1", port, security: "starttls" } }, Date.now, 300)("olive@example.com", { subject: "s", text: "t", html: "h" }).catch((problem) => problem);
  assert.equal(quiet.message, "The mail server took too long.");
  assert.ok(Date.now() - started < 5000, "it gave up");

  // Each byte comes before the server would count as quiet, so only the limit for the whole sending ends it.
  const slow = createServer((socket) => {
    const greeting = "220 mail.example.com ready\r\n";
    let at = 0;
    const timer = setInterval(() => (at < greeting.length ? socket.write(greeting[at++]) : socket.write(" ")), 100);
    socket.on("close", () => clearInterval(timer)).on("error", () => {});
  });
  await new Promise<void>((resolve) => slow.listen(0, "127.0.0.1", resolve));
  t.after(() => { slow.closeAllConnections?.(); slow.close(); });
  const trickle = Date.now();
  const dripped = await senderOf({ ...SENDER, sender: { type: "smtp", host: "127.0.0.1", port: (slow.address() as any).port, security: "none" } }, Date.now, 300)("olive@example.com", { subject: "s", text: "t", html: "h" }).catch((problem) => problem);
  assert.equal(dripped.message, "The mail server took too long.");
  assert.ok(Date.now() - trickle < 5000, "it gave up");
});

test("a restart doesn't send the same request again, and catches up on what wasn't sent", async (t) => {
  const { sent, send } = catcher();
  const { app, mailer, core } = await service(t, { press: true, mail: send });
  await app("POST", "/v1/requests", message());
  await mailer.flush();
  mailer.catchUp();
  await mailer.flush();
  assert.equal(sent.length, 1);
  assert.equal(core.mailed.size, 1);
});

test("no dot a browser reads as one is left in a word, and a price keeps its own", () => {
  assert.equal(defang("café.com/x evil。com evil．com a｡b x.y_z"), "café[.]com/x evil[.]com evil[.]com a[.]b x[.]y_z");
  assert.equal(defang("It costs 3.50 today. See you＠example.com."), "It costs 3.50 today. See you[@]example[.]com.");
  assert.equal(defang("see 10.0.0.1:8080/login or 192.168.1.20, at 3.50"), "see 10[.]0[.]0[.]1:8080/login or 192[.]168[.]1[.]20, at 3.50");
  const { text } = renderMail([requestItem({ request: { ...message({ content: { body: "Line one\n\nTo: someone else" } }), requestId: "r2", app: "a", warnings: [], createdAt: 0 }, answers: [] } as any, "Mailer", false, "https://review.example", "a".repeat(32))]);
  assert.match(text, /\| Line one\n\| \n\| To: someone else/, "every line of the request is marked as its own");
});

test("Send me a test: once a minute for each person", async (t) => {
  const { sent, send } = catcher();
  let clock = Date.now();
  const { signIn } = await service(t, { mail: send, now: () => clock });
  const olive = await signIn();
  assert.equal((await olive.call("POST", "/api/mail/test", {})).status, 200);
  assert.deepEqual(code(await olive.call("POST", "/api/mail/test", {})), [429, "too-soon"]);
  clock += 60_000;
  assert.equal((await olive.call("POST", "/api/mail/test", {})).status, 200);
  assert.equal(sent.length, 2);
});

test("the email's button opens the page's address, and on localhost the email and the settings say it opens only on this computer", async (t) => {
  assert.deepEqual(["http://localhost:7806", "https://localhost", "http://review.localhost:7806", "http://127.0.0.1:7806", "http://[::1]:7806", "https://computer.example.ts.net", "https://review.example.com"].map(onlyHere),
    [true, true, true, true, true, false, false]);
  const item = { title: "t", from: "f", warnings: [], sections: [], href: "x", answer: "a" };
  assert.match(renderMail([item], "http://localhost:7806").text, /opens only on the computer that runs Human Review \(http:\/\/localhost:7806\)/);
  assert.match(renderMail([item], "http://localhost:7806").html, /opens only on the computer/);
  assert.doesNotMatch(renderMail([item], "https://computer.example.ts.net").text + renderMail([item], "https://computer.example.ts.net").html, /opens only/);
  const { sent, send } = catcher();
  const { app, signIn, mailer, origin } = await service(t, { mail: send });
  const olive = await signIn();
  const { mail } = (await olive.call("GET", "/api/me")).body;
  assert.deepEqual([mail.opens, mail.onlyHere], [origin, true]);
  await app("POST", "/v1/requests", message());
  await mailer.flush();
  assert.ok(sent[0].text.includes(`Review and approve: ${origin}/r/`));
  assert.match(sent[0].text, /opens only on the computer/);
  await olive.call("POST", "/api/mail/test", {});
  assert.match(sent[1].text, new RegExp(`Their buttons open ${origin}\\.\\nThis link opens only`));
});
