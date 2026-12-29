import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { Engine } from "../src/engine.ts";
import { Log } from "../src/log.ts";
import type { Rule } from "../src/settings.ts";

export const OWNER = "olive@example.com";
export const SAM = "sam@example.com";
export const MINUTE = 60_000;

export function tempDir(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "human-review-"));
  t.after(() => void setImmediate(() => rmSync(dir, { recursive: true, force: true })));
  return dir;
}

export const message = (over: any = {}) => ({
  kind: "message.send",
  why: "Priya asked for the menu on Tuesday.",
  contactType: "existing-client",
  thread: { id: "t1", state: "s1", unanswered: false, messages: [{ from: "priya@example.com", at: "2026-01-06", text: "Can you send the menu?", mine: false }] },
  ...over,
  content: { type: "message", channel: "email", account: OWNER, to: ["priya@example.com"], subject: "The menu", body: "Hi Priya, the menu is attached.", ...over.content },
});
export const action = (kind: string, over: any = {}) => ({
  kind, why: "The café opens on Monday.", content: { type: "action", title: "Merge pull request 12", target: "example/cafe#12" }, ...over,
});

/** A pull request to merge, with its changed lines. */
export const merge = (over: any = {}) => action("pull-request.merge", {
  ...over,
  content: {
    type: "action", title: "Merge pull request 12: add the spring menu", target: "example/cafe#12 into main", revision: "9f1c2ab44e07d1b0c5a8e3f6d2b7a9c0e4f81d35",
    changes: [
      { file: "menu.md", patch: "@@ -1,3 +1,3 @@\n # Menu\n-Winter soup\n+Spring salad\n Bread" },
      { file: "hours.md", previousFile: "opening.md", patch: "@@ -1 +1,2 @@\n Monday to Friday\n+Saturday too\n\\ No newline at end of file" },
    ],
    ...over.content,
  },
});

/** An app's own kind of approval. */
export const invoice = (over: any = {}) => ({
  kind: "new.kind", why: "The bakery sent its invoice for March.", ...over,
  content: {
    type: "fields", title: "Pay the bakery's invoice for March",
    fields: [
      { label: "Pay to", value: "Rye & Co, example.com" },
      { label: "Amount", value: "412.50 EUR" },
      { label: "IBAN", value: "DE00 0000 0000 0000 0000 00", format: "code" },
      { label: "Note", value: "Invoice 2026-03\nThank you for the bread." },
    ],
    ...over.content,
  },
});

/** An engine on a real log with a clock the test moves. */
export function engine(t: TestContext, kinds: Record<string, Partial<Rule>> = {}, path = join(tempDir(t), "log.jsonl")) {
  let now = 1_800_000_000_000;
  let log = new Log(path);
  let core = new Engine(log, OWNER, () => now);
  const base = core.settings.kinds.default;
  if (Object.keys(kinds).length) {
    const all = { ...core.settings.kinds };
    for (const [kind, rule] of Object.entries(kinds)) all[kind] = { ...base, ...rule };
    core.changeSettings(OWNER, { owner: OWNER, people: [OWNER, SAM], kinds: all }, "proof");
  }
  const { token } = core.addApp(OWNER, { name: "Mailer", kinds: ["message.send", "pull-request.merge", "portunus.password", "portunus.password.dev", "new.kind"] }, "proof");
  const app = core.appByToken(token)!;
  const kit = {
    get core() { return core; },
    app, path, token,
    pass: (ms: number) => { now += ms; },
    /** Time passes while the service runs and looks every so often. */
    live: (ms: number) => { for (let left = ms; left > 0; left -= 20_000) { now += Math.min(left, 20_000); core.tick(); } },
    ask: (input: object = message()) => core.ask(app, input),
    approve: (entry: any, person = OWNER, over = {}) =>
      core.answer(entry.request.requestId, person, { requestHash: entry.requestHash, choice: "approve", ...over }, "proof"),
    use: (entry: any, over: object = { threadState: "s1" }) => core.use(app, entry.request.requestId, { requestHash: entry.requestHash, ...over }),
    restart: (downMs = 0) => { log.close(); now += downMs; log = new Log(path); core = new Engine(log, OWNER, () => now); },
    close: () => log.close(),
  };
  return kit;
}

export const refuses = (code: string) => (error: any) => {
  if (error?.code !== code) throw new Error(`expected ${code}, got ${error?.code ?? error?.stack}`);
  return true;
};
