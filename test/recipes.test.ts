// Each recipe in guide/recipes.md, run as written against a real service.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import type { Engine } from "../src/engine.ts";
import { OWNER, tempDir } from "./helpers.ts";
import { service } from "./service.ts";

const repo = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const recipe = (name: string) => `${repo}/examples/recipes/${name}`;
const KINDS = ["deploy.release", "invoice.pay"];

/** Runs a process to the end and gives its exit code and output. */
function run(command: string, args: string[], { env, cwd }: { env: Record<string, string>; cwd?: string }) {
  const child = spawn(command, args, { env: { ...process.env, ...env }, cwd });
  let stdout = "", stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => child.on("close", (code) => resolve({ code: code ?? -1, stdout, stderr })));
}

/** Answers the next request as the person would, once it has arrived. */
async function answer(core: Engine, choice: "approve" | "reject") {
  for (let i = 0; i < 200; i += 1) {
    const waiting = [...core.entries.values()].find((entry) => entry.state === "pending");
    if (waiting) {
      core.answer(waiting.request.requestId, OWNER, { requestHash: waiting.requestHash, choice, ...(choice === "reject" && { reason: "Not today" }) }, "p");
      return waiting;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("No request arrived.");
}

const setUp = async (t: TestContext) => {
  const { origin, token, core } = await service(t, { kinds: KINDS });
  return { core, dir: tempDir(t), env: { HUMAN_REVIEW_URL: origin, HUMAN_REVIEW_TOKEN: token } };
};

test("recipe: a shell script runs the command only after it was approved", async (t) => {
  const { core, dir, env } = await setUp(t);
  const command = [recipe("approve-then-run.sh"), "Release version 2.4 to the shop today.", "--", "node", "-e", "require('fs').writeFileSync('ran', process.argv[1])", "it's 2.4"];
  const running = run("sh", command, { env, cwd: dir });
  const asked = await answer(core, "approve");
  const { code, stderr } = await running;
  assert.equal(code, 0, stderr);
  assert.equal(readFileSync(`${dir}/ran`, "utf8"), "it's 2.4");
  assert.deepEqual(asked.request.content, {
    type: "fields", title: "Run node", fields: [
      { label: "Command", value: `node -e 'require('\\''fs'\\'').writeFileSync('\\''ran'\\'', process.argv[1])' 'it'\\''s 2.4'`, format: "code" },
      { label: "Folder", value: realpathSync(dir), format: "code" },
    ],
  });
  assert.equal(execFileSync("sh", ["-c", `printf '%s\\n' ${asked.request.content.type === "fields" ? asked.request.content.fields[0].value.replace(/^node -e /, "") : ""}`]).toString(),
    "require('fs').writeFileSync('ran', process.argv[1])\nit's 2.4\n", "the person sees the command as the shell runs it");
  assert.equal(core.get(asked.request.requestId).result!.outcome, "sent");

  const refused = run("sh", [recipe("approve-then-run.sh"), "Release version 2.5 to the shop today.", "--", "touch", "refused"], { env, cwd: dir });
  await answer(core, "reject");
  const after = await refused;
  assert.equal(after.code, 1);
  assert.match(after.stderr, /Not approved, so nothing ran/);
  assert.throws(() => readFileSync(`${dir}/refused`));
});

test("recipe: the approved command doesn't get the token, and keeps its exit code when the result can't be reported", async (t) => {
  const { core, dir, env } = await setUp(t);
  const command = `printf '%s' "\${HUMAN_REVIEW_TOKEN-none}" > token; exit 7`;
  const running = run("sh", [recipe("approve-then-run.sh"), "Release version 2.6 to the shop today.", "--", "sh", "-c", command], { env, cwd: dir });
  const asked = await answer(core, "approve");
  assert.equal((await running).code, 7);
  assert.equal(readFileSync(`${dir}/token`, "utf8"), "none");
  assert.equal(core.get(asked.request.requestId).result!.outcome, "failed");

  // The app is removed while the command runs, so its result can't be reported.
  const late = run("sh", [recipe("approve-then-run.sh"), "Release version 2.7 to the shop today.", "--", "sh", "-c", "touch started; while [ ! -e go ]; do sleep 0.05; done"], { env, cwd: dir });
  await answer(core, "approve");
  for (let i = 0; !existsSync(`${dir}/started`) && i < 400; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  core.removeApp(OWNER, [...core.apps.keys()][0], "p");
  writeFileSync(`${dir}/go`, "");
  const { code, stderr } = await late;
  assert.equal(code, 0, stderr);
  assert.match(stderr, /ran and ended with 0, but this could not be reported/);
});

test("recipe: the CI step deploys only after approval, and asking again doesn't ask twice", async (t) => {
  const { core, dir, env } = await setUp(t);
  const workflow = readFileSync(recipe("github-actions.yml"), "utf8");
  const step = workflow.slice(workflow.indexOf("- name: Deploy after approval"));
  const line = step.match(/^ +run: '(.*)'$/m)![1].replaceAll("''", "'");
  const named = [...step.matchAll(/^ {10}(HUMAN_REVIEW_\w+):/gm)].map(([, name]) => name);
  assert.deepEqual(named, ["HUMAN_REVIEW_TOKEN", "HUMAN_REVIEW_DIR", "HUMAN_REVIEW_KEY"]);
  writeFileSync(`${dir}/deploy.sh`, "#!/bin/sh\necho \"$1\" >> deployed\n", { mode: 0o755 });
  const ci = { ...env, HUMAN_REVIEW_DIR: repo, HUMAN_REVIEW_KEY: "deploy-77-1", GITHUB_SHA: "9f1c2ab", GITHUB_REF_NAME: "main", CI: "true" };

  const running = run("sh", ["-c", line], { env: ci, cwd: dir });
  const asked = await answer(core, "approve");
  const { code, stderr } = await running;
  assert.equal(code, 0, stderr);
  assert.equal(readFileSync(`${dir}/deployed`, "utf8"), "9f1c2ab\n");
  assert.equal(asked.request.why, "Deploy 9f1c2ab to production. It was pushed to main.");

  const rerun = await run("sh", ["-c", line], { env: ci, cwd: dir });
  assert.equal(rerun.code, 1, "a re-run of the same job gets the same, used request");
  assert.equal(readFileSync(`${dir}/deployed`, "utf8"), "9f1c2ab\n");
  assert.equal(core.entries.size, 1);
});

test("recipe: an agent's MCP config starts a server that asks", async (t) => {
  const { core, env } = await setUp(t);
  const { mcpServers } = JSON.parse(readFileSync(recipe("mcp.json"), "utf8"));
  const server = mcpServers["human-review"];
  const expand = (text: string) => text.replace("/path/to/human-review", repo).replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (_, name, fallback) => ({ ...process.env, ...env } as Record<string, string | undefined>)[name] ?? fallback ?? "");
  const child = spawn(server.command, server.args.map(expand), {
    env: { ...process.env, ...Object.fromEntries(Object.entries(server.env).map(([key, value]) => [key, expand(value as string)])) },
  });
  t.after(() => { child.kill(); });
  const lines: any[] = [];
  child.stdout.on("data", (chunk) => lines.push(...chunk.toString().trim().split("\n").map((line: string) => JSON.parse(line))));
  const send = (id: number, method: string, params: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  send(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  send(2, "tools/call", { name: "ask_for_approval", arguments: {
    kind: "deploy.release", why: "The agent finished the release notes and tests pass.",
    content: { type: "fields", title: "Release 2.4", fields: [{ label: "Version", value: "2.4" }] },
  } });
  for (let i = 0; lines.length < 2 && i < 200; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(lines.find((one) => one.id === 2)?.result.structuredContent.state, "pending");
  assert.equal(core.entries.size, 1);
});

const python = (() => { try { execFileSync("python3", ["--version"]); return true; } catch { return false; } })();

test("recipe: a Python app over HTTP pays only what was approved", { skip: python ? false : "needs python3" }, async (t) => {
  const { core, env } = await setUp(t);
  const running = run("python3", ["-I", recipe("ask.py")], { env });
  const asked = await answer(core, "approve");
  const { code, stdout, stderr } = await running;
  assert.equal(code, 0, stderr);
  assert.equal(asked.request.kind, "invoice.pay");
  assert.equal(stdout.trim(), `Paying: ${JSON.stringify({ "Pay to": "Green Grocer Ltd", Amount: "EUR 1,240.00", IBAN: "DE89 3704 0044 0532 0130 00" }).replaceAll('":"', '": "').replaceAll('","', '", "')}`);
  assert.equal(core.get(asked.request.requestId).result!.outcome, "sent");

  const refused = run("python3", ["-I", recipe("ask.py")], { env: { ...env, HUMAN_REVIEW_TIMEOUT: "0" } });
  const again = await refused;
  assert.notEqual(again.code, 0, "the same key gives the used request, so nothing is paid twice");
  assert.match(again.stderr, /Not paid\. used/);
});

test("quickstart: the demo prints a token and a command that files a first request", async (t) => {
  const port = await new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => { const { port } = probe.address() as AddressInfo; probe.close(() => resolve(port)); });
  });
  const demo = spawn(process.execPath, [`${repo}/examples/demo.ts`], { env: { ...process.env, PORT: String(port) } });
  t.after(() => { demo.kill("SIGTERM"); });
  let printed = "";
  demo.stdout.on("data", (chunk) => { printed += chunk; });
  for (let i = 0; !printed.includes("approve-then-run") && i < 400; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  const [exported, command] = printed.trim().split("\n").slice(-2);
  const env = Object.fromEntries([...exported.matchAll(/(HUMAN_REVIEW_\w+)=(\S+)/g)].map(([, name, value]) => [name, value]));
  assert.equal(env.HUMAN_REVIEW_URL, `http://localhost:${port}`);
  const { code, stderr } = await run("sh", ["-c", command], { env: { ...env, HUMAN_REVIEW_TIMEOUT: "0" }, cwd: repo });
  assert.match(stderr, /Asked for approval: [\w-]+\. Waiting/, "the token works and the request is filed");
  assert.equal(code, 1, "nobody answered within no time, so nothing ran");
});
