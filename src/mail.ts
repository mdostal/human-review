import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { isAbsolute } from "node:path";
import { connect as plainConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { HIDDEN, type Ask } from "./content.ts";
import { approversOf, type Engine, type Entry, type Mail } from "./engine.ts";
import { Refusal, invalid } from "./errors.ts";
import { integer, line, list, object, oneOf, optional } from "./validate.ts";
import type { PortunusRequest } from "./portunus.ts";
import type { VotumRequest } from "./votum.ts";

/** Where a sending key comes from. It is read each time an email goes out, and is never written anywhere. */
export type KeySource = { env: string } | { command: string[] };
export type Sender =
  | { type: "smtp"; host: string; port: number; security: "tls" | "starttls" | "none"; user?: string; key?: KeySource }
  | { type: "http"; url: string; key: KeySource }
  | { type: "command"; command: string[] };
export type MailConfig = {
  from: string;
  /** Who gets email, at which address. Nobody else does. */
  to: Record<string, string>;
  sender: Sender;
  /** How long to wait for more requests, so that several come as one email. */
  waitSeconds?: number;
};

const ADDRESS = /^[^\s<>()@",;:\\[\]]{1,64}@[a-z0-9.-]{1,253}$/i;
const address = (value: unknown, name: string) => {
  const result = line(320)(value, name);
  if (!ADDRESS.test(result)) throw invalid(`${name} must be a plain email address, such as olive@example.com.`);
  return result;
};
const absoluteCommand = (value: unknown, name: string) => {
  const result = list(line(1000), 20, 1)(value, name);
  if (!isAbsolute(result[0])) throw invalid(`${name} must start with an absolute path.`);
  return result;
};
const keySource = (value: unknown, name: string): KeySource => {
  if (value && typeof value === "object" && "env" in value) {
    const { env } = object({ env: line(100) })(value, name);
    if (!/^[A-Z_][A-Z0-9_]*$/.test(env)) throw invalid(`${name}.env must be the name of an environment variable.`);
    return { env };
  }
  if (value && typeof value === "object" && "command" in value) return object({ command: absoluteCommand })(value, name);
  throw invalid(`${name} must be { "env": "NAME" } or { "command": ["/absolute/path", ...] }. A key is never written in the config.`);
};
const parseSender = (value: unknown, name: string): Sender => {
  const type = (value as { type?: unknown } | null)?.type;
  if (type === "smtp") {
    const sender = object({
      type: oneOf("smtp"), host: line(253), port: integer(1, 65535), security: oneOf("tls", "starttls", "none"), user: optional(line(320)), key: optional(keySource),
    })(value, name) as Sender & { type: "smtp" };
    if (sender.security === "none" && !["localhost", "127.0.0.1", "::1"].includes(sender.host)) {
      throw invalid(`${name}.security can be none only for a mail server on this machine.`);
    }
    if (!sender.user !== !sender.key) throw invalid(`${name} needs both user and key, or neither.`);
    return sender;
  }
  if (type === "http") {
    const sender = object({ type: oneOf("http"), url: line(1000), key: keySource })(value, name) as Sender & { type: "http" };
    if (new URL(sender.url).protocol !== "https:") throw invalid(`${name}.url must be https.`);
    return sender;
  }
  if (type === "command") return object({ type: oneOf("command"), command: absoluteCommand })(value, name) as Sender;
  throw invalid(`${name}.type must be smtp, http or command.`);
};
const people = (value: unknown, name: string) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid(`${name} must map each person to an address.`);
  const entries = Object.entries(value);
  if (!entries.length || entries.length > 100) throw invalid(`${name} must name between 1 and 100 people.`);
  return Object.fromEntries(entries.map(([person, to]) => [line(200)(person, `${name} key`), address(to, `${name}.${person}`)]));
};
export const parseMailConfig = object<MailConfig>({ from: address, to: people, sender: parseSender, waitSeconds: optional(integer(0, 3600)) });

const KEY_TIMEOUT = 15_000;
const SEND_TIMEOUT = 30_000;

/** Reads the key when it is needed. A command gets no environment but PATH and HOME. */
export function readKey(source: KeySource): Promise<string> {
  if ("env" in source) {
    const key = process.env[source.env]?.trim();
    return key ? Promise.resolve(key) : Promise.reject(new Error(`The environment variable ${source.env} is empty.`));
  }
  const [file, ...args] = source.command;
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: KEY_TIMEOUT, maxBuffer: 64 * 1024, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" } }, (error, stdout) => {
      const key = stdout?.trim();
      if (error || !key) reject(new Error("The key command failed or printed nothing."));
      else resolve(key);
    });
  });
}

