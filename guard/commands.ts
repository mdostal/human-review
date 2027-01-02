#!/usr/bin/env node
/**
 * A hook for Claude Code. A shell command that you listed, such as `npm publish` or `git push`, runs only after a
 * person approved exactly that command in that folder, and then once. A changed command is a new request.
 *
 * It reads words, not what a shell would run, so it holds too much rather than too little. A command that is hidden
 * in a script, an alias, a variable or an encoded string isn't seen. See guide/guard.md.
 */
import { createHash } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { HumanReview, type Status } from "../src/client.ts";
import { appAccess } from "../src/config.ts";

export const KIND = "command.run";
export const DEFAULT_COMMANDS = "npm publish, git push";
/** How long the hook waits for a person before it tells the agent to try again. Its timeout in hooks.json is longer. */
const WAIT_SECONDS = 60;

/** What the hook keeps between calls. `generation` moves on once a request is used or refused, so each approval runs once. */
export type State = { generation: Record<string, number>; running: Record<string, string> };
type Call = { hook_event_name?: string; tool_name?: string; tool_input?: { command?: unknown }; tool_use_id?: string; cwd?: string; error?: unknown };

const sha256 = (...parts: string[]) => createHash("sha256").update(parts.join("\0")).digest("hex");

/** "npm publish, git push", one per line, or a JSON list. Each command becomes its words. */
export function listed(value: string | undefined): string[][] {
  const text = (value ?? "").trim();
  const items: unknown[] = text.startsWith("[") ? JSON.parse(text) : text.split(/[,\n]/);
  return items.map((item) => String(item).trim().split(/\s+/).filter(Boolean)).filter((words) => words.length > 0);
}

/**
 * The listed command that `command` would run, or null. A backslash at the end of a line joins it to the next, as in
 * a shell. Each part between ; & | ( ) and backticks counts on its own, quotes and backslashes are dropped, and a
 * program counts by its file name. A part matches when it has the first word and then the other words in order:
 * `sudo npm --tag next publish` matches `npm publish`, and so does `git commit -m "push"`. After the first word, a
 * word that starts the listed one counts too, because npm runs `npm pub` as `npm publish`. Holding one command too
 * many is the safe side.
 */
