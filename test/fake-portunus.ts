import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { hashOf } from "../src/canonical.ts";
import { Portunus } from "../src/portunus.ts";
import { OWNER, tempDir } from "./helpers.ts";

const CLI = join(import.meta.dirname, "fake-portunus-cli.ts");

/** A request as Portunus makes it (portunus.human-request/1). Metadata only: it never holds a secret. */
export const portunusRequest = ({ item, requester, scope, ...over }: any = {}) => ({
  format: "portunus.human-request/1", requestId: "req-1", kind: "approval", question: "Use the test password for the café's booking site once?",
  item: { reference: "cafe/booking", kind: "password", service: "Example Booking", account: "olive@example.com", org: "Cafe", project: "booking", environment: "test",
    description: "The booking site's test login", used_for: "Testing the spring menu", is_card: false, brand: "", last4: "", ...item },
  itemHash: "a".repeat(64), reason: "Check that the spring menu shows up on the booking page", ifRefused: "I stop and ask at the terminal",
  requester: { name: "menu-bot", verified: false, note: "the name the agent gave; Portunus cannot verify it", program: "node", agent: "claude", ...requester },
  amount: "", merchant: "",
  scope: { action: "read", once: true, access: "One use, within 5 minutes of approval", seconds: 300, startsWhen: "approved", command: "", ...scope },
  links: [{ label: "booking.example.com", url: "https://booking.example.com/menu" }],
  approvers: [OWNER], vault: "", createdAt: 1_767_225_600, expiresAt: 1_767_227_400, terminal: "portunus requests show req-1",
  ...over,
});

/** A Portunus home with made-up requests, and the command line above at an absolute path. */
export function fakePortunus(t: TestContext, over: { timeoutSeconds?: number } = {}) {
  const home = join(tempDir(t), "portunus");
  mkdirSync(home, { mode: 0o700 });
  const state: any = { enabled: true, items: [] };
  const save = () => writeFileSync(join(home, "state.json"), JSON.stringify(state));
  save();
  const config = { command: [process.execPath, CLI], env: { PORTUNUS_HOME: home }, ...over };
  return {
    home, config, portunus: new Portunus(config), seen: join(home, "..", "portunus-seen.json"),
    /** Changes what the command line answers from now on. */
    set(change: object) {
      Object.assign(state, JSON.parse(readFileSync(join(home, "state.json"), "utf8")), change);
      save();
    },
    add(request: any = portunusRequest(), more: object = {}) {
      const item = { requestHash: hashOf(request), request, ...more };
      this.set({ items: [...this.items(), item] });
      return item;
    },
    items: (): any[] => JSON.parse(readFileSync(join(home, "state.json"), "utf8")).items,
    calls: (): { args: string[]; env: string[]; input?: any }[] => {
      try {
        return readFileSync(join(home, "calls.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
      } catch {
        return [];
      }
    },
  };
}
