// The page in a real browser, with the real Portunus and the real Votum.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { type AddressInfo, createServer } from "node:net";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { hashOf } from "../src/canonical.ts";
import { payloads } from "../src/engine.ts";
import { commandVerifier } from "../src/verifier.ts";
import { Votum } from "../src/votum.ts";
import { openBrowser, skipWithoutBrowser } from "./browser.ts";
import { fakeVotum } from "./fake-votum.ts";
import { OWNER, message, tempDir } from "./helpers.ts";
import { service } from "./service.ts";

const { PORTUNUS_SRC, VOTUM_SRC } = process.env;
const python = process.env.PORTUNUS_PYTHON ?? spawnSync("which", ["python3"], { encoding: "utf8" }).stdout.trim();
const withPortunus = skipWithoutBrowser || (PORTUNUS_SRC ? false : "set PORTUNUS_SRC to Portunus's src folder");
const withVotum = withPortunus || (VOTUM_SRC ? false : "set VOTUM_SRC to a checkout of Votum");

/** A Portunus home of its own, and a browser with a passkey enrolled in it through the page. */
async function setUp(t: TestContext, votum?: Votum) {
  const dir = tempDir(t);
  const env = { PORTUNUS_HOME: join(dir, "portunus"), PYTHONPATH: PORTUNUS_SRC!, PYTHONDONTWRITEBYTECODE: "1" };
  mkdirSync(env.PORTUNUS_HOME, { mode: 0o700 });
  const kit = await service(t, { votum, verifier: (origin) => {
    writeFileSync(join(env.PORTUNUS_HOME, "passkey-config.json"), JSON.stringify({ rp_id: "localhost", origins: [origin] }));
    return commandVerifier({ command: [python, "-m", "portunus", "passkey"], env, timeoutSeconds: 30 });
  } });
  // The command wants a person at a terminal, so the test calls the function behind it, on its own vault.
  const mint = spawnSync(python, ["-c", `from portunus import passkey; from portunus.audit import AuditChain; print(passkey.mint_code(AuditChain(), "${OWNER}")["code"])`],
    { encoding: "utf8", env: { ...env, PATH: process.env.PATH, HOME: dir } });
  assert.equal(mint.status, 0, mint.stderr);
  const browser = await openBrowser(t);
  await browser.open(`${kit.origin}/enrol`);
  await browser.type("[name=person]", OWNER);
  await browser.type("[name=code]", mint.stdout.trim());
  await browser.click("Create passkey");
  await browser.sees("has a passkey now");
  await browser.click("Sign in with passkey");
  return { ...kit, dir, env, browser, reload: async () => { await browser.open("about:blank"); await browser.open(kit.origin); } };
}

test("Portunus: enrol, sign in and approve", { skip: withPortunus }, async (t) => {
  const { browser, app, core, reload } = await setUp(t);
  await browser.sees("Nothing is waiting");
  const { body } = await app("POST", "/v1/requests", message());
  await reload();
  await browser.approve();
  await browser.sees("Approved.");
  assert.equal(core.get(body.requestId).state, "approved");
});

