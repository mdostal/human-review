import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, readFileSync, renameSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { hashOf } from "../src/canonical.ts";
import { Engine } from "../src/engine.ts";
import { historyPage } from "../src/history.ts";
import { changesOf, howAnswered } from "../src/http.ts";
import { Log, checkLog } from "../src/log.ts";
import { MINUTE, OWNER, SAM, action, engine, message, refuses, tempDir } from "./helpers.ts";
import { service } from "./service.ts";

const CLI = join(import.meta.dirname, "../src/cli.ts");
/** Runs check-log as a person would, without a service. */
const checkLogCli = (...args: string[]) => {
  try {
    return { code: 0, out: execFileSync(process.execPath, [CLI, "check-log", ...args], { encoding: "utf8", env: { ...process.env, HUMAN_REVIEW_HOME: "/nonexistent" } }) };
  } catch (error: any) {
    return { code: error.status, out: `${error.stdout}${error.stderr}` };
  }
};

test("log check: an empty log, one entry, and a log that was changed, cut off or shortened", (t) => {
  const dir = tempDir(t);
  const path = join(dir, "log.jsonl");
  assert.deepEqual(checkLog(path, 5), { intact: true, entries: 0, lastHash: null, checkedAt: 5 });
  writeFileSync(path, "");
  assert.equal(checkLog(path, 5).intact, true);

  const log = new Log(path);
  const first = log.append("started", 1, {});
  assert.deepEqual(checkLog(path, 5), { intact: true, entries: 1, lastHash: first.hash, checkedAt: 5 });
  log.append("stopped", 2, { by: OWNER });
  const last = log.append("resumed", 3, { by: OWNER, proof: "proof" });
  assert.deepEqual(log.check(6), { intact: true, entries: 3, lastHash: last.hash, checkedAt: 6 });
  log.close();
  const text = readFileSync(path, "utf8");
  const lines = text.split("\n");

  // The no first: every kind of damage names the first entry that can't be trusted.
  writeFileSync(path, text.replace(`"by":"${OWNER}"`, `"by":"${SAM}"`));
  assert.deepEqual(checkLog(path, 7).broken, { entry: 2, problem: "was changed" });
  assert.equal(checkLog(path, 7).entries, 1, "only what comes before the damage counts");
  writeFileSync(path, `${lines[0]}\n{not json\n`);
  assert.deepEqual(checkLog(path, 7).broken, { entry: 2, problem: "can't be read" });
  writeFileSync(path, text.slice(0, -5));
  assert.deepEqual(checkLog(path, 7).broken, { entry: 3, problem: "is cut off" });
  writeFileSync(path, `${lines[0]}\n${lines[2]}\n`);
  assert.deepEqual(checkLog(path, 7).broken, { entry: 2, problem: "was changed" }, "an entry taken out of the middle breaks the chain");

  // Whole entries cut off the end leave a valid chain. Only what was seen before shows it.
  writeFileSync(path, `${lines[0]}\n`);
  assert.equal(checkLog(path, 7).intact, true);
  assert.deepEqual(checkLog(path, 7, { entries: 3 }).broken, { entry: 2, problem: "is missing" });
  assert.match(checkLog(path, 7, { lastHash: last.hash }).broken!.problem, /missing/);
  writeFileSync(path, text);
  assert.equal(checkLog(path, 7, { lastHash: first.hash, entries: 1 }).intact, true, "a log that grew since is fine");
});

test("check-log checks an export without the service, and says what to do when it is damaged", (t) => {
  const kit = engine(t);
  kit.approve(kit.ask());
  const { lastHash, entries } = kit.core.checkLog();
  kit.close();

  const intact = checkLogCli(kit.path, "--last-hash", lastHash!);
  assert.equal(intact.code, 0, intact.out);
  assert.match(intact.out, new RegExp(`Intact: ${entries} entries\\. Last hash: ${lastHash}`));

  const text = readFileSync(kit.path, "utf8");
  writeFileSync(kit.path, text.split("\n").slice(0, 3).join("\n") + "\n");
  const shortened = checkLogCli(kit.path, "--last-hash", lastHash!);
  assert.equal(shortened.code, 1);
  assert.match(shortened.out, /DAMAGED from entry 4: it is missing/);
  assert.match(shortened.out, /Nothing is approved or used until the log is fixed/);

  writeFileSync(kit.path, text.replace("menu is attached", "invoice is attached"));
  const changed = checkLogCli(kit.path);
  assert.equal(changed.code, 1);
  assert.match(changed.out, /DAMAGED from entry \d+: it was changed/);
  assert.equal(checkLogCli(join(tempDir(t), "nothing.jsonl")).code, 1, "a file that isn't there is no intact log");
});

