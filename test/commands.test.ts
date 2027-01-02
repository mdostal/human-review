import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { after, hold, listed, matches, type State } from "../guard/commands.ts";
import { HumanReview } from "../src/client.ts";
import { appAccess } from "../src/config.ts";
import type { Engine } from "../src/engine.ts";
import { OWNER, tempDir } from "./helpers.ts";
import { freePort, service } from "./service.ts";

const hook = fileURLToPath(new URL("../guard/commands.ts", import.meta.url));
const LIST = listed("npm publish, git push");
const bash = (command: string, tool_use_id = "toolu_1") => ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id, cwd: "/work/app" });
const pending = (core: Engine) => [...core.entries.values()].map((entry) => core.current(entry)).filter((entry) => entry.state === "pending");
const answer = (core: Engine, choice: "approve" | "reject") => {
  const [entry] = pending(core);
  core.answer(entry.request.requestId, OWNER, { requestHash: entry.requestHash, choice, ...(choice === "reject" && { reason: "No." }) }, "proof");
};

test("a listed command is found however it is written, and what isn't listed isn't held", () => {
  for (const held of [
    "npm publish", "npm publish --dry-run", "  npm   publish", "sudo npm publish", "NPM_TOKEN=x npm --tag next publish", "/usr/local/bin/npm publish",
    "cd pkg && npm publish", "true; npm publish", "echo hi | npm publish", "(npm publish)", "$(npm publish)", "`npm publish`", "bash -c 'npm publish'",
    'sh -c "npm publish --access public"', "n\\pm pub\\lish", "npm publish>out.txt", "npm test\nnpm publish", "git -C repo push origin main", "git push --force",
    "xargs git push", 'git commit -m "push it"',
    // A backslash before a newline joins the lines, as in a shell.
    "npm \\\npublish --dry-run", "npm --registry https://registry.example \\\n  publish --access public", "git -C /some/long/path \\\n  push origin main",
    "npm publish \\\n --access public", "git push \\\n origin main", "npm \\\r\npublish", "np\\\nm publish", "npm $'publish'", 'npm $"publish"',
    // npm runs an abbreviation that is unambiguous, such as `npm pub`, as the whole command.
    "npm pub --dry-run", "npm publ", "npm p", "git pu origin main",
  ]) assert.ok(matches(held, LIST), held);
  for (const fine of ["npm test", "npm run build", "npm pack", "publish npm", "git status", "git pull", "echo npm; echo publish", "pushd dir", "ls publish", "pnpm publish", "git -C / status", "git log -p"]) {
    assert.equal(matches(fine, LIST), null, fine);
  }
  assert.deepEqual(listed(' ["npm publish", "cargo  publish"] '), [["npm", "publish"], ["cargo", "publish"]]);
  assert.deepEqual(listed("npm publish\ngit push,,"), [["npm", "publish"], ["git", "push"]]);
  assert.deepEqual(listed(""), []);
});

test("a listed command waits for an approval of exactly that command, runs once, and a changed one waits again", async (t) => {
  const { origin, token, core } = await service(t, { kinds: ["command.run"] });
  const review = new HumanReview({ url: origin, token });
  const state: State = { generation: {}, running: {} };
  const options = { review, state, commands: LIST, waitSeconds: 0 };

  assert.equal(await hold(bash("npm test"), options), null, "not listed");
  assert.equal(pending(core).length, 0, "and nobody was asked");

  assert.match((await hold(bash("npm publish --dry-run"), options))!, /until a person approves it/);
  assert.match((await hold(bash("npm publish --dry-run"), options))!, /until a person approves it/, "asking again doesn't run it");
  assert.equal(pending(core).length, 1, "the same command is the same request");
  const [asked] = pending(core);
  assert.equal(asked.request.kind, "command.run");
  assert.deepEqual(asked.request.content, { type: "fields", title: "Run this command", fields: [{ label: "Command", value: "npm publish --dry-run", format: "code" }, { label: "Folder", value: "/work/app", format: "code" }] });

  answer(core, "approve");
  assert.match((await hold(bash("npm publish"), options))!, /until a person approves it/, "another command isn't approved by it");
  assert.match((await hold({ ...bash("npm publish --dry-run"), cwd: "/work/other" }, options))!, /until a person approves it/, "nor the same one in another folder");
  assert.equal(await hold(bash("npm publish --dry-run"), options), null, "approved, so it runs");
  assert.equal(core.get(asked.request.requestId).state, "used");
  await after({ ...bash("npm publish --dry-run"), hook_event_name: "PostToolUse" }, { review, state });
  assert.equal(core.get(asked.request.requestId).result?.outcome, "sent");
  assert.deepEqual(state.running, {});

  assert.match((await hold(bash("npm publish --dry-run", "toolu_2"), options))!, /until a person approves it/, "an approval runs once");
  assert.notEqual(pending(core).find((entry) => entry.request.content.type === "fields" && entry.request.content.fields[0].value === "npm publish --dry-run")?.request.requestId, asked.request.requestId);
});

