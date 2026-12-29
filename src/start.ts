import { spawn } from "node:child_process";
import { mkdirSync, openSync, readFileSync, statSync, writeFileSync } from "node:fs";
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

/** Whether a Human Review answers on this port, and whether it is set up. */
export async function running(port: number): Promise<{ setup: "needed" | "done" } | null> {
  try {
    const response = await fetch(`http://localhost:${port}/api/setup`, { signal: AbortSignal.timeout(2000) });
    if (response.status === 404 || response.status === 403) return { setup: "done" };
    const body = await response.json() as { setup?: string };
    return { setup: body.setup === "needed" ? "needed" : "done" };
  } catch {
    return null;
  }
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
  writeFileSync(join(home, "service.pid"), `${child.pid}\n`, { mode: 0o600 });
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