test("damage found while running stops every approval and use, and stays", (t) => {
  const kit = engine(t);
  const approved = kit.approve(kit.ask());
  const waiting = kit.ask();
  const text = readFileSync(kit.path, "utf8");
  const lines = text.trimEnd().split("\n");

  // Entries cut off the end: the chain that is left is valid, but the service saw more.
  writeFileSync(kit.path, `${lines.slice(0, -2).join("\n")}\n`);
  const check = kit.core.checkLog();
  assert.deepEqual([check.intact, check.broken], [false, { entry: lines.length - 1, problem: "is missing" }]);
  assert.equal(kit.core.healthy, false);
  assert.throws(() => kit.use(approved), /broken/);
  assert.throws(() => kit.approve(waiting), /broken/);
  writeFileSync(kit.path, text);
  assert.equal(kit.core.checkLog().intact, false, "putting it back doesn't make it trusted again until a restart");
  assert.throws(() => kit.use(approved), /broken/);
});

test("the log is read again only when something touched it, or after a day", (t) => {
  const kit = engine(t);
  const checked = () => kit.core.checkLog().checkedAt;
  const first = checked();
  kit.pass(60_000);
  const approved = kit.approve(kit.ask());
  assert.equal(checked(), first, "our own entries need no new check");
  assert.equal(kit.core.checkLog().entries, kit.core.history.length);

  chmodSync(kit.path, 0o600);
  assert.equal(checked(), first + 60_000, "touched, but the same");
  kit.pass(24 * 60 * MINUTE);
  assert.equal(checked(), first + 60_000 + 24 * 60 * MINUTE);

  // One byte changes; the size and the modification time stay. The next use already notices.
  const { atime, mtime } = statSync(kit.path);
  const changed = readFileSync(kit.path, "utf8").replace("menu is attached", "menu is attacked");
  writeFileSync(kit.path, changed);
  utimesSync(kit.path, atime, mtime);
  assert.throws(() => kit.use(approved), /broken/);
  assert.equal(kit.core.checkLog().intact, false);
});