/** A Votum of its own, running, with its command line and a caller for an app. `live` lets approved messages be sent. */
async function startVotum(t: TestContext, { live = false } = {}) {
  const dir = join(tempDir(t), "votum");
  mkdirSync(dir, { mode: 0o700 });
  const store = join(dir, "ledger.jsonl");
  const cli = join(VOTUM_SRC!, "src/cli/votum.ts");
  const env: Record<string, string | undefined> = { ...process.env, VOTUM_STORE: store };
  if (live) {
    env.VOTUM_POLICIES = join(dir, "policies");
    mkdirSync(env.VOTUM_POLICIES, { mode: 0o700 });
    for (const name of ["message-send.json", "pr-review.json"]) {
      const shipped = JSON.parse(readFileSync(join(VOTUM_SRC!, "policies", name), "utf8"));
      const seats = shipped.seats.map((seat: any) => seat.holder === "person" ? { ...seat, voter: OWNER } : seat);
      writeFileSync(join(env.VOTUM_POLICIES, name), JSON.stringify({ ...shipped, mode: "live", seats, overruleBy: [OWNER] }));
    }
  }
  const run = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env });
    assert.equal(status, 0, stderr);
    return stdout.trim();
  };
  const start = async () => {
    const tokenFile = join(dir, "relay.token");
    writeFileSync(tokenFile, run("token", "issue", "--scope", "relay"), { mode: 0o600 });
    const port = await freePort();
    const server = spawn(process.execPath, [cli, "serve", "--port", String(port)], { env, stdio: ["ignore", "pipe", "inherit"] });
    t.after(() => server.kill());
    await new Promise((resolve) => server.stdout.once("data", resolve));
    const token = run("token", "issue", "--scope", "opener");
    const app = async (method: string, path: string, body?: object) => {
      const answer = await fetch(`http://127.0.0.1:${port}${path}`, {
        method, body: body && JSON.stringify(body), headers: { Authorization: `Bearer ${token}`, ...(body && { "Content-Type": "application/json" }) },
      });
      return { status: answer.status, body: await answer.json() as any };
    };
    return { app, relay: new Votum({ socket: `${store}.service/votum.sock`, tokenFile }) };
  };
  const trust = (portunusEnv: object) => writeFileSync(join(dir, "verifiers.json"),
    JSON.stringify({ "portunus-passkey": { command: [python, "-m", "portunus", "passkey", "verify", "--json"], env: portunusEnv, timeoutSeconds: 30 } }), { mode: 0o600 });
  return { run, start, trust };
}

const freePort = () => new Promise<number>((resolve) => {
  const probe = createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as AddressInfo; probe.close(() => resolve(port)); });
});

test("R21, Votum: its request shows in the queue, and the signed vote is recorded there", { skip: withVotum }, async (t) => {
  const { run, start, trust } = await startVotum(t);
  run("open", "--action", "portunus.access", "--subject-id", "cafe-mail", "--revision", "1", "--id", "b1");
  run("human", "request", "b1", "--seat", "owner", "--person", OWNER, "--why", "The menu mail needs the mailbox login", "--what", "Read the mailbox password once");
  const { browser, env, core } = await setUp(t, (await start()).relay);
  trust(env);
  await browser.sees("Read the mailbox password once");
  core.stop(OWNER);
  await browser.approve();
  await browser.sees("Everything is stopped");
  core.resume(OWNER, "test");
  await browser.approve();
  await browser.sees("Votum has your answer.");
  const [vote] = JSON.parse(run("result", "b1", "--json")).votes;
  assert.deepEqual([vote.voter, vote.identity.proof], [OWNER, "person"]);
  await browser.sees("Nothing is waiting");
});

const withMessages = withVotum || (existsSync(join(VOTUM_SRC!, "policies/message-send.json")) ? false : "this Votum has no messages yet");

