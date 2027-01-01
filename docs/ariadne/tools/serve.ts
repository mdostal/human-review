// Every screen of the page with made-up requests, for `ariadne pages`. Nothing is sent, and it all lives in a temporary folder.
// Run: node docs/ariadne/tools/serve.ts [first port, default 43920]
//
// Each port holds one situation: +0 a full queue, +1 signed out, +2 nothing asked yet, +3 not set up, +4 stopped, +5 a damaged log, +6 signed in as somebody who isn't the owner.
// The browser counts as signed in, because a passkey can't be pressed by a page check. `/r/<name>` opens the request made up under that name.
for (const name of Object.keys(process.env)) if (/TOKEN|SECRET|KEY|PASSWORD|CREDENTIAL|_URL$|^(HUMAN_REVIEW|VOTUM|PORTUNUS)_/i.test(name)) delete process.env[name];

import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { create } from "../../../examples/local-verifier.ts";
import { Engine } from "../../../src/engine.ts";
import { HEADERS, createService } from "../../../src/http.ts";
import { Log } from "../../../src/log.ts";
import { Passkeys, makeCode } from "../../../src/passkeys.ts";
import { Push } from "../../../src/push.ts";
import { setupHandler } from "../../../src/setup.ts";
import { fakePortunus, portunusRequest } from "../../../test/fake-portunus.ts";
import { fakeVotum, votumComment, votumMessage, votumRequest } from "../../../test/fake-votum.ts";
import { OWNER, SAM, action, invoice, merge, message } from "../../../test/helpers.ts";

// `ariadne pages` holds the page still with a style of its own while it takes a picture. The real page allows no such style.
HEADERS["Content-Security-Policy"] = HEADERS["Content-Security-Policy"].replace("style-src 'self'", "style-src 'self' 'unsafe-inline'");

const first = Number(process.argv[2] ?? 43920);
const HOUR = 3600_000;
const DAY = 24 * HOUR;
const cleanUp: (() => unknown)[] = [];
/** The tests' made-up Votum and Portunus only ask a test to clean up after them. */
const t: any = { after: (work: () => unknown) => { cleanUp.push(work); } };
const root = mkdtempSync(join(tmpdir(), "human-review-pages-"));
cleanUp.push(() => rmSync(root, { recursive: true, force: true }));

type Answer = (request: IncomingMessage, response: ServerResponse) => void;
/** The page with two additions: names instead of random numbers in addresses, and `?step=` to look at one step of the setup. */
const pages = (names: Map<string, string>, answer: Answer): Answer => (request, response) => {
  const url = new URL(request.url!, "http://localhost");
  const [, page, name] = url.pathname.split("/");
  const real = page !== "app.js" && names.get(name);
  if (real) return void response.writeHead(302, { Location: `/${page}/${real}${url.search}` }).end();
  // The answer buttons float over the text. In one picture of the whole page they would hide what can be scrolled free, so here they stand after it.
  if (url.pathname === "/style.css") return void response.writeHead(200, { "Content-Type": "text/css" }).end(`${readFileSync(join(import.meta.dirname, "../../../web/style.css"), "utf8")}\n.actions { position: static; }\n`);
  if (url.pathname !== "/app.js") return answer(request, response);
  const file = readFileSync(join(import.meta.dirname, "../../../web/app.js"), "utf8");
  const start = 'const setup = { step: "name", name: "" };';
  if (!file.includes(start)) throw new Error(`web/app.js no longer has: ${start}`);
  response.writeHead(200, { "Content-Type": "text/javascript" })
    .end(file.replace(start, 'const setup = { step: new URL(performance.getEntriesByType("navigation")[0].name).searchParams.get("step") ?? "name", name: "Olive" };'));
};
async function listen(at: number, names: Map<string, string>, make: (origin: string) => Answer) {
  const answer = pages(names, make(`http://localhost:${first + at}`));
  const server = createServer(answer);
  await new Promise<void>((resolve) => { server.listen(first + at, "127.0.0.1", resolve); });
  cleanUp.push(() => { server.closeAllConnections(); server.close(); });
}

type Parts = { person?: string | null; names?: Map<string, string>; votum?: any; portunus?: any; mailer?: any; damaged?: boolean };
/** One Human Review. `fill` makes up what happened so far, with a clock it can move. */
async function review(at: number, fill: (core: Engine, clock: { now: number }) => void, { person = OWNER, names = new Map(), damaged, ...more }: Parts = {}) {
  const dir = join(root, String(at));
  const path = join(dir, "log.jsonl");
  const clock = { now: Date.now() - 3 * DAY };
  const before = new Log(path);
  fill(new Engine(before, OWNER, () => clock.now), clock);
  before.close();
  const log = new Log(path);
  const core = new Engine(log, OWNER);
  if (damaged) appendFileSync(path, "not an entry\n");
  await listen(at, names, (origin) => {
    const inner = createServer();
    const token = "made-up-for-the-page-check";
    createService({ core, verifier: create({ origin }), push: new Push(dir, "https://github.com/mdostal/human-review"), origin, server: inner, ...more,
      reach: { lookup: async () => ["127.0.0.1"], funnel: async () => false },
      ...person && { welcome: { token, person, until: Date.now() + 30 * DAY, provedAt: Date.now() } } });
    return (request, response) => {
      if (person) request.headers.cookie = `human-review=${token}`;
      inner.emit("request", request, response);
    };
  });
}