test("a log file swapped for its copy stops everything, and a missing one only until it is back", (t) => {
  const swapped = engine(t);
  copyFileSync(swapped.path, `${swapped.path}.copy`);
  renameSync(`${swapped.path}.copy`, swapped.path);
  assert.throws(() => swapped.ask(), /broken/);
  assert.match(swapped.core.checkLog().broken!.problem, /another file/);

  const away = engine(t);
  renameSync(away.path, `${away.path}.away`);
  assert.throws(() => away.ask(), /broken/);
  assert.match(away.core.checkLog().broken!.problem, /isn't there/);
  renameSync(`${away.path}.away`, away.path);
  assert.equal(away.ask().state, "pending");
});

test("one request from start to end: asked, answered, used, and what came after", async (t) => {
  const { app, signIn, core } = await service(t);
  const olive = await signIn();
  const asked = (await app("POST", "/v1/requests", message())).body;
  const answer = { requestHash: asked.requestHash, choice: "approve" };
  const { proof } = await olive.proofFor(`/api/requests/${asked.requestId}/challenge`, answer);
  await olive.call("POST", `/api/requests/${asked.requestId}/answer`, { ...answer, proof });
  await app("POST", `/v1/requests/${asked.requestId}/use`, { requestHash: asked.requestHash, threadState: "s1" });
  await app("POST", `/v1/requests/${asked.requestId}/result`, { outcome: "sent" });

  const { body: seen } = await olive.call("GET", `/api/requests/${asked.requestId}`);
  assert.equal(seen.app, "Mailer");
  assert.equal(seen.request.kind, "message.send");
  assert.equal(seen.contentHash, hashOf(seen.request.content));
  assert.equal(seen.requestHash, asked.requestHash);
  const [given] = seen.answers;
  assert.deepEqual([given.person, given.choice, given.checkedBy, given.via], [OWNER, "approve", "fake", undefined]);
  assert.equal(typeof given.at, "number");
  assert.deepEqual([seen.state, seen.usedBy, typeof seen.usedAt, seen.result.outcome, seen.result.app], ["used", "Mailer", "number", "sent", "Mailer"]);
  assert.equal(JSON.stringify(seen).includes(JSON.stringify(proof)), false, "the proof itself stays in the log");

  const { body: history } = await olive.call("GET", "/api/history");
  const [row] = history.rows;
  assert.deepEqual(row.answers, [{ person: OWNER, choice: "approve", at: given.at, channel: "page", proof: "passkey", checkedBy: "fake" }]);
  assert.equal(row.usedBy, "Mailer");

  // A message whose conversation moved on says so.
  const moved = (await app("POST", "/v1/requests", message())).body;
  core.answer(moved.requestId, OWNER, { requestHash: moved.requestHash, choice: "approve" }, "proof");
  await app("POST", `/v1/requests/${moved.requestId}/use`, { requestHash: moved.requestHash, threadState: "s2" });
  const { body: cancelled } = await olive.call("GET", `/api/requests/${moved.requestId}`);
  assert.deepEqual([cancelled.state, cancelled.cancelReason, typeof cancelled.endedAt], ["cancelled", "thread-changed", "number"]);
});

test("an answer from before this version came on the page, with a passkey", () => {
  assert.deepEqual(howAnswered({ person: OWNER, choice: "approve", at: 1 }), { person: OWNER, choice: "approve", at: 1, channel: "page", proof: "passkey", checkedBy: undefined });
  const via = { channel: "Chat", channelId: "c", method: "code", checkedBy: "code-verifier", proofHash: "h" };
  assert.deepEqual(howAnswered({ person: SAM, choice: "reject", via, at: 2 }), { person: SAM, choice: "reject", at: 2, channel: "Chat", proof: "code", checkedBy: "code-verifier" });
});

test("an automatic decision says which setting made it, also after a restart", (t) => {
  const kit = engine(t, { "pull-request.merge": { noAnswer: "approve", afterSeconds: 60, approveNumbers: true }, "message.send": { noAnswer: "deny", afterSeconds: 120 } });
  const merge = kit.ask(action("pull-request.merge"));
  const mail = kit.ask();
  const other = kit.ask(action("new.kind"));
  kit.live(3 * MINUTE);
  kit.restart();
  const { core } = kit;
  assert.deepEqual(core.get(merge.request.requestId).automaticRule, { setting: "pull-request.merge", afterSeconds: 60 });
  assert.deepEqual(core.get(mail.request.requestId).automaticRule, { setting: "message.send", afterSeconds: 120 });
  assert.equal(core.get(other.request.requestId).automatic, undefined, "the default waits");
});

test("a settings change lists what changed", () => {
  assert.deepEqual(changesOf({ people: ["a"], kinds: { x: { approvals: 1 } } }, { people: ["a", "b"], kinds: { x: { approvals: 2 }, y: { approvals: 1 } } }), [
    { what: "kinds › x › approvals", before: "1", after: "2" },
    { what: "kinds › y › approvals", before: undefined, after: "1" },
    { what: "people", before: "a", after: "a, b" },
  ]);
  assert.deepEqual(changesOf({ a: 1 }, { a: 1 }), []);
});

test("history filters by person, channel, proof, app, kind, state, dates and never used, and shows settings and stops in the same timeline", async (t) => {
  let now = 1_800_000_000_000;
  const { app, signIn, core } = await service(t, { now: () => now });
  const olive = await signIn();
  const ask = async (input: object) => (await app("POST", "/v1/requests", input)).body;
  const approve = (asked: any, person = OWNER) => core.answer(asked.requestId, person, { requestHash: asked.requestHash, choice: "approve" }, "proof");

  const used = await ask(message());
  approve(used);
  await app("POST", `/v1/requests/${used.requestId}/use`, { requestHash: used.requestHash, threadState: "s1" });
  now += 10 * MINUTE;
  const unused = await ask(action("pull-request.merge"));
  approve(unused);
  now += 10 * MINUTE;
  const refused = await ask(action("portunus.password"));
  core.answer(refused.requestId, OWNER, { requestHash: refused.requestHash, choice: "reject", reason: "No." }, "proof");
  now += MINUTE;
  assert.equal((await olive.call("POST", "/api/stop", {})).status, 200);
  now += MINUTE;
  const waiting = await ask(message({ content: { body: "Hi Priya, the price list is attached." } }));

  const ids = async (query: string) => (await olive.call("GET", `/api/history?${query}`)).body.rows.map((row: any) => row.href ?? `event ${row.event.type}`);
  const at = (asked: any) => `/r/${asked.requestId}`;
  assert.deepEqual(await ids(""), [at(waiting), at(refused), at(unused), at(used)], "while stopped, the history still reads");
  assert.deepEqual(await ids(`person=${OWNER}`), [at(refused), at(unused), at(used)]);
  assert.deepEqual(await ids(`person=${SAM}`), [], "Sam answered nothing");
  assert.deepEqual(await ids("kind=pull-request.merge"), [at(unused)]);
  assert.deepEqual(await ids("state=used"), [at(used)]);
  assert.deepEqual(await ids("neverUsed=1"), [at(unused)]);
  assert.deepEqual(await ids("channel=page&proof=passkey"), [at(refused), at(unused), at(used)]);
  assert.deepEqual(await ids("channel=Chat"), []);
  assert.deepEqual(await ids("proof=automatic"), []);
  assert.deepEqual(await ids("app=Mailer"), [at(waiting), at(refused), at(unused), at(used)]);
  assert.deepEqual(await ids("app=Other"), []);
  assert.deepEqual(await ids(`from=${1_800_000_000_000 + 5 * MINUTE}&to=${1_800_000_000_000 + 15 * MINUTE}`), [at(unused)]);
  assert.deepEqual((await olive.call("GET", "/api/history?from=yesterday")).body.error.code, "invalid-input");

  const timeline = await ids("events=1");
  assert.deepEqual(timeline.slice(0, 2), [at(waiting), "event stopped"]);
  assert.deepEqual(timeline.slice(-2), ["event app-added", "event settings"]);
  assert.deepEqual(await ids("events=1&kind=message.send"), [at(waiting), at(used)], "a filter events don't have leaves them out");
  assert.deepEqual(await ids(`events=1&person=${OWNER}`), ["event stopped", at(refused), at(unused), at(used), "event app-added", "event settings"]);

  const { body } = await olive.call("GET", "/api/history?events=1");
  const settings = body.rows.at(-1).event;
  assert.equal(settings.by, OWNER);
  // The test service asks for a passkey everywhere, as before one press was a choice.
  assert.deepEqual(settings.changes, [
    { what: "kinds › message.send › answer", before: "signed-in" }, { what: "kinds › pull-request.merge › answer", before: "signed-in" },
    { what: "people", before: OWNER, after: `${OWNER}, ${SAM}` },
  ]);
  assert.deepEqual(body.options.channels, ["page"]);
  assert.deepEqual(body.options.proofs, ["passkey", "signed-in", "automatic"]);
  assert.deepEqual(body.options.apps, ["Mailer"]);
  assert.deepEqual(body.options.people, [OWNER, SAM]);
  assert.deepEqual(body.options.kinds, ["message.send", "portunus.password", "pull-request.merge"]);
});

test("the log status and its export: anyone signed in sees the status, only the owner gets a copy", async (t) => {
  const { signIn, call, core } = await service(t);
  assert.equal((await call("GET", "/api/log")).status, 401);
  assert.equal((await call("GET", "/api/log/export")).status, 401);
  const sam = await signIn(SAM);
  assert.deepEqual((await sam.call("GET", "/api/log/export")).body.error.code, "owner-only");

  const status = (await sam.call("GET", "/api/log")).body;
  assert.deepEqual([status.intact, status.healthy, status.entries, status.advice], [true, true, core.history.length, undefined]);
  assert.equal(status.lastHash, core.history.at(-1)!.hash);

  const olive = await signIn();
  const { headers } = await olive.call("GET", "/api/log");
  assert.equal(headers.get("cache-control"), "no-store");
  const exported = await olive.raw("/api/log/export");
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get("content-disposition")!, /attachment; filename="human-review-log-\d{4}-\d\d-\d\d\.jsonl"/);
  const copy = join(tempDir(t), "export.jsonl");
  writeFileSync(copy, await exported.text());
  assert.equal(checkLog(copy, 1, { lastHash: status.lastHash }).intact, true);
  assert.equal(checkLogCli(copy, "--last-hash", status.lastHash).code, 0);
});