test("Votum: a message from the app's question to its result, the history, and Stop all", { skip: withMessages }, async (t) => {
  const { run, start, trust } = await startVotum(t, { live: true });
  const { app, relay } = await start();
  const { browser, env, app: ownApp, reload } = await setUp(t, relay);
  trust(env);
  await browser.sees("Nothing is waiting");

  /** What a sending app does: open, then ask the person. */
  const ask = async (ballotId: string, to: string, over: object = {}) => {
    const thread = { id: `t-${ballotId}`, state: "s1", unanswered: true, messages: [{ from: OWNER, at: "2026-01-05", text: "Did you see my note?", mine: true }] };
    const opened = await app("POST", "/v1/ballots", {
      ballotId, subject: { action: "message.send", id: `email:${to}` }, contactType: "existing-client", about: { why: "They asked for the menu on Tuesday." }, thread,
      message: { channel: "email", account: OWNER, to: [to], cc: ["sam@example.com"], subject: "The menu", body: `Hello,\n\nthe menu for ${ballotId} is attached.`, attachments: [{ name: "menu.pdf", sha256: "d".repeat(64), size: 20480 }] },
      ...over,
    });
    assert.equal(opened.status, 201, JSON.stringify(opened.body));
    const asked = await app("POST", `/v1/ballots/${ballotId}/human-requests`, { seat: "owner", person: OWNER });
    assert.equal(asked.status, 201, JSON.stringify(asked.body));
    const { subjectHash } = asked.body.request;
    return { subjectHash, use: (threadState = "s1") => app("POST", `/v1/ballots/${ballotId}/use`, { subjectHash, threadState }), ballotId };
  };
  const approve = async () => {
    await browser.sees("has no answer yet");
    await browser.approveAnyway();
    await browser.sees("Votum has your answer.");
  };

  const first = await ask("mail-1", "priya@example.com");
  assert.equal((await first.use()).body.error.code, "not-approved");
  await reload();
  for (const text of ["Email to priya@example.com", "sam@example.com", "the menu for mail-1 is attached", "menu.pdf (20 KB)", "has no answer yet", "Did you see my note?"]) await browser.sees(text);
  await browser.approve();
  await browser.sees("Your last message is still unanswered.");
  assert.equal((await first.use()).body.error.code, "not-approved", "one press is not enough");
  await browser.click("Back");
  await approve();
  const used = await first.use();
  assert.deepEqual([used.status, used.body.message.body], [200, "Hello,\n\nthe menu for mail-1 is attached."]);
  assert.equal((await first.use()).body.error.code, "already-used");
  assert.equal((await app("POST", "/v1/ballots/mail-1/result", { outcome: "sent", reference: "mail-77" })).status, 200);

  const { subjectHash } = await ask("mail-2", "ben@example.com", { thread: undefined, newConversation: true });
  await reload();
  await browser.sees("The app says there is none yet");
  assert.equal((await app("POST", "/v1/ballots/mail-2/evidence", { subjectHash, kind: "spelling", status: "fail" })).status, 200);
  await browser.approve();
  await browser.sees("A check failed since you were asked");
  await browser.click("Refuse");
  await browser.type(".actions textarea", "Ben is a friend, not a customer");
  await browser.click("Refuse");
  await browser.sees("Votum has your answer.");

  const moved = await ask("mail-3", "lena@example.com");
  await reload();
  await approve();
  assert.equal((await moved.use("s2")).body.error.code, "thread-changed");

  await ownApp("POST", "/v1/requests", message({ content: { to: ["kim@example.com"] } }));
  await browser.click("History");
  await browser.sees("Email to kim@example.com");
  assert.deepEqual(await browser.run(`[...document.querySelectorAll(".history > li:has(.pill)")].map((row) => [row.querySelector(".what").innerText, row.querySelector(".pill").innerText.replace(/^\\W+/, ""), !!row.querySelector(".tag")])`), [
    ["Email to kim@example.com", "Waiting", false], ["Email to lena@example.com", "Cancelled", true], ["Email to ben@example.com", "Refused", true], ["Email to priya@example.com", "Sent", true],
  ]);
  const open = async (to: string) => { await browser.run(`[...document.querySelectorAll(".history a")].find((a) => a.innerText.includes("${to}")).click()`); };
  await open("lena@example.com");
  await browser.sees("Refused, because the conversation had changed.");
  await browser.sees("The approval no longer counts");
  await browser.click("Back to history");
  await browser.sees("Email to kim@example.com");
  await open("priya@example.com");
  for (const text of [`Approved by ${OWNER}`, "accepted: unanswered", "Used by the app", "Result: sent", "mail-77", "it was used already", "message-send version 1, live"]) await browser.sees(text);

  const last = await ask("mail-4", "mia@example.com");
  await reload();
  await browser.click("Next");
  await browser.sees("the menu for mail-4 is attached");
  await approve();
  await browser.click("Stop all");
  await browser.sees("Votum is stopped too.");
  assert.equal((await last.use()).body.error.code, "stopped");
  await browser.click("Resume with passkey");
  await browser.sees("Votum stays stopped");
  assert.equal((await last.use()).body.error.code, "stopped", "Human Review can't resume Votum");
  await browser.click("History");
  await browser.sees("Votum has been stopped since");
  run("resume");
  assert.equal((await last.use()).status, 200);
  await ask("mail-5", "mia@example.com");
  await reload();
  await browser.click("Next");
  await browser.sees("the menu for mail-5 is attached");
  await browser.sees("may have been sent already. The app never said what came of it.");
  assert.deepEqual(browser.errors, []);
});