export function matches(command: string, commands: string[][]): string | null {
  const joined = command.replace(/\\\r?\n/g, "").replace(/\$(?=['"])/g, "").replace(/['"\\]/g, "");
  for (const part of joined.split(/[;&|\r\n(){}`<>]|\$\(/)) {
    const words = part.split(/\s+/).filter(Boolean).map((word) => basename(word)).filter(Boolean);
    for (const [program, ...rest] of commands) {
      let at = words.indexOf(program);
      if (at === -1) continue;
      const next = (wanted: string) => words.findIndex((word, i) => i > at && wanted.startsWith(word));
      if (rest.every((wanted) => (at = next(wanted)) !== -1)) return [program, ...rest].join(" ");
    }
  }
  return null;
}

/** What the person sees: the command exactly as it will run, and where. */
export const contentOf = (command: string, cwd: string) => ({
  type: "fields" as const, title: "Run this command",
  fields: [{ label: "Command", value: command, format: "code" as const }, { label: "Folder", value: cwd, format: "code" as const }],
});

/** Before a shell command: null lets it run. Anything else is why it doesn't. */
export async function hold(call: Call, { review, state, commands, waitSeconds = WAIT_SECONDS }: { review: HumanReview; state: State; commands: string[][]; waitSeconds?: number }): Promise<string | null> {
  const command = String(call.tool_input?.command ?? "");
  const found = matches(command, commands);
  if (!found) return null;
  const cwd = String(call.cwd ?? "");
  const id = sha256(cwd, command);
  const generation = state.generation[id] ?? 0;
  const content = contentOf(command, cwd);
  let status: Status = await review.ask({
    key: sha256(id, String(generation)), kind: KIND, content,
    why: `An agent wants to run this command, and \`${found}\` is on your list of commands that need an approval.`,
    ifRefused: "The command doesn't run.",
  });
  if (status.state === "pending" || status.state === "replaced") status = await review.wait(status.requestId, waitSeconds);
  if (status.state === "pending") {
    return `Human Review holds this command until a person approves it (request ${status.requestId}). Once it is approved, run exactly the same command again in the same folder. A changed command is a new request. Don't use use_approval for it, and don't look for another way to run it.`;
  }
  // From here on this request is spent, whatever happens: the next try asks again.
  state.generation[id] = generation + 1;
  if (status.state !== "approved") {
    return `A person didn't approve this command: the request is ${status.state}${status.reason ? ` (${status.reason})` : ""}. Don't run it another way. Running it again asks again.`;
  }
  const { content: approved } = await review.use(status);
  if (JSON.stringify(approved) !== JSON.stringify(content)) return "What was approved isn't this command, so it doesn't run.";
  if (call.tool_use_id) state.running[call.tool_use_id] = status.requestId;
  return null;
}

/** After a held command ran: records whether it worked. A failed command may still have done part of its work. */
export async function after(call: Call, { review, state }: { review: HumanReview; state: State }): Promise<void> {
  const requestId = call.tool_use_id && state.running[call.tool_use_id];
  if (!requestId) return;
  delete state.running[call.tool_use_id!];
  if (call.hook_event_name === "PostToolUseFailure") await review.result(requestId, "unknown", String(call.error ?? "The command failed.").slice(0, 500));
  else await review.result(requestId, "sent");
}

function stateFile() {
  const folder = process.env.HUMAN_REVIEW_GUARD_STATE ?? join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local/state"), "human-review-guard");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return join(folder, "commands.json");
}

function readState(path: string): State {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error: any) {
    if (error.code === "ENOENT") return { generation: {}, running: {} };
    throw error;
  }
}

/** Runs `work` while this process holds the lock file. A lock older than ten seconds was left by a hook that died. */
function locked(lock: string, work: () => void) {
  const until = Date.now() + 10_000;
  for (;;) {
    try {
      closeSync(openSync(lock, "wx", 0o600));
      break;
    } catch (error: any) {
      if (error.code !== "EEXIST") throw error;
      try {
        if (Date.now() - statSync(lock).mtimeMs > 10_000) unlinkSync(lock);
      } catch (gone: any) {
        if (gone.code !== "ENOENT") throw gone;
      }
      if (Date.now() > until) throw new Error(`another hook holds ${lock}.`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  try {
    work();
  } finally {
    unlinkSync(lock);
  }
}

/** Your list: the plug-in's setting, or else `commands` in ~/.config/human-review-guard.json, or else the defaults. */
function readCommands(): string[][] {
  const option = process.env.CLAUDE_PLUGIN_OPTION_COMMANDS;
  if (option !== undefined) return listed(option);
  try {
    const own = JSON.parse(readFileSync(process.env.HUMAN_REVIEW_GUARD_CONFIG ?? join(homedir(), ".config/human-review-guard.json"), "utf8"));
    if (own.commands !== undefined) return listed(Array.isArray(own.commands) ? JSON.stringify(own.commands) : String(own.commands));
  } catch (error: any) {
    if (error.code !== "ENOENT") throw error;
  }
  return listed(DEFAULT_COMMANDS);
}

async function main() {
  const call: Call = JSON.parse(readFileSync(0, "utf8"));
  if (call.tool_name !== "Bash") return;
  const before = call.hook_event_name === "PreToolUse";
  const commands = readCommands();
  // A command that isn't listed needs neither the token nor the service.
  if (before && !matches(String(call.tool_input?.command ?? ""), commands)) return;
  const path = stateFile();
  const state = readState(path);
  if (!before && !(call.tool_use_id && state.running[call.tool_use_id])) return;
  const env = { ...process.env, HUMAN_REVIEW_TOKEN: process.env.CLAUDE_PLUGIN_OPTION_TOKEN || process.env.HUMAN_REVIEW_TOKEN, HUMAN_REVIEW_URL: process.env.CLAUDE_PLUGIN_OPTION_URL || process.env.HUMAN_REVIEW_URL };
  const { token, url } = appAccess(env);
  if (!token) throw new Error("it has no app token. Set one in the plug-in's settings, or run human-review link on this computer.");
  const review = new HumanReview({ url, token });
  const started = structuredClone(state);
  // Another held command may have saved while this one waited, so only this call's changes go into the file, under a lock.
  const save = () => locked(`${path}.lock`, () => {
    const now = readState(path);
    for (const [id, generation] of Object.entries(state.generation)) now.generation[id] = Math.max(now.generation[id] ?? 0, generation);
    for (const id of Object.keys(started.running)) if (!(id in state.running)) delete now.running[id];
    for (const [id, requestId] of Object.entries(state.running)) if (!(id in started.running)) now.running[id] = requestId;
    writeFileSync(`${path}.${process.pid}`, JSON.stringify(now), { mode: 0o600 });
    renameSync(`${path}.${process.pid}`, path);
  });
  try {
    const reason = before ? await hold(call, { review, state, commands }) : (await after(call, { review, state }), null);
    if (reason) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }));
  } finally {
    save();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((error) => {
    // Exit code 2 refuses the call. A hold that can't reach Human Review never turns into a run.
    console.error(`Human Review's command hold failed, so the command is refused: ${error.message}`);
    process.exit(2);
  });
}