test("a log damaged while running: the page names the first broken entry and says what to do", async (t) => {
  const { signIn, app, core } = await service(t);
  const olive = await signIn();
  const asked = (await app("POST", "/v1/requests", message())).body;
  const path = core.logFile;
  writeFileSync(path, readFileSync(path, "utf8").replace("menu is attached", "invoice is attached"));

  const status = (await olive.call("GET", "/api/log")).body;
  assert.equal(status.intact, false);
  assert.equal(status.broken.problem, "was changed");
  assert.equal(status.broken.entry, core.history.findIndex(({ type }) => type === "request") + 1);
  assert.match(status.advice.join(" "), /Nothing is approved or used until the log is fixed/);
  assert.equal((await olive.call("GET", "/api/me")).body.logBroken, true);
  const answer = { requestHash: asked.requestHash, choice: "approve" };
  const { proof } = await olive.proofFor(`/api/requests/${asked.requestId}/challenge`, answer);
  assert.equal((await olive.call("POST", `/api/requests/${asked.requestId}/answer`, { ...answer, proof })).status, 500, "nothing is approved");
  assert.equal(core.get(asked.requestId).state, "pending");
  assert.equal((await olive.call("GET", "/api/history")).status, 200, "the history still reads");
});

test("more than 500 entries: the status counts them, the history pages through them, and the filters hold", (t) => {
  const kit = engine(t);
  const made: string[] = [];
  for (let index = 0; index < 520; index += 1) {
    if (index % 250 === 249) kit.pass(61 * MINUTE);
    const entry = kit.ask(message({ content: { body: `Hi Priya, menu number ${index} is attached.` } }));
    if (index % 2) kit.use(kit.approve(entry));
    else kit.core.answer(entry.request.requestId, OWNER, { requestHash: entry.requestHash, choice: "reject", reason: "No." }, "proof");
    made.push(entry.request.requestId);
    kit.pass(1000);
  }
  const check = kit.core.checkLog();
  assert.equal(check.intact, true);
  assert.ok(check.entries > 1000, `${check.entries} entries`);

  const appName = () => "Mailer";
  const all = [...kit.core.entries.values()];
  const page = (wanted: object, before: string | null = null) => historyPage(all, undefined, OWNER, OWNER, { search: "", state: "", before, ...wanted }, appName);
  return (async () => {
    const seen: string[] = [];
    let next: string | null = null;
    do {
      const result = await page({}, next);
      assert.ok(result.rows.length <= 50);
      seen.push(...result.rows.map((row: any) => row.own.request.requestId));
      next = result.next;
    } while (next);
    assert.deepEqual(seen, [...made].reverse());
    const used = await page({ state: "used" });
    assert.equal(used.rows.length, 50);
    assert.ok(used.rows.every((row: any) => row.own.state === "used"));
    assert.equal((await page({ neverUsed: true })).rows.length, 0);
  })();
});

