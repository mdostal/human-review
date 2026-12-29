// The whole service with made-up requests, in a temporary folder. Nothing is ever sent. Run: npm run demo
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Engine } from "../src/engine.ts";
import { createService } from "../src/http.ts";
import { Log } from "../src/log.ts";
import { Push } from "../src/push.ts";
import { create } from "./local-verifier.ts";

const port = Number(process.env.PORT ?? 7816);
const origin = `http://localhost:${port}`;
const OWNER = "olive@example.com";
const SAM = "sam@example.com";
const HOUR = 3600_000;
const dir = mkdtempSync(join(tmpdir(), "human-review-demo-"));
let now = Date.now() - 26 * HOUR;
const log = new Log(join(dir, "log.jsonl"));
const core = new Engine(log, OWNER, () => now);

const kinds = structuredClone(core.settings.kinds);
kinds["pull-request.merge"] = { ...kinds.default, approvals: 2, approvers: [OWNER, SAM] };
core.changeSettings(OWNER, { owner: OWNER, people: [OWNER, SAM], kinds }, "demo");
const app = (name: string, appKinds: string[]) => core.appByToken(core.addApp(OWNER, { name, kinds: appKinds }, "demo").token)!;
const mail = app("Mail sender", ["message.send"]);
const git = app("Merge bot", ["pull-request.merge"]);
const vault = app("Portunus", ["portunus.password", "portunus.password.dev"]);
// For your own first request: the recipes in guide/recipes.md use this token.
const yours = core.addApp(OWNER, { name: "Your app", kinds: ["message.send", "pull-request.merge", "deploy.release", "invoice.pay"] }, "demo").token;
const approve = (id: string) => core.answer(id, OWNER, { requestHash: core.get(id).requestHash, choice: "approve" }, "demo");
const message = (to: string, subject: string, body: string, why: string, over: object = {}) => ({
  kind: "message.send", why, contactType: "existing-client", askedBy: "inbox-agent",
  content: { type: "message", channel: "email", account: OWNER, to: [to], subject, body }, newConversation: true, ...over,
});

const sent = core.ask(mail, message("ben@example.com", "Table for Friday", "Hi Ben, your table for six is booked for Friday at 19:00.", "Ben asked for a table on Monday."));
approve(sent.request.requestId);
core.use(mail, sent.request.requestId, { requestHash: sent.requestHash, threadState: "none" });
core.result(mail, sent.request.requestId, { outcome: "sent" });
now += 20 * HOUR;
const refused = core.ask(mail, message("lena@example.com", "A quick question", "Hi Lena, who does the catering for your team?", "Lena follows the café's page.", { contactType: "peer" }));
core.answer(refused.request.requestId, OWNER, { requestHash: refused.requestHash, choice: "reject", reason: "Lena is a friend, not a customer." }, "demo");
const dev = { kind: "portunus.password.dev", why: "The test menu page needs its database.", content: { type: "action", title: "Read a password for the test environment", target: "cafe-test-database" } };
core.use(vault, core.ask(vault, dev).request.requestId, { requestHash: [...core.entries.values()].at(-1)!.requestHash });

now = Date.now() - 2 * HOUR;
core.ask(git, {
  kind: "pull-request.merge", why: "The café opens on Monday and the site still shows last year's menu.", ifRefused: "The old menu stays online.", askedBy: "build-agent",
  content: { type: "action", title: "Merge pull request 12: add the spring menu", target: "example/cafe#12 into main", revision: "9f1c2ab44e07d1b0c5a8e3f6d2b7a9c0e4f81d35",
    changes: [{ file: "site/menu.md", patch: "@@ -1,5 +1,5 @@\n # Menu\n \n-Winter soup with bread\n-Roast pumpkin\n+Spring salad with radishes\n+Asparagus on toast\n Coffee and cake" }] },
  links: [{ label: "Pull request", url: "https://github.com/example/cafe/pull/12" }], checks: [{ name: "Tests", passed: true, note: "48 of 48" }, { name: "Menu prices match the till", passed: true }],
});
now = Date.now() - 40 * 60_000;
core.ask(mail, message("priya@example.com", "Re: Catering for Thursday", "Hi Priya,\n\nWe can cater lunch for 20 people on Thursday for $380, including drinks. Shall I book it?\n\nOlive", "Priya's lunch is on Thursday and she has to confirm the number of people by tomorrow.", {
  links: [{ label: "The conversation", url: "https://mail.example.com/thread/481" }], ifRefused: "Priya gets no answer today.", newConversation: undefined,
  thread: { id: "481", state: "a1", unanswered: true, messages: [
    { from: "priya@example.com", at: "Mon 09:12", text: "Hi Olive, could you cater lunch for our team on Thursday? About 20 people.", mine: false },
    { from: OWNER, at: "Mon 11:40", text: "Happy to! Do you need vegetarian options?", mine: true }] },
}));
now = Date.now() - 6 * 60_000;
core.ask(vault, { kind: "portunus.password", why: "Renew the café's domain before it lapses tonight.", ifRefused: "The site goes offline.", askedBy: "ops-agent",
  content: { type: "action", title: "Use the domain registrar login", target: "registrar-login (read once)" } });
now = NaN;

const live = new Engine(reopen(), OWNER);
function reopen() {
  log.close();
  return new Log(join(dir, "log.jsonl"));
}
const server = createService({ core: live, verifier: create({ origin }), push: new Push(dir, "https://github.com/mdostal/human-review"), origin });
server.listen(port, "127.0.0.1", () => console.log(`Open ${origin}/enrol
Name: ${OWNER}
Code: DEMO

To file your own request, in another terminal:
export HUMAN_REVIEW_URL=${origin} HUMAN_REVIEW_TOKEN=${yours}
examples/recipes/approve-then-run.sh "Try Human Review for the first time" -- echo "It was approved."`));
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => { rmSync(dir, { recursive: true, force: true }); process.exit(0); });