const settingsOf = (core: Engine) => {
  const kinds = structuredClone(core.settings.kinds);
  kinds["pull-request.merge"] = { ...kinds.default, approvals: 2, approvers: [OWNER, SAM], answer: "passkey" };
  kinds["invoice.pay"] = { ...kinds.default, answer: "passkey" };
  kinds["message.newsletter"] = { ...kinds.default, noAnswer: "deny", afterSeconds: 7 * 24 * 3600 };
  // Half an hour is the usual wait, and measuring takes longer.
  kinds["portunus.password"] = { ...kinds["portunus.password"] ?? kinds.default, noAnswer: "deny", afterSeconds: 24 * 3600 };
  return { owner: OWNER, people: [OWNER, SAM], kinds };
};
/** What happened in a full Human Review: every state a request can be in, waiting and past. */
const full = (names: Map<string, string>) => (core: Engine, clock: { now: number }) => {
  core.changeSettings(OWNER, settingsOf(core), "made-up");
  const kinds = ["message.send", "pull-request.merge", "invoice.pay", "deploy.release", "message.newsletter", "portunus.password", "portunus.password.dev"];
  const add = (name: string, computer?: string) => core.appByToken(core.addApp(OWNER, { name, kinds, ...computer && { computer } }, "made-up").token)!;
  const mail = add("Mail sender");
  const git = add("Merge bot", "Build server");
  core.addChannel(OWNER, { name: "Chat", maxCharacters: 500 }, "made-up");
  const ask = (name: string, input: object, app = mail) => {
    const entry = core.ask(app, input);
    names.set(name, entry.request.requestId);
    return entry;
  };
  const approve = (entry: any, person = OWNER) => core.answer(entry.request.requestId, person, { requestHash: entry.requestHash, choice: "approve" }, "made-up");
  const use = (entry: any) => core.use(mail, entry.request.requestId, { requestHash: entry.requestHash, threadState: "s1" });

  const sent = ask("sent", message({ content: { subject: "Table for Friday", to: ["ben@example.com"] } }));
  approve(sent); use(sent);
  core.result(mail, sent.request.requestId, { outcome: "sent" });
  const failed = ask("failed", message({ content: { subject: "Table for Sunday", to: ["ben@example.com"] } }));
  approve(failed); use(failed);
  core.result(mail, failed.request.requestId, { outcome: "failed", note: "The mail server said no." });
  approve(ask("expired", message({ content: { subject: "Only today" } })));
  clock.now += 2 * DAY;
  core.tick();
  const refused = ask("refused", message({ content: { subject: "A quick question" } }));
  core.answer(refused.request.requestId, OWNER, { requestHash: refused.requestHash, choice: "reject", reason: "Lena is a friend, not a customer." }, "made-up");
  const cancelled = ask("cancelled", message({ content: { subject: "The old menu" } }));
  approve(cancelled);
  try { core.use(mail, cancelled.request.requestId, { requestHash: cancelled.requestHash, threadState: "s2" }); } catch { /* the conversation moved on, so it is cancelled */ }
  const replaced = ask("replaced", message({ content: { subject: "Lunch on Thursday" } }));
  names.set("edited", core.edit(replaced.request.requestId, OWNER, { requestHash: replaced.requestHash, subject: "Lunch on Thursday", body: "Hi Priya, we can cater lunch." }).request.requestId);

  clock.now = Date.now() - 3 * HOUR;
  approve(ask("approved", message({ content: { subject: "Opening hours" } })));
  ask("message", message({
    why: "Priya's lunch is on Thursday and she has to confirm the number of people by tomorrow.", ifRefused: "Priya gets no answer today.", askedBy: "inbox-agent",
    links: [{ label: "The conversation", url: "https://mail.example.com/thread/481" }],
    checks: [{ name: "Address is known", passed: true }, { name: "Spelling", passed: false, note: "1 word" }],
    thread: { id: "481", state: "a1", unanswered: true, messages: [
      { from: "priya@example.com", at: "Mon 09:12", text: "Hi Olive, could you cater lunch for our team on Thursday? About 20 people.", mine: false },
      { from: OWNER, at: "Mon 11:40", text: "Happy to! Do you need vegetarian options?", mine: true }] },
    content: { subject: "Re: Catering for Thursday", body: "Hi Priya,\n\nWe can cater lunch for 20 people on [day] for $380. Shall I book it?\u200b\n\nOlive",
      attachments: [{ name: "menu.pdf", bytes: 48_200, sha256: "a".repeat(64) }] },
  }));
  ask("short", message({ content: { subject: "Thank you", body: "Thank you!" }, thread: undefined, newConversation: true }));
  ask("warned", message({ content: { subject: "Your table", body: "See you on Friday." }, checks: [{ name: "Address is known", passed: false }], thread: undefined, newConversation: true }));
  const changes = ask("changes", merge({ askedBy: "build-agent", ifRefused: "The old menu stays online.", links: [{ label: "Pull request", url: "https://github.com/example/cafe/pull/12" }],
    content: { changes: [{ file: "menu.md", patch: "@@ -1,4 +1,4 @@\n # Menu\n-Winter soup\n+Spring salad  \n Bread" }, { file: "hours.md", previousFile: "opening.md", patch: "@@ -1 +1,2 @@\n Monday to Friday\n+Saturday too\n\\ No newline at end of file" }] } }), git);
  approve(changes);
  ask("fields", { ...invoice(), kind: "invoice.pay" });
  ask("release", action("deploy.release", { content: { type: "action", title: "Release the new site", target: "example.com", text: "Everything since Monday." } }), git);
  ask("newsletter", { ...message({ content: { subject: "News in April" } }), kind: "message.newsletter" });
  ask("password", action("portunus.password", { why: "Renew the café's domain before it lapses tonight.", content: { type: "action", title: "Use the domain registrar login", target: "registrar-login (read once)" } }));
};