const withPanel = withVotum || (existsSync(join(VOTUM_SRC!, "docs/contracts/merge-panel.md")) ? false : "this Votum has no merge panel yet");

test("Votum: a panel says no, and the owner says no to one pull request and yes to another", { skip: withPanel }, async (t) => {
  const { run, start, trust } = await startVotum(t, { live: true });
  const { browser, env, reload } = await setUp(t, (await start()).relay);
  trust(env);
  await browser.sees("Nothing is waiting");
  const ask = (id: string) => {
    run("open", "--id", id, "--action", "github.merge_pr", "--subject-id", `example/cafe#${id}`, "--revision", "4f2a9c", "--title", `Menu ${id}`,
      "--attribute", 'builders:=["menu-agent"]', "--attribute", "baseRef=dev", "--context", "baseSha=one",
      "--fact", "tier=light", "--fact", "userFacing:=false", "--fact", "humanRequested:=false",
      "--why", "The café wants its menu online by Friday.", "--what", `Merge pull request ${id}`, "--link", `Pull request ${id}=https://github.example/cafe/pull/${id}`);
    const { subjectHash } = JSON.parse(run("result", id, "--json"));
    const at = ["--subject-hash", subjectHash];
    run("evidence", id, "--kind", "check.verify", "--status", "pass", "--context", "baseSha=one", ...at);
    run("vote", id, "--seat", "architect", "--voter", "architect@model", "--choice", "for", "--rationale", "Small and clear", ...at);
    run("vote", id, "--seat", "qa", "--voter", "qa@model", "--choice", "against", "--rationale", "No test", "--finding", "85:No test for prices", ...at);
    run("human", "request", id, "--asks", "overrule", "--person", OWNER);
  };
  const result = (id: string) => JSON.parse(run("result", id, "--json"));

  ask("7");
  await reload();
  for (const text of ["The last word is yours", "qa vetoed.", "Group panel: 1 for, 1 against", "qa (qa@model): against. No test", "No test for prices", "Pull request 7"]) await browser.sees(text);
  await browser.click("Keep it blocked");
  await browser.sees("Votum has your answer.");
  assert.deepEqual([result("7").outcome, result("7").reasons.some((r: any) => r.code === "overrule-refused")], [false, true]);

  ask("8");
  await reload();
  await browser.sees("Merge pull request 8");
  await browser.until(`((next) => { if (next.innerText.startsWith("Read on")) next.click(); return next.innerText === "Let it through"; })(document.querySelector(".actions .primary"))`);
  await browser.click("Let it through");
  await browser.type(".actions textarea", "The test comes on Monday");
  await browser.click("Let it through");
  await browser.sees("Votum has your answer.");
  assert.deepEqual([result("8").state, result("8").outcome], ["decided", true]);

  await browser.click("History");
  await browser.sees("You kept it blocked");
  await browser.sees("Let through");
  assert.deepEqual(browser.errors, []);
});

test("Votum's test vectors: every request can be shown, and the payloads give the same hash", { skip: withMessages }, async (t) => {
  const { requests, payloads: signed, hiddenCharacters } = JSON.parse(readFileSync(join(VOTUM_SRC!, "docs/contracts/message-send.vectors.json"), "utf8"));
  assert.deepEqual(JSON.parse(readFileSync(new URL("hidden-characters.json", import.meta.url), "utf8")), hiddenCharacters);
  const fake = await fakeVotum(t);
  for (const { request, requestHash } of requests) assert.equal(fake.add(request).requestHash, requestHash);
  assert.deepEqual((await fake.votum.list()).map(({ requestHash, problem }) => [requestHash, problem]), requests.map(({ requestHash }: any) => [requestHash, undefined]));
  for (const { payload, payloadHash } of signed) assert.equal(hashOf(payloads.answer(payload)), payloadHash);
});
