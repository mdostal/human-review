// The page in a real browser, with the real Portunus and the real Votum.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { commandVerifier } from "../src/verifier.ts";
import { Votum } from "../src/votum.ts";
import { openBrowser, skipWithoutBrowser } from "./browser.ts";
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

test("R21, Votum: its request shows in the queue, and the signed vote is recorded there", { skip: withVotum }, async (t) => {
  const store = join(tempDir(t), "votum/ledger.jsonl");
  mkdirSync(join(store, ".."), { mode: 0o700 });
  const cli = join(VOTUM_SRC!, "src/cli/votum.ts");
  const env = { ...process.env, VOTUM_STORE: store };
  const votum = (...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env });
    assert.equal(status, 0, stderr);
    return stdout.trim();
  };
  votum("open", "--action", "portunus.access", "--subject-id", "cafe-mail", "--revision", "1", "--id", "b1");
  votum("human", "request", "b1", "--seat", "owner", "--person", OWNER, "--why", "The menu mail needs the mailbox login", "--what", "Read the mailbox password once");
  const tokenFile = join(store, "../relay.token");
  writeFileSync(tokenFile, votum("token", "issue", "--scope", "relay"), { mode: 0o600 });
  const server = spawn(process.execPath, [cli, "serve", "--port", String(20000 + (process.pid % 20000))], { env, stdio: ["ignore", "pipe", "inherit"] });
  t.after(() => server.kill());
  await new Promise((resolve) => server.stdout.once("data", resolve));

  const { browser, env: portunusEnv, core } = await setUp(t, new Votum({ socket: `${store}.service/votum.sock`, tokenFile }));
  writeFileSync(join(store, "../verifiers.json"), JSON.stringify({ "portunus-passkey": { command: [python, "-m", "portunus", "passkey", "verify", "--json"], env: portunusEnv, timeoutSeconds: 30 } }), { mode: 0o600 });
  await browser.sees("Read the mailbox password once");
  core.stop(OWNER);
  await browser.approve();
  await browser.sees("Everything is stopped");
  core.resume(OWNER, "test");
  await browser.approve();
  await browser.sees("Votum has your answer.");
  const [vote] = JSON.parse(votum("result", "b1", "--json")).votes;
  assert.deepEqual([vote.voter, vote.identity.proof], [OWNER, "person"]);
  await browser.sees("Nothing is waiting");
  await browser.click("History");
  await browser.until(`/Items from Votum are missing|portunus.access/.test(document.querySelector("main").innerText)`, "Votum's items, or a notice with a version that has no history");
  await browser.click("Stop all");
  await browser.until(`/Votum is stopped too|Votum is NOT stopped/.test(document.body.innerText)`);
});
