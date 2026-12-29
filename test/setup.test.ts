import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { writeConfig } from "../src/config.ts";
import { Passkeys, makeCode, readPasskeys } from "../src/passkeys.ts";
import { setupHandler } from "../src/setup.ts";
import { loginEntry, loginFile, loginOff, loginOn } from "../src/login.ts";
import { AGENT_MARKERS, agentTerminal, running, startService, stopService } from "../src/start.ts";
import { authenticator } from "./authenticator.ts";
import { MINUTE, OWNER, tempDir } from "./helpers.ts";
import { freePort } from "./service.ts";

const run = promisify(execFile);
const CLI = join(import.meta.dirname, "../src/cli.ts");
/** This process may itself run under an agent, so the child gets an environment without the signs of one. */
const personEnv = (home: string, more: Record<string, string> = {}) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !AGENT_MARKERS.includes(name))), HUMAN_REVIEW_HOME: home, ...more,
});

/** The setup page's server, as `serve` runs it before anybody owns Human Review. */
async function setupServer(t: TestContext) {
  const home = tempDir(t);
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  let now = Date.UTC(2026, 11, 29, 14);
  const passkeys = new Passkeys({ home, origins: [origin], now: () => now });
  const finished: string[] = [];
  const server = createServer(setupHandler({ origin, passkeys, finished: (owner) => finished.push(owner), now: () => now }));
  await new Promise<void>((resolve) => { server.listen(port, "127.0.0.1", resolve); });
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { Origin: origin }) => {
    const response = await fetch(origin + path, { method, redirect: "manual", body: body && JSON.stringify(body), headers: { ...(body !== undefined && { "Content-Type": "application/json" }), ...headers } });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: text.startsWith("{") ? JSON.parse(text) : text };
  };
  const code = () => makeCode(home, { purpose: "setup", person: null, origin, now });
  const finish = async (name: string, setupCode: string, device = authenticator()) => {
    const begun = await call("POST", "/api/setup/begin", { name, code: setupCode });
    if (begun.status !== 200) return begun;
    return call("POST", "/api/setup/finish", { name, code: setupCode, registrationId: begun.body.registrationId, credential: device.create(begun.body.publicKey, { origin }) });
  };
  return { home, port, origin, call, code, finish, finished, later: (ms: number) => { now += ms; } };
}

