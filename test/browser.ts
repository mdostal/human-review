import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";

const CHROME = process.env.CHROME ?? ["chromium", "google-chrome", "chromium-browser"].find((name) => spawnSync("which", [name]).status === 0);
export const skipWithoutBrowser = CHROME ? false : "needs Chromium; set CHROME to its path";

/** A real browser with a virtual passkey device, driven over the DevTools protocol. */
export async function openBrowser(t: TestContext, { mobile = false, passkey = true } = {}) {
  const profile = mkdtempSync(join(tmpdir(), "human-review-chrome-"));
  const child: ChildProcess = spawn(CHROME!, ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--disable-gpu", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  t.after(async () => {
    const gone = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await gone;
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const port = await new Promise<string>((resolve, reject) => {
    let output = "";
    child.stderr!.on("data", (chunk) => {
      output += chunk;
      const found = /ws:\/\/127\.0\.0\.1:(\d+)/.exec(output);
      if (found) resolve(found[1]);
    });
    child.once("exit", () => reject(new Error(output)));
  });
  const pages: any = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const socket = new WebSocket(pages.find((page: any) => page.type === "page").webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
  let count = 0;
  const calls = new Map<number, (message: any) => void>();
  const errors: string[] = [];
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(String(data));
    calls.get(message.id)?.(message);
    if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails.exception?.description ?? "error");
    if (message.method === "Log.entryAdded" && message.params.entry.source === "security") errors.push(message.params.entry.text);
  });
  const call = (method: string, params: object = {}) => new Promise<any>((resolve, reject) => {
    const id = ++count;
    calls.set(id, (message) => { calls.delete(id); message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result); });
    socket.send(JSON.stringify({ id, method, params }));
  });
  for (const domain of ["Page", "Runtime", "Log"]) await call(`${domain}.enable`);
  if (mobile) await call("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await call("WebAuthn.enable");
  let device: string | undefined;
  if (passkey) {
    ({ authenticatorId: device } = await call("WebAuthn.addVirtualAuthenticator", { options: {
      protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    } }));
  }
  const run = async (expression: string) => {
    const { result, exceptionDetails } = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const until = async (expression: string, what = expression) => {
    // Long, because the real Portunus starts a program for each step. Only a failure waits this long.
    for (const end = Date.now() + 20_000; Date.now() < end;) {
      if (await run(expression).catch(() => false)) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`Never happened: ${what}\nThe page says: ${await run("document.body.innerText")}`);
  };
  const button = (text: string) => `[...document.querySelectorAll("button, a, summary")].find((b) => b.innerText.trim() === ${JSON.stringify(text)} && b.offsetParent)`;
  return {
    call, run, until, errors,
    /** The person's finger: with false, the device asks and gets no answer. */
    verified: (yes: boolean) => call("WebAuthn.setUserVerified", { authenticatorId: device, isUserVerified: yes }),
    resize: (width: number, height: number, mobile = false) => call("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile }),
    open: (url: string) => call("Page.navigate", { url }),
    sees: (text: string) => until(`document.body.innerText.includes(${JSON.stringify(text)})`, `seeing "${text}"`),
    /** Finds and clicks in one step, because the page can change in between. */
    click: (text: string) => until(`((found) => found && (found.click(), true))(${button(text)})`, `a button "${text}"`),
    /** Approves like a person: first to the end of the text, if the page asks for that. */
    async approve(label = "Approve") {
      await until(`((next) => { if (next?.innerText.startsWith("Read on")) next.click(); return next?.innerText === ${JSON.stringify(label)}; })(document.querySelector(".actions .primary"))`);
      // The first moment of "Approve" doesn't count, because such a press was meant for "Read on".
      await new Promise((resolve) => setTimeout(resolve, 350));
      await this.click(label);
    },
    /** Approves although there is a warning. The page ignores this button for its first half second. */
    async approveAnyway() {
      await this.approve();
      await this.sees("Approve anyway");
      await new Promise((resolve) => setTimeout(resolve, 600));
      await this.click("Approve anyway");
    },
    async type(name: string, value: string) {
      await until(`!!document.querySelector(${JSON.stringify(name)})`);
      await run(`(() => { const input = document.querySelector(${JSON.stringify(name)}); input.value = ${JSON.stringify(value)}; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    },
    async screenshot(path: string) { writeFileSync(path, Buffer.from((await call("Page.captureScreenshot", { format: "png" })).data, "base64")); },
  };
}
