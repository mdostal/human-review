// A made-up `portunus` for the tests: the review and passkey commands, with the answers that test/fake-portunus.ts sets.
// It writes down every call, with the environment it got, so that the tests can see what Human Review passed on.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hashOf } from "../src/canonical.ts";

const home = process.env.PORTUNUS_HOME!;
const file = join(home, "state.json");
const state = JSON.parse(readFileSync(file, "utf8"));
const args = process.argv.slice(2);
const input = readFileSync(0, "utf8");
appendFileSync(join(home, "calls.jsonl"), `${JSON.stringify({ args, env: Object.keys(process.env).sort(), input: input ? JSON.parse(input) : undefined })}\n`);
const say = (answer: unknown, code = 0) => {
  process.stdout.write(typeof answer === "string" ? answer : JSON.stringify(answer));
  process.exit(code);
};
// Only the answer breaks, so that the request is still found first.
const deciding = args[1] === "decide";
if (deciding && state.garbled) say("not json");
if (deciding && state.hangs) setInterval(() => {}, 1000);
else {
  const [group, action] = args;
  const waiting = state.items.filter((item: any) => !item.done);
  if (group === "review" && action === "list") {
    if (!state.enabled) say({ requests: [], enabled: false });
    say({ enabled: true, requests: waiting.map(({ requestHash, request }: any) => ({
      requestHash, requestId: request.requestId, kind: request.kind, title: `${request.requester.name} asks for ${request.item.reference}`,
      approvers: request.approvers, createdAt: request.createdAt, expiresAt: request.expiresAt, url: `https://review.example.com/portunus/${requestHash}`,
    })) });
  }
  if (group === "review" && action === "get") {
    const item = waiting.find((item: any) => item.requestHash === args[2]);
    if (!item) say({ error: "not_waiting", message: "Portunus no longer waits for this answer" }, 1);
    if (state.busy) say({ error: "busy", message: "Portunus is busy" }, 1);
    if (item.changed) say({ error: "request_changed", message: "this request changed after it was offered" }, 1);
    say({ requestHash: item.requestHash, request: item.request });
  }
  if (group === "passkey" && action === "challenge") {
    say({ challengeId: "c", publicKey: { payloadHash: args[3], person: args[4].replace("--person=", "") } });
  }
  if (group === "review" && action === "decide") {
    const decision = JSON.parse(input);
    if (state.refuse) say({ accepted: false, ...state.refuse }, 1);
    const item = waiting.find((item: any) => item.requestHash === decision.requestHash);
    if (!item) say({ accepted: false, reason: "unknown_request", message: "no such request" }, 1);
    const payloadHash = hashOf({ requestHash: decision.requestHash, choice: decision.choice, reason: decision.reason, person: decision.person });
    if (decision.proof?.ok !== payloadHash || decision.proof?.person !== decision.person) say({ accepted: false, reason: "payload_mismatch", message: "the proof is for something else" }, 1);
    if (state.forgets) say({ accepted: true });
    item.done = decision.choice;
    writeFileSync(file, JSON.stringify(state));
    say({ accepted: true, choice: decision.choice, requestId: item.request.requestId, status: decision.choice === "approve" ? "approved" : "denied",
      person: decision.person, credentialId: "k1", channel: "human-review", kind: item.request.kind });
  }
  say({ error: "unknown_command", message: args.join(" ") }, 2);
}