/** The browser runs on its own, so its note may come a moment after start has finished. */
async function lastOpened(file: string, lines = 1) {
  for (let tries = 0; tries < 50; tries += 1) {
    const seen = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
    if (seen.length >= lines) return seen[lines - 1];
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("The browser wasn't opened.");
}

test("setup refuses without the code, with a used one, an old one, and once somebody has a passkey", async (t) => {
  const { call, code, finish, finished, later } = await setupServer(t);
  assert.equal((await call("POST", "/api/setup/begin", { name: OWNER })).status, 400);
  assert.equal((await finish(OWNER, "x".repeat(22))).status, 422);

  const old = code();
  later(10 * MINUTE + 1);
  assert.equal((await finish(OWNER, old)).status, 422, "older than 10 minutes");

  const good = code();
  const done = await finish(` ${OWNER} `, good);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual(finished, [OWNER], "the name is trimmed");
  assert.match(done.headers.get("set-cookie")!, /^human-review=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict/);

  assert.equal((await finish("eve@example.com", good)).status, 422, "used up");
  assert.throws(code, { code: "set-up-already" });
  assert.deepEqual(finished, [OWNER]);
});

test("setup: only the page itself, at localhost, and apps wait until it is done", async (t) => {
  const { call, port, origin, code } = await setupServer(t);
  assert.equal((await call("POST", "/api/setup/begin", { name: OWNER, code: code() }, { Origin: "https://evil.example.com" })).status, 403);
  assert.equal((await call("POST", "/api/setup/begin", { name: OWNER, code: code() }, {})).status, 403);
  assert.equal((await call("POST", "/v1/requests", {}, {})).status, 503);
  assert.equal((await call("GET", "/health")).body.error.code, "not-set-up");
  assert.deepEqual((await call("GET", "/api/setup")).body, { setup: "needed", passkeys: "built-in" });
  assert.equal((await call("GET", "/setup")).status, 200);

  // At 127.0.0.1 the page moves to localhost, where the passkey belongs. The API doesn't answer there.
  const moved = await fetch(`http://127.0.0.1:${port}/setup`, { redirect: "manual" });
  assert.equal(moved.status, 302);
  assert.equal(moved.headers.get("location"), `${origin}/setup`);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/setup`)).status, 403);
});

test("start in an agent's terminal explains and does nothing", { skip: process.platform === "win32" }, async (t) => {
  const home = tempDir(t);
  assert.equal(agentTerminal({ CLAUDECODE: "1" }), "CLAUDECODE");
  assert.equal(agentTerminal({}), null);
  for (const marker of ["CLAUDECODE", "CODEX_SANDBOX", "CURSOR_AGENT"]) {
    const failed = await run(process.execPath, [CLI, "start", "--port", String(await freePort())], { env: personEnv(home, { [marker]: "1" }) }).catch((error) => error);
    assert.equal(failed.code, 3);
    assert.match(failed.stderr, new RegExp(`${marker} set`));
    assert.match(failed.stderr, /Run it yourself/);
  }
  assert.deepEqual(readdirSync(home), [], "no code, no service, no files");

  const link = await run(process.execPath, [CLI, "setup-link"], { env: personEnv(home) }).catch((error) => error);
  assert.equal(link.code, 3, "no terminal of a person: the link isn't printed");
  assert.doesNotMatch(link.stdout + link.stderr, /code=/);
});

test("start: the code goes only to the browser, and finishing setup signs the owner in", { skip: process.platform === "win32" }, async (t) => {
  const home = tempDir(t);
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  // A browser that only writes down what it was asked to open.
  const tools = tempDir(t);
  const browser = join(tools, "browser.sh");
  const opened = join(tools, "opened.txt");
  writeFileSync(browser, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${opened}'\n`);
  chmodSync(browser, 0o755);
  t.after(() => {
    const pid = existsSync(join(home, "service.pid")) && Number(readFileSync(join(home, "service.pid"), "utf8"));
    if (pid) try { process.kill(pid); } catch {}
  });

  const loginFile = join(tools, "login-entry");
  const started = await run(process.execPath, [CLI, "start", "--port", String(port)], { env: personEnv(home, { HUMAN_REVIEW_BROWSER: browser, HUMAN_REVIEW_LOGIN_FILE: loginFile }) });
  assert.match(started.stdout, /browser opened the setup page/);
  assert.match(started.stdout, /^It starts when you log in\. To stop that: human-review login off$/m);
  // Each system writes its own format (a plist, a desktop entry, a .cmd); all of them run serve on this port.
  assert.match(readFileSync(loginFile, "utf8").replace(/<[^>]+>/g, " "), new RegExp(`serve\\W+--port\\W+${port}\\b`));
  const link = new URL((await lastOpened(opened)).trim());
  assert.equal(link.origin + link.pathname + link.search, `${origin}/setup`, "the code is only after #");
  const code = new URLSearchParams(link.hash.slice(1)).get("code")!;
  assert.match(code, /^[\w-]{22}$/);

  const page = { Origin: origin, "Content-Type": "application/json" };
  const device = authenticator();
  const begun = await (await fetch(`${origin}/api/setup/begin`, { method: "POST", headers: page, body: JSON.stringify({ name: OWNER, code }) })).json();
  const done = await fetch(`${origin}/api/setup/finish`, { method: "POST", headers: page, body: JSON.stringify({ name: OWNER, code, registrationId: begun.registrationId, credential: device.create(begun.publicKey, { origin }) }) });
  assert.equal(done.status, 200, await done.clone().text());
  const cookie = done.headers.get("set-cookie")!.split(";")[0];

  // The same address is now the service, and the browser that set it up is signed in.
  let me: any;
  for (let tries = 0; tries < 50 && !me?.person; tries += 1) {
    me = await (await fetch(`${origin}/api/me`, { headers: { Cookie: cookie } })).json();
    if (!me.person) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(me.person, OWNER);
  assert.equal(me.owner, true);
  assert.equal(JSON.parse(readFileSync(join(home, "config.json"), "utf8")).owner, OWNER);

  // Running start again opens the page and makes no new code.
  const again = await run(process.execPath, [CLI, "start", "--port", String(port)], { env: personEnv(home, { HUMAN_REVIEW_BROWSER: browser, HUMAN_REVIEW_LOGIN_FILE: loginFile }) });
  assert.match(again.stdout, /is set up/);
  assert.equal((await lastOpened(opened, 2)).trim(), origin);

  for (const [where, text] of [["start's output", started.stdout + started.stderr + again.stdout + again.stderr], ...["service.log", "log.jsonl", "enrol-codes.json", "config.json"].map((file) => [file, readFileSync(join(home, file), "utf8")])]) {
    assert.ok(!text.includes(code), `the code is in ${where}`);
  }
});

test("start at login: an entry for each system that runs serve with these files, and off stays off", (t) => {
  const home = tempDir(t);
  const user = "/Users/ann";
  assert.equal(loginFile({ platform: "darwin", home, user, env: {} }), "/Users/ann/Library/LaunchAgents/io.github.mdostal.human-review.plist");
  assert.equal(loginFile({ platform: "linux", home, user, env: {} }), "/Users/ann/.config/autostart/human-review.desktop");
  assert.match(loginFile({ platform: "win32", home, user, env: { APPDATA: "C:\\Users\\ann\\AppData\\Roaming" } }), /Startup.human-review\.cmd$/);

  const mac = loginEntry({ platform: "darwin", home: "/Users/ann/R&D" }, 7806, "/usr/local/bin/node", "/opt/hr/src/cli.ts");
  assert.match(mac, /<string>\/usr\/local\/bin\/node<\/string>\s*<string>\/opt\/hr\/src\/cli\.ts<\/string>\s*<string>serve<\/string>\s*<string>--port<\/string>\s*<string>7806<\/string>/);
  assert.match(mac, /<key>HUMAN_REVIEW_HOME<\/key><string>\/Users\/ann\/R&amp;D<\/string>/);
  const linux = loginEntry({ platform: "linux", home: "/home/ann/a b" }, 7806, "/usr/bin/node", "/opt/h$r/cli.ts");
  assert.match(linux, /^Exec=env "HUMAN_REVIEW_HOME=\/home\/ann\/a b" "\/usr\/bin\/node" "\/opt\/h\\\$r\/cli\.ts" "serve" "--port" "7806"$/m);
  const windows = loginEntry({ platform: "win32", home: "C:\\hr" }, 7806, "C:\\node\\node.exe", "C:\\hr\\cli.ts");
  assert.equal(windows, '@echo off\r\nset "HUMAN_REVIEW_HOME=C:\\hr"\r\nstart "Human Review" /min "C:\\node\\node.exe" "C:\\hr\\cli.ts" "serve" "--port" "7806"\r\n');
  assert.throws(() => loginEntry({ platform: "win32", home: "C:\\100%" }, 7806, "node.exe", "cli.ts"), /can't start at login/);

  const file = join(tempDir(t), "entry");
  const login = { home, env: { HUMAN_REVIEW_LOGIN_FILE: file } };
  assert.equal(loginOn(login, 7806), file);
  assert.ok(existsSync(file));
  loginOff(login);
  assert.ok(!existsSync(file));
  assert.equal(loginOn(login, 7806), null, "start doesn't turn it on again");
  assert.ok(!existsSync(file));
  assert.equal(loginOn(login, 7806, { force: true }), file, "login on does");
});

test("start: a port in use by another program is named, and nothing is set up on it", async (t) => {
  const home = tempDir(t);
  const port = await freePort();
  // Another program that answers 404 and JSON, as many do. It is not Human Review.
  const other = createServer((_, response) => { response.writeHead(404, { "Content-Type": "application/json" }).end('{"setup":"done"}'); });
  await new Promise<void>((resolve) => { other.listen(port, "127.0.0.1", resolve); });
  t.after(() => { other.closeAllConnections(); other.close(); });
  assert.equal(await running(port), null);
  await assert.rejects(startService(home, port), { message: `Port ${port} is in use by another program. Run human-review start --port ${port + 1}.` });

  const tools = tempDir(t);
  const opened = join(tools, "opened.txt");
  // A browser that writes down what it was asked to open, so that "no browser" is a real check. Windows has no sh.
  const browser = join(tools, "browser.sh");
  writeFileSync(browser, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${opened}'\n`);
  chmodSync(browser, 0o755);
  const env = personEnv(home, { HUMAN_REVIEW_BROWSER: process.platform === "win32" ? join(tools, "no-browser") : browser, HUMAN_REVIEW_LOGIN_FILE: join(tools, "login-entry") });
  const failed = await run(process.execPath, [CLI, "start", "--port", String(port)], { env }).catch((error) => error);
  assert.equal(failed.code, 1);
  assert.match(failed.stderr, new RegExp(`Port ${port} is in use by another program\\. Run human-review start --port ${port + 1}\\.`));
  assert.doesNotMatch(failed.stdout, /setup page/);
  assert.ok(!existsSync(join(tools, "login-entry")), "no start at login");
  assert.ok(!existsSync(join(home, "enrol-codes.json")), "no setup code");
  assert.ok(!existsSync(opened), "no browser");
});

test("stopping: only the serve noted in service.pid is stopped, and its note goes with it", { skip: process.platform === "win32" }, async (t) => {
  const home = tempDir(t);
  const port = await freePort();
  // A note that names another program stops nothing.
  const sleeper = spawn("sleep", ["30"], { stdio: "ignore" });
  t.after(() => sleeper.kill());
  writeFileSync(join(home, "service.pid"), `${sleeper.pid}\n`);
  assert.equal(await stopService(home, port), false);
  assert.equal(sleeper.exitCode, null, "the other program still runs");

  const pid = await startService(home, port);
  t.after(() => { try { process.kill(pid); } catch {} });
  assert.deepEqual(await running(port), { setup: "needed" });
  assert.equal(readFileSync(join(home, "service.pid"), "utf8").trim(), String(pid), "serve notes itself");
  assert.equal(await stopService(home, port), true);
  assert.equal(await running(port), null);
  for (let tries = 0; tries < 50 && existsSync(join(home, "service.pid")); tries += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(!existsSync(join(home, "service.pid")), "the note is removed when it stops");
});

test("after a move with the built-in check, start opens the owner's passkey page at the new address", { skip: process.platform === "win32" }, async (t) => {
  const home = tempDir(t);
  const port = await freePort();
  const local = `http://localhost:${port}`;
  const tailnet = "https://cafe.example-tailnet.ts.net";
  writeConfig({ owner: OWNER, origin: local, port, verifier: {} }, home);
  const passkeys = new Passkeys({ home, origins: [local] });
  const code = makeCode(home, { purpose: "setup", person: null, origin: local });
  const begun = await passkeys.registerBegin({ person: OWNER, code });
  await passkeys.registerFinish({ person: OWNER, code, registrationId: begun.registrationId, credential: authenticator().create(begun.publicKey, { origin: local }) });
  const tools = tempDir(t);
  const browser = join(tools, "browser.sh");
  const opened = join(tools, "opened.txt");
  writeFileSync(browser, `#!/bin/sh\nprintf '%s\\n' "$1" >> '${opened}'\n`);
  chmodSync(browser, 0o755);
  t.after(() => {
    const pid = existsSync(join(home, "service.pid")) && Number(readFileSync(join(home, "service.pid"), "utf8"));
    if (pid) try { process.kill(pid); } catch {}
  });
  const env = personEnv(home, { HUMAN_REVIEW_BROWSER: browser, HUMAN_REVIEW_LOGIN_FILE: join(tools, "login-entry") });

  const moved = await run(process.execPath, [CLI, "move", "--origin", tailnet], { env });
  assert.match(moved.stdout, /Run human-review start/);
  assert.doesNotMatch(moved.stdout, /portunus/i, "the built-in check needs no Portunus steps");

  await run(process.execPath, [CLI, "start"], { env });
  const link = new URL((await lastOpened(opened)).trim());
  assert.equal(link.origin + link.pathname, `${tailnet}/enrol`);
  const fragment = new URLSearchParams(link.hash.slice(1));
  assert.equal(fragment.get("person"), OWNER, "the link is for the owner, nobody new");
  assert.deepEqual(readPasskeys(home).map((key) => key.origin), [local]);
});