test("a refused request never runs the command, and the next try asks again", async (t) => {
  const { origin, token, core } = await service(t, { kinds: ["command.run"] });
  const review = new HumanReview({ url: origin, token });
  const state: State = { generation: {}, running: {} };
  const options = { review, state, commands: LIST, waitSeconds: 0 };

  await hold(bash("git push"), options);
  answer(core, "reject");
  assert.match((await hold(bash("git push"), options))!, /didn't approve this command: the request is denied \(No\.\)/);
  assert.match((await hold(bash("git push"), options))!, /until a person approves it/, "a new request");
  assert.equal(pending(core).length, 1);

  answer(core, "approve");
  assert.equal(await hold(bash("git push", "toolu_9"), options), null);
  await after({ ...bash("git push", "toolu_9"), hook_event_name: "PostToolUseFailure", error: "Exit code 1" }, { review, state });
  const used = [...core.entries.values()].map((entry) => core.current(entry)).find((entry) => entry.state === "used")!;
  assert.deepEqual([used.result?.outcome, used.result?.note], ["unknown", "Exit code 1"], "a failed command may have done part of its work");
});

test("an app that may not ask for command.run gets no run", async (t) => {
  const { origin, token } = await service(t);
  const review = new HumanReview({ url: origin, token });
  await assert.rejects(hold(bash("npm publish"), { review, state: { generation: {}, running: {} }, commands: LIST, waitSeconds: 0 }), /may not ask for command\.run/);
});

/** Runs the hook as Claude Code does: the call on stdin, the decision on stdout, exit code 2 to refuse. */
function run(t: TestContext, call: object, env: Record<string, string>) {
  const home = tempDir(t);
  const child = spawn(process.execPath, [hook], {
    env: { PATH: process.env.PATH!, HOME: home, HUMAN_REVIEW_HOME: join(home, ".human-review"), HUMAN_REVIEW_GUARD_STATE: join(home, "state"), CLAUDE_PLUGIN_OPTION_COMMANDS: "npm publish, git push", ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stdin.end(JSON.stringify(call));
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => child.on("close", (code) => resolve({ code, stdout, stderr })));
}

test("the hook refuses a listed command when it has no token or Human Review can't be reached, and leaves other commands alone", async (t) => {
  const none = await run(t, bash("npm publish --dry-run"), { CLAUDE_PLUGIN_OPTION_TOKEN: "" });
  assert.equal(none.code, 2);
  assert.match(none.stderr, /the command is refused: it has no app token/);

  const down = await run(t, bash("npm publish --dry-run"), { CLAUDE_PLUGIN_OPTION_TOKEN: "hr_x", CLAUDE_PLUGIN_OPTION_URL: `http://127.0.0.1:${await freePort()}` });
  assert.equal(down.code, 2, down.stderr);

  const other = await run(t, bash("npm test"), {});
  assert.deepEqual([other.code, other.stdout], [0, ""], "no token needed for a command that isn't listed");
  const off = await run(t, bash("npm publish"), { CLAUDE_PLUGIN_OPTION_COMMANDS: "" });
  assert.deepEqual([off.code, off.stdout], [0, ""], "an empty list holds nothing");
});

test("the hook holds npm publish --dry-run until it is approved, lets it run once, and holds it again", async (t) => {
  const { origin, token, core } = await service(t, { kinds: ["command.run"] });
  const home = tempDir(t);
  const env = { CLAUDE_PLUGIN_OPTION_TOKEN: token, CLAUDE_PLUGIN_OPTION_URL: origin, HUMAN_REVIEW_GUARD_STATE: home };
  const approveSoon = async (choice: "approve" | "reject") => {
    while (pending(core).length === 0) await new Promise((resolve) => setTimeout(resolve, 50));
    answer(core, choice);
  };

  const [first] = await Promise.all([run(t, bash("npm publish --dry-run"), env), approveSoon("approve")]);
  assert.deepEqual([first.code, first.stdout], [0, ""], first.stderr);
  const kept = JSON.parse(readFileSync(join(home, "commands.json"), "utf8"));
  assert.deepEqual(Object.keys(kept.running), ["toolu_1"]);
  const ran = await run(t, { ...bash("npm publish --dry-run"), hook_event_name: "PostToolUse", tool_response: { stdout: "" } }, env);
  assert.equal(ran.code, 0, ran.stderr);
  assert.equal([...core.entries.values()].map((entry) => core.current(entry)).find((entry) => entry.state === "used")?.result?.outcome, "sent");

  const [again] = await Promise.all([run(t, bash("npm publish --dry-run", "toolu_2"), env), approveSoon("reject")]);
  assert.equal(again.code, 0);
  assert.equal(JSON.parse(again.stdout).hookSpecificOutput.permissionDecision, "deny");
  const [changed] = await Promise.all([run(t, bash("npm publish", "toolu_3"), env), approveSoon("reject")]);
  assert.equal(JSON.parse(changed.stdout).hookSpecificOutput.permissionDecision, "deny");
  assert.equal(core.entries.size, 3, "each one was its own request");
});

test("an empty token or address from the plug-in's settings counts as unset, so the link file is used", (t) => {
  const home = tempDir(t);
  assert.deepEqual(appAccess({ HUMAN_REVIEW_TOKEN: "", HUMAN_REVIEW_URL: "" }, home), { token: undefined, url: undefined });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "link.json"), JSON.stringify({ url: "https://review.example.com", token: "hr_linked" }));
  assert.deepEqual(appAccess({ HUMAN_REVIEW_TOKEN: "", HUMAN_REVIEW_URL: "" }, home), { token: "hr_linked", url: "https://review.example.com" });
  assert.deepEqual(appAccess({ HUMAN_REVIEW_TOKEN: "hr_own", HUMAN_REVIEW_URL: "" }, home), { token: "hr_own", url: undefined }, "an own token doesn't take the linked address");
  assert.deepEqual(appAccess({ HUMAN_REVIEW_TOKEN: "hr_own", HUMAN_REVIEW_URL: "http://127.0.0.1:9000" }, home), { token: "hr_own", url: "http://127.0.0.1:9000" });
});

test("two commands held at once both keep their run, so both results are recorded", async (t) => {
  const { origin, token, core } = await service(t, { kinds: ["command.run"] });
  const home = tempDir(t);
  const env = { CLAUDE_PLUGIN_OPTION_TOKEN: token, CLAUDE_PLUGIN_OPTION_URL: origin, HUMAN_REVIEW_GUARD_STATE: home };
  const approveBoth = async () => {
    while (pending(core).length < 2) await new Promise((resolve) => setTimeout(resolve, 50));
    answer(core, "approve");
    answer(core, "approve");
  };
  const [one, two] = await Promise.all([run(t, bash("npm publish --dry-run", "toolu_a"), env), run(t, bash("git push", "toolu_b"), env), approveBoth()]);
  assert.deepEqual([one.code, one.stdout, two.code, two.stdout], [0, "", 0, ""], one.stderr + two.stderr);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(home, "commands.json"), "utf8")).running).sort(), ["toolu_a", "toolu_b"]);
  for (const [command, id] of [["npm publish --dry-run", "toolu_a"], ["git push", "toolu_b"]]) {
    assert.equal((await run(t, { ...bash(command, id), hook_event_name: "PostToolUse" }, env)).code, 0);
  }
  assert.deepEqual([...core.entries.values()].map((entry) => core.current(entry).result?.outcome), ["sent", "sent"]);
});