const OUTDATED = "0".repeat(32);
const votum = await fakeVotum(t);
const portunus = fakePortunus(t);
const names = new Map<string, string>();
const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * HOUR).toISOString();
const vote = (name: string, item: any) => { names.set(name, item.requestHash); };
vote("vote", votum.add(votumRequest({ findings: [{ seat: "money", voter: "money-agent", title: "The month's budget is nearly used.", score: 60 }] })));
vote("trial", votum.add(votumRequest({ title: "Read the calendar password", rules: { policy: { id: "access", version: 2, hash: "a".repeat(64) }, mode: "shadow", round: 1 } })));
vote("vote-message", votum.add(votumMessage({ warnings: ["offer"] })));
vote("comment", votum.add(votumComment()));
vote("overrule", votum.add(votumRequest({ asks: "overrule", title: "Let the backup through" })));
vote("altered", votum.alter(votumRequest({ title: "Read the bank password" }), ["title"]));
vote("vote-used", votum.add(votumRequest({ title: "Read the shop password", createdAt: at(20) }), { state: "used", usedAt: at(18), result: { outcome: "sent", at: at(18), note: "It worked." },
  decision: { choice: "approve", person: OWNER, at: at(19) }, refusedUses: [{ code: "already-used", at: at(17) }] }));
vote("vote-refused", votum.add(votumRequest({ title: "Read the payroll password", createdAt: at(22) }), { state: "denied", decision: { choice: "reject", person: OWNER, at: at(21), reason: "Payroll is not for agents." } }));
vote("secret", portunus.add(portunusRequest({ createdAt: Math.floor(Date.now() / 1000) - 60, expiresAt: Math.floor(Date.now() / 1000) + DAY / 1000 })));
const mailer = (status: object) => new Proxy({ statusOf: () => status } as any, { get: (mail, name) => mail[name] ?? (() => undefined) });
const parts = { names, votum: votum.votum, portunus: portunus.portunus };

await review(0, full(names), { ...parts, mailer: mailer({ on: true, opens: "http://localhost:7806", onlyHere: true }) });
await review(1, () => {}, { person: null });
await review(2, () => {});
await listen(3, new Map(), (origin) => {
  const home = join(root, "setup");
  const passkeys = new Passkeys({ home, origins: [origin] });
  makeCode(home, { purpose: "setup", person: null, origin, now: Date.now() });
  return setupHandler({ origin, passkeys, finished: () => {} });
});
const downVotum = await fakeVotum(t);
downVotum.down = true;
const downPortunus = fakePortunus(t);
downPortunus.set({ items: null });
const stoppedNames = new Map<string, string>();
await review(4, (core, clock) => {
  clock.now = Date.now() - HOUR;
  core.changeSettings(OWNER, settingsOf(core), "made-up");
  const app = core.appByToken(core.addApp(OWNER, { name: "Mail sender", kinds: ["message.send"] }, "made-up").token)!;
  stoppedNames.set("message", core.ask(app, message()).request.requestId);
  core.stop(OWNER);
}, { names: stoppedNames, votum: downVotum.votum, portunus: downPortunus.portunus,
  mailer: mailer({ on: true, opens: "https://review.example.com", problem: "The mail server said no.", problemAt: Date.now() - HOUR }) });
await review(5, full(new Map()), { damaged: true });
const forSam = new Map<string, string>();
await review(6, full(forSam), { names: forSam, person: SAM });

const stop = async () => { for (const work of cleanUp.reverse()) await work(); setTimeout(() => process.exit(0), 100); };
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, stop);
console.log(`Open http://localhost:${first}. Names: ${[...names.keys()].join(", ")}. Out of date: /r/refused?email=${OUTDATED}`);
