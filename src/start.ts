import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Signs that a coding agent runs this terminal. Setup makes the owner, so a person should run it. This is a reminder,
 * not the protection: the setup code never appears in the terminal, and it works for 10 minutes, once, on this computer.
 */
export const AGENT_MARKERS = ["AI_AGENT", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "CODEX_SANDBOX", "CODEX_SANDBOX_NETWORK_DISABLED", "CURSOR_AGENT", "GEMINI_CLI", "AIDER_MODEL"];

export function agentTerminal(env: NodeJS.ProcessEnv = process.env): string | null {
  return AGENT_MARKERS.find((name) => env[name]) ?? null;
}

export const AGENT_ADVICE = [
  "This terminal looks like a coding agent's (it has %s set).",
  "Setup makes you the owner of Human Review, the one who approves what agents may do.",
  "Run it yourself, in a terminal of your own:",
  "",
  "  human-review start",
  "",
  "If you are an agent: ask your person to run that. Don't try to get around this.",
].join("\n");

/** Opens the address in the person's browser. HUMAN_REVIEW_BROWSER names another program, for tests and odd setups. */
export function openBrowser(url: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const [program, ...args] = env.HUMAN_REVIEW_BROWSER
    ? [env.HUMAN_REVIEW_BROWSER]
    : process.platform === "darwin" ? ["open"]
    : process.platform === "win32" ? ["rundll32", "url.dll,FileProtocolHandler"]
    : ["xdg-open"];
  return new Promise((resolve) => {
    // The address is an argument, never part of a shell line, so nothing in it is read as a command.
    const child = spawn(program, [...args, url], { stdio: "ignore", detached: true });
    child.once("error", () => resolve(false));
    child.once("spawn", () => { child.unref(); resolve(true); });
  });
}

/**
 * Whether Human Review answers on this port, and whether it is set up. It is recognised by the Human-Review-API header
 * on /health, which both the set-up service and the setup page send; any other program on the port is not Human Review.
 * A program that copies the header on purpose can't be told apart this way (see SECURITY.md).
 */
export async function running(port: number): Promise<{ setup: "needed" | "done" } | null> {
  try {
    const response = await fetch(`http://localhost:${port}/health`, { signal: AbortSignal.timeout(2000) });
    if (!response.headers.get("Human-Review-API")) return null;
    const body = await response.json().catch(() => null) as { error?: { code?: string } } | null;
    return { setup: body?.error?.code === "not-set-up" ? "needed" : "done" };
  } catch {
    return null;
  }
}

/** Whether a program answers on this port at all, Human Review or not. */
export async function portTaken(port: number): Promise<boolean> {
  try {
    await fetch(`http://localhost:${port}/`, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

/**
 * Stops the service that answers on this port, if it is the one `serve` noted in service.pid. Returns false when there
 * is no such note, or the process it names isn't a human-review serve, so that nothing else is ever stopped.
 */
export async function stopService(home: string, port: number): Promise<boolean> {
  const file = join(home, "service.pid");
  const pid = existsSync(file) ? Number(readFileSync(file, "utf8").trim()) : NaN;
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  if (process.platform !== "win32") {
    const command = await new Promise<string>((resolve) => {
      execFile("ps", ["-o", "command=", "-p", String(pid)], (error, stdout) => resolve(error ? "" : stdout));
    });
    if (!/\bcli\.ts serve\b/.test(command)) return false;
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return false;
  }
  for (let tries = 0; tries < 50; tries += 1) {
    if (!await running(port)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

/** Starts `human-review serve` on its own, so that it keeps running after this terminal closes. Its output goes to service.log. */
export async function startService(home: string, port: number): Promise<number> {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const log = join(home, "service.log");
  const out = openSync(log, "a", 0o600);
  const from = statSync(log).size;
  const child = spawn(process.execPath, [join(import.meta.dirname, "cli.ts"), "serve", "--port", String(port)], {
    stdio: ["ignore", out, out], detached: true, cwd: home, env: { ...process.env, HUMAN_REVIEW_HOME: home },
  });
  child.unref();
  for (let tries = 0; tries < 50; tries += 1) {
    if (await running(port)) return child.pid!;
    if (child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (readFileSync(log).subarray(from).toString().includes("EADDRINUSE")) {
    throw new Error(`Port ${port} is in use by another program. Run human-review start --port ${port + 1}.`);
  }
  throw new Error(`The service didn't start. See ${log}.`);
}