/** A key never appears in a problem that is shown or logged, nor in pieces of it. */
/** Without the key and without any address: what a mail server says is shown to everyone who can sign in. */
const scrub = (message: string, key?: string, user?: string) => {
  const shown = key ? [key, Buffer.from(key).toString("base64"), Buffer.from(`\0${user ?? ""}\0${key}`).toString("base64")] : [];
  return shown.reduce((text, secret) => text.split(secret).join("[key]"), message).replace(/[^\s<>"'()\[\]]+@[^\s<>"'()\[\]]+/g, "[address]");
};

// ---- what the email says

const WARNINGS: Record<string, string> = {
  unanswered: "Your last message in this conversation has no answer yet.",
  offer: "This looks like an offer or names an amount of money. The owner has to approve it too.",
  placeholder: "This may hold a placeholder that nobody filled in.",
  "hidden-characters": "This holds hidden characters. They are written out below.",
  "failed-check": "The app's own check failed. See below.",
};

/** One request in an email: plain lines that the email shows exactly, and where its button goes. */
export type MailItem = { title: string; from: string; warnings: string[]; sections: { label: string; text: string }[]; href: string; answer: string };

/** Hidden characters become [U+200B], as on the page. */
export const writeOutHidden = (text: string) => text.replace(new RegExp(HIDDEN.source, "gu"), (letter) =>
  letter === "\n" || letter === "\t" ? letter : `[U+${letter.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`);
/**
 * Nothing the request says can become a link: no mail program finds a web address or a domain in it.
 * The page shows the text as written. The email says so.
 */
export const defang = (text: string) => text
  .replace(/:\/\//g, "[:]//")
  // Every dot inside a word, also the ones a browser reads as a dot. Only a number like 3.50 keeps its own.
  .replace(/(?<=\S)[.\u2024\u3002\uFE52\uFF0E\uFF61](?=\S)/gu, (dot, at: number, all: string) => (dot === "." && /\d/.test(all[at - 1]) && /\d/.test(all[at + 1]) ? dot : "[.]"))
  // An address such as 10.0.0.1 is a link to some mail programs, so only a number with one dot keeps it.
  .replace(/\d+(?:\.\d+){2,}/g, (run) => run.replace(/\./g, "[.]"))
  .replace(/[@\uFE6B\uFF20]/g, "[@]");
const shown = (text: string) => defang(writeOutHidden(text));
const escape = (text: string) => text.replace(/[&<>"']/g, (letter) => `&#${letter.charCodeAt(0)};`);

export function requestItem(entry: Entry, app: string, press: boolean, origin: string, mailId: string): MailItem {
  const ask: Ask = entry.request;
  const content = ask.content;
  const sections: MailItem["sections"] = [];
  if (content.type === "message") {
    sections.push({ label: "To", text: content.to.join(", ") }, { label: "From account", text: `${content.account} (${content.channel})` });
    if (content.subject) sections.push({ label: "Subject", text: content.subject });
    sections.push({ label: "Message", text: content.body });
    if (content.attachments?.length) sections.push({ label: "Attachments", text: content.attachments.map(({ name }) => name).join("\n") });
  } else if (content.type === "action") {
    sections.push({ label: "Action", text: content.title }, { label: "On", text: content.revision ? `${content.target} at ${content.revision}` : content.target });
    if (content.text) sections.push({ label: "Text", text: content.text });
    for (const change of content.changes ?? []) sections.push({ label: `Changes in ${change.previousFile ? `${change.previousFile} → ` : ""}${change.file}`, text: change.patch });
  } else {
    sections.push({ label: "Title", text: content.title }, ...content.fields.map(({ label, value }) => ({ label, text: value })));
  }
  sections.push({ label: "Why", text: ask.why });
  if (ask.ifRefused) sections.push({ label: "If you refuse", text: ask.ifRefused });
  const failed = ask.checks?.filter(({ passed }) => !passed) ?? [];
  if (failed.length) sections.push({ label: "Failed checks", text: failed.map(({ name, note }) => (note ? `${name}: ${note}` : name)).join("\n") });
  if (ask.links?.length) sections.push({ label: "Links (open them from the page)", text: ask.links.map(({ label, url }) => `${label}: ${url}`).join("\n") });
  return {
    title: content.type === "message" ? `Send a message to ${content.to.join(", ")}` : content.title, from: `${app} · ${ask.kind}`,
    warnings: entry.request.warnings.map((warning) => WARNINGS[warning]), sections,
    href: `${origin}/r/${entry.request.requestId}?email=${mailId}`,
    answer: press ? "One press on the page is enough in a browser where you are signed in." : "Your passkey is needed for this answer.",
  };
}

const theirs = (name: string, item: VotumRequest | PortunusRequest, href: string, sections: MailItem["sections"]): MailItem => ({
  title: `A request from ${name}`, from: name, warnings: item.problem ? [`It can't be answered here: ${item.problem}`] : [],
  sections, href, answer: `${name} checks the answer itself, so your passkey is needed.`,
});
export const votumItem = (item: VotumRequest, origin: string) => theirs("Votum", item, `${origin}/votum/${item.requestHash}`, [
  ...item.request.message ? [{ label: "To", text: [item.request.message.to].flat().join(", ") }, { label: "Message", text: String(item.request.message.body ?? "") }] : [],
  ...item.request.comment ? [{ label: "Comment", text: String(item.request.comment.body ?? "") }] : [],
  ...item.request.why ? [{ label: "Why", text: String(item.request.why) }] : [],
].filter(({ text }) => text));
export const portunusItem = (item: PortunusRequest, origin: string) => theirs("Portunus", item, `${origin}/portunus/${item.requestHash}`, [
  ...item.request.question ? [{ label: "Question", text: String(item.request.question) }] : [],
  ...item.request.item?.reference ? [{ label: "For", text: String(item.request.item.reference) }] : [],
]);

const DEFANG_NOTE = "Web addresses and domains are written with [.] and [:] so that no mail program turns them into links. The page shows them as written.";
const FOOTER = "Opening this email or its link answers nothing. Only a press on the page does.";

/** Whether the page's address opens only on the computer that runs it, such as http://localhost:7806. Then so does every link in an email. */
export function onlyHere(origin: string) {
  const host = new URL(origin).hostname;
  return host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || /^127\./.test(host);
}
const onlyHereNote = (origin: string) => `This link opens only on the computer that runs Human Review (${origin}), not on a phone or another computer.`;

/** The subject says nothing about the requests, so a glance at the inbox gives nothing away and nobody can write it. */
export function renderMail(items: MailItem[], origin?: string): { subject: string; text: string; html: string } {
  const here = origin && onlyHere(origin) ? [onlyHereNote(origin)] : [];
  const subject = items.length === 1 ? "A request waits for your answer" : `${items.length} requests wait for your answer`;
  const text = [
    ...items.flatMap((item, index) => [
      `${items.length > 1 ? `${index + 1}. ` : ""}${shown(item.title)}`, shown(item.from), "",
      ...item.warnings.map((warning) => `Warning: ${shown(warning)}`), ...(item.warnings.length ? [""] : []),
      // Each line of the request is marked, so that it can't pass for the email's own words.
      ...item.sections.flatMap(({ label, text }) => [`${shown(label)}:`, ...shown(text).split("\n").map((line) => `| ${line}`), ""]),
      item.answer, `Review and approve: ${item.href}`, "", "----", "",
    ]),
    ...here, DEFANG_NOTE, FOOTER,
  ].join("\n");
  const block = (text: string) => `<div style="white-space:pre-wrap;font-family:ui-monospace,Menlo,Consolas,monospace;border-left:3px solid #ccc;padding:4px 8px;margin:4px 0 12px">${escape(shown(text))}</div>`;
  const html = `<!doctype html><html><body style="font-family:system-ui,sans-serif;line-height:1.4;max-width:46em">${items.map((item) => `
<section style="margin-bottom:28px">
<h2 style="font-size:1.2em;margin:0">${escape(shown(item.title))}</h2>
<p style="color:#555;margin:2px 0 12px">${escape(shown(item.from))}</p>
${item.warnings.map((warning) => `<p style="background:#fff3cd;border:1px solid #c9a227;padding:6px 8px;margin:6px 0"><strong>Warning:</strong> ${escape(shown(warning))}</p>`).join("\n")}
${item.sections.map(({ label, text }) => `<p style="margin:8px 0 0"><strong>${escape(shown(label))}</strong></p>${block(text)}`).join("\n")}
<p style="margin:12px 0 6px">${escape(item.answer)}</p>
<p><a href="${escape(item.href)}" style="display:inline-block;background:#1f4f99;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">Review and approve</a></p>
</section>`).join("\n<hr>\n")}
${here.map((note) => `<p><strong>${escape(note)}</strong></p>`).join("")}
<p style="color:#555;font-size:.9em">${escape(DEFANG_NOTE)}<br>${escape(FOOTER)}</p>
</body></html>`;
  return { subject, text, html };
}

const base64Lines = (text: string) => Buffer.from(text).toString("base64").replace(/.{76}/g, "$&\r\n");

/** An RFC 5322 message, in text and HTML. Every header is written here, none comes from a request. */
export function buildMessage(from: string, to: string, mail: { subject: string; text: string; html: string }, at: number): string {
  const boundary = `hr-${randomBytes(12).toString("hex")}`;
  return [
    `From: Human Review <${from}>`, `To: <${to}>`, `Subject: ${mail.subject}`, `Date: ${new Date(at).toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${randomBytes(12).toString("hex")}@${from.split("@")[1]}>`, "Auto-Submitted: auto-generated", "MIME-Version: 1.0",
    `Content-Type: multipart/alternative; boundary="${boundary}"`, "",
    `--${boundary}`, "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", base64Lines(mail.text),
    `--${boundary}`, "Content-Type: text/html; charset=utf-8", "Content-Transfer-Encoding: base64", "", base64Lines(mail.html),
    `--${boundary}--`, "",
  ].join("\r\n");
}

// ---- how it goes out

export type Send = (to: string, mail: { subject: string; text: string; html: string }) => Promise<void>;

/** `timeout` is how long a mail server may stay quiet; the tests make it short. */
export function senderOf(config: MailConfig, now: () => number = Date.now, timeout = SEND_TIMEOUT): Send {
  const { sender, from } = config;
  return async (to, mail) => {
    const key = "key" in sender && sender.key ? await readKey(sender.key) : undefined;
    try {
      if (sender.type === "http") {
        const response = await fetch(sender.url, {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(SEND_TIMEOUT),
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify({ from: `Human Review <${from}>`, to: [to], subject: mail.subject, text: mail.text, html: mail.html }),
        });
        if (!response.ok) throw new Error(`The mail service answered ${response.status}.`);
      } else if (sender.type === "command") {
        await sendByCommand(sender.command, buildMessage(from, to, mail, now()));
      } else {
        await sendBySmtp(sender, key, from, to, buildMessage(from, to, mail, now()), timeout);
      }
    } catch (error) {
      throw new Error(scrub((error as Error).message, key, sender.type === "smtp" ? sender.user : undefined));
    }
  };
}

function sendByCommand([file, ...args]: string[], message: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: ["pipe", "ignore", "ignore"], timeout: SEND_TIMEOUT, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" } });
    child.once("error", () => reject(new Error("The mail command could not be started.")));
    child.once("close", (code) => (code === 0 ? resolve() : reject(new Error(`The mail command ended with ${code ?? "a signal"}.`))));
    child.stdin.on("error", () => {});
    child.stdin.end(message);
  });
}

/** Just enough SMTP: EHLO, STARTTLS, AUTH PLAIN, one recipient. A key goes only over TLS, or to this machine. */
async function sendBySmtp(sender: Sender & { type: "smtp" }, key: string | undefined, from: string, to: string, message: string, timeout: number): Promise<void> {
  let socket: Socket = sender.security === "tls"
    ? tlsConnect({ host: sender.host, port: sender.port, servername: sender.host })
    : plainConnect({ host: sender.host, port: sender.port });
  socket.setTimeout(timeout);
  let buffer = "";
  let waiting: ((reply: { code: number; text: string }) => void) | null = null;
  let failed: Error | null = null;
  let fail: (error: Error) => void = () => {};
  const listen = (on: Socket) => {
    on.setEncoding("utf8");
    on.on("data", (chunk: string) => {
      buffer += chunk;
      // A reply ends with a line whose code is followed by a space.
      const end = buffer.match(/(?:^|\r\n)(\d{3}) [^\r\n]*\r\n/);
      if (end && waiting) {
        const text = buffer.slice(0, end.index! + end[0].length);
        buffer = buffer.slice(text.length);
        const take = waiting;
        waiting = null;
        take({ code: Number(end[1]), text: text.trim().slice(0, 300) });
      }
    });
    on.on("error", (error) => fail(error));
    on.on("timeout", () => fail(new Error("The mail server took too long.")));
  };
  listen(socket);
  const reply = (expect: number) => new Promise<void>((resolve, reject) => {
    if (failed) return reject(failed);
    fail = (error) => { failed = error; reject(error); };
    waiting = ({ code, text }) => (Math.floor(code / 100) === Math.floor(expect / 100) ? resolve() : reject(new Error(`The mail server said: ${text}`)));
    socket.emit("data", "");
  });
  const say = (command: string, expect: number) => { socket.write(`${command}\r\n`); return reply(expect); };
  // A server that answers a byte at a time never goes quiet for long, so the whole sending has a limit too.
  const deadline = setTimeout(() => { fail(new Error("The mail server took too long.")); socket.destroy(); }, timeout * 3);
  try {
    await reply(220);
    await say("EHLO human-review", 250);
    if (sender.security === "starttls") {
      await say("STARTTLS", 220);
      // Whatever came before the encryption can't count as a reply after it.
      if (buffer) throw new Error("The mail server said more than it should before STARTTLS.");
      const plain = socket;
      socket = await new Promise<Socket>((resolve, reject) => {
        // A server that goes quiet during the handshake times out like at any other step.
        fail = (error) => { failed = error; reject(error); };
        const secure = tlsConnect({ socket: plain, servername: sender.host }, () => resolve(secure));
        secure.once("error", reject);
      });
      plain.removeAllListeners("data");
      socket.setTimeout(timeout);
      listen(socket);
      await say("EHLO human-review", 250);
    }
    // What the server says back can hold the key, cut anywhere, so it isn't passed on.
    if (sender.user && key) await say(`AUTH PLAIN ${Buffer.from(`\0${sender.user}\0${key}`).toString("base64")}`, 235).catch((error) => {
      throw error === failed ? error : new Error("The mail server refused the user name or the key.");
    });
    await say(`MAIL FROM:<${from}>`, 250);
    await say(`RCPT TO:<${to}>`, 250);
    await say("DATA", 354);
    await say(`${message.replace(/^\./gm, "..")}\r\n.`, 250);
    await say("QUIT", 221).catch(() => {});
  } finally {
    clearTimeout(deadline);
    socket.destroy();
  }
}

// ---- who gets which email, and when

type Waiting = { requests: Set<string>; votum: Map<string, VotumRequest>; portunus: Map<string, PortunusRequest> };
const RETRY_SECONDS = [30, 120];
const TEST_EVERY = 60_000;

/**
 * Sends one email per person for what waits for them, a few seconds after it came, so that several come as one.
 * It writes to the log that an email went out, or why not. It never answers anything.
 */
export class Mailer {
  #core: Engine;
  #config: MailConfig;
  #send: Send;
  #origin: string;
  #waitMs: number;
  #retryMs: number[];
  #now: () => number;
  #waiting = new Map<string, Waiting>();
  #timers = new Map<string, ReturnType<typeof setTimeout>>();
  #busy: Promise<unknown> = Promise.resolve();
  #tested = new Map<string, number>();
  #pressWorks: boolean;

  constructor({ core, config, origin, send, retrySeconds = RETRY_SECONDS, now = Date.now, pressWithoutHttps = false }: { core: Engine; config: MailConfig; origin: string; send?: Send; retrySeconds?: number[]; now?: () => number; pressWithoutHttps?: boolean }) {
    this.#now = now;
    // As on the page: one press only on https.
    this.#pressWorks = origin.startsWith("https:") || pressWithoutHttps;
    this.#core = core;
    this.#config = config;
    this.#origin = origin;
    this.#send = send ?? senderOf(config, now);
    this.#waitMs = (config.waitSeconds ?? 10) * 1000;
    this.#retryMs = retrySeconds.map((seconds) => seconds * 1000);
  }

  /** Whether this person gets email, where its links open, and the last problem. The person's address stays out of the page. */
  statusOf(person: string) {
    const problem = this.#core.mailProblems.get(person);
    return {
      on: Object.hasOwn(this.#config.to, person), opens: this.#origin, onlyHere: onlyHere(this.#origin),
      ...problem && { problem: problem.problem, problemAt: problem.at },
    };
  }

  /** Every request that waits now, such as after a restart. What went out before isn't sent again. */
  catchUp() {
    for (const entry of this.#core.entries.values()) if (stillWaits(this.#core, entry, this.#now())) this.request(entry);
  }

  /** A request that someone has to answer. */
  request(entry: Entry) {
    for (const person of approversOf(entry.request, this.#core.settings)) {
      if (!this.#core.mailed.has(`${person}\n${entry.request.requestId}`)) this.#add(person, (waiting) => waiting.requests.add(entry.request.requestId));
    }
  }
  votum(item: VotumRequest) {
    const person = item.request.person;
    if (typeof person === "string" && !this.#core.mailed.has(`${person}\nvotum:${item.requestHash}`)) this.#add(person, (waiting) => waiting.votum.set(item.requestHash, item));
  }
  portunus(item: PortunusRequest) {
    for (const person of [item.request.approvers ?? []].flat()) {
      if (typeof person === "string" && !this.#core.mailed.has(`${person}\nportunus:${item.requestHash}`)) this.#add(person, (waiting) => waiting.portunus.set(item.requestHash, item));
    }
  }

  /** Sends what is waiting now. Tests call it; otherwise a timer does. */
  flush(): Promise<unknown> {
    for (const person of [...this.#timers.keys()]) this.#go(person);
    return this.#busy;
  }

  /** "Send me a test": the same way as every email, with no request in it. Its problem is shown, and logged like any other. */
  async test(person: string): Promise<{ sent: true }> {
    const to = this.#config.to[person];
    if (!to) throw invalid("This person has no address in the mail settings.");
    const last = this.#tested.get(person);
    if (last !== undefined && this.#now() - last < TEST_EVERY) throw new Refusal("too-soon", "One test a minute is enough. Try again in a moment.", 429);
    this.#tested.set(person, this.#now());
    const mailId = randomBytes(16).toString("hex");
    const mail = { mailId, person, requests: [] };
    const here = onlyHere(this.#origin) ? [onlyHereNote(this.#origin)] : [];
    try {
      await this.#send(to, {
        subject: "A test from Human Review",
        text: [`This is a test. Emails about requests will look like this, and come from ${this.#config.from}. Their buttons open ${this.#origin}.`, ...here, "", FOOTER].join("\n"),
        html: `<!doctype html><html><body><p>This is a test. Emails about requests will look like this. Their buttons open ${escape(this.#origin)}.</p>${here.map((note) => `<p><strong>${escape(note)}</strong></p>`).join("")}<p>${escape(FOOTER)}</p></body></html>`,
      });
    } catch (error) {
      this.#core.mailFailed(mail, (error as Error).message);
      throw new Refusal("mail-failed", `The test email wasn't sent: ${(error as Error).message}`, 502);
    }
    this.#core.mailSent(mail);
    return { sent: true };
  }

  stop() {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }

  #add(person: string, put: (waiting: Waiting) => void) {
    if (!Object.hasOwn(this.#config.to, person)) return;
    const waiting = this.#waiting.get(person) ?? { requests: new Set(), votum: new Map(), portunus: new Map() };
    this.#waiting.set(person, waiting);
    put(waiting);
    if (this.#timers.has(person)) return;
    const timer = setTimeout(() => this.#go(person), this.#waitMs);
    timer.unref();
    this.#timers.set(person, timer);
  }

  #go(person: string) {
    clearTimeout(this.#timers.get(person));
    this.#timers.delete(person);
    const waiting = this.#waiting.get(person);
    this.#waiting.delete(person);
    // One id for every try, so an email that arrived although its sending seemed to fail still says where an answer came from.
    if (waiting) this.#queue(() => this.#deliver(person, waiting, randomBytes(16).toString("hex")));
  }

  /** One email at a time. A step that fails, such as a broken log, doesn't stop the ones after it. */
  #queue(step: () => Promise<void>) {
    this.#busy = this.#busy.then(step).catch((error) => console.error(`An email couldn't be handled: ${(error as Error).message}`));
  }

  async #deliver(person: string, waiting: Waiting, mailId: string, attempt = 0): Promise<void> {
    const core = this.#core;
    const entries = [...waiting.requests].map((id) => core.entries.get(id)).filter((entry): entry is Entry => !!entry && stillWaits(core, entry, this.#now()));
    if (!entries.length && !waiting.votum.size && !waiting.portunus.size) return;
    const mail = {
      mailId, person, requests: entries.map((entry) => entry.request.requestId),
      ...waiting.votum.size && { votum: [...waiting.votum.keys()] }, ...waiting.portunus.size && { portunus: [...waiting.portunus.keys()] },
    };
    const items = [
      ...entries.map((entry) => requestItem(entry, core.apps.get(entry.request.app)?.name ?? "removed app", this.#pressWorks && core.pressIsEnough(entry), this.#origin, mailId)),
      ...[...waiting.votum.values()].map((item) => votumItem(item, this.#origin)),
      ...[...waiting.portunus.values()].map((item) => portunusItem(item, this.#origin)),
    ];
    try {
      await this.#send(this.#config.to[person], renderMail(items, this.#origin));
    } catch (error) {
      // Another try later, without holding up the emails to others.
      if (attempt < this.#retryMs.length) {
        setTimeout(() => this.#queue(() => this.#deliver(person, waiting, mailId, attempt + 1)), this.#retryMs[attempt]).unref();
        return;
      }
      core.mailFailed(mail, (error as Error).message);
      return;
    }
    core.mailSent(mail);
  }
}

/** Waits for a person: nobody answered, a setting won't decide it, and nobody changed it from the page. */
export const stillWaits = (core: Engine, entry: Entry, now: number) =>
  entry.state === "pending" && !entry.answers.length && !entry.request.editedBy && entry.request.rule.ask.includes("push") && (core.automaticAt(entry) ?? Infinity) > now;