test("old entries without the new fields still read", (t) => {
  const kit = engine(t, { "pull-request.merge": { noAnswer: "approve", afterSeconds: 60, approveNumbers: true } });
  const merge = kit.ask(action("pull-request.merge"));
  const mail = kit.approve(kit.ask());
  kit.use(mail);
  kit.live(2 * MINUTE);
  kit.close();
  // As an older version wrote them: no app on used, no rule on automatic. The chain is rebuilt, as it would have been.
  const old = readFileSync(kit.path, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line));
  let prev = "0".repeat(64);
  const lines = old.map(({ hash, ...event }) => {
    if (event.type === "used") delete event.app;
    if (event.type === "automatic") delete event.rule;
    const body = { ...event, prev };
    prev = hashOf(body);
    return JSON.stringify({ ...body, hash: prev });
  });
  writeFileSync(kit.path, `${lines.join("\n")}\n`);
  const log = new Log(kit.path);
  t.after(() => log.close());
  const core = new Engine(log, OWNER, () => 1_800_000_000_000 + 3 * MINUTE);
  const used = core.get(mail.request.requestId);
  assert.deepEqual([used.state, used.usedBy, used.answers[0].checkedBy], ["used", undefined, undefined]);
  const automatic = core.get(merge.request.requestId);
  assert.deepEqual([automatic.automatic, automatic.automaticRule], ["approve", undefined]);
  assert.throws(() => core.get("nothing"), refuses("not-found"));
});
