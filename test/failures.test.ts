// The five things that went wrong before (KICKOFF.md), each from a sending app to a fake mailbox.
import assert from "node:assert/strict";
import { type TestContext, test } from "node:test";
import { type Draft, type Mailbox, SendingApp } from "../examples/sending-app.ts";
import { HumanReview } from "../src/client.ts";
import type { Message } from "../src/content.ts";
import { OWNER, SAM } from "./helpers.ts";
import { service } from "./service.ts";

class FakeMailbox implements Mailbox {
  sent: Message[] = [];
  threads = new Map<string, any[]>();
  receive(from: string, text: string) { this.#add(from, from, text, false); }
  #add(person: string, from: string, text: string, mine: boolean) {
    const messages = this.threads.get(person) ?? [];
    messages.push({ id: `m${messages.length + 1}`, from, at: "2026-01-06", text, mine });
    this.threads.set(person, messages);
  }
  async conversationWith(person: string) { const messages = this.threads.get(person); return messages ? { id: person, messages } : null; }
  async send(message: Message) { this.sent.push(message); this.#add(message.to[0], message.account, message.body, true); }
}

async function setUp(t: TestContext) {
  const kit = await service(t);
  const mailbox = new FakeMailbox();
  const app = new SendingApp(new HumanReview({ url: kit.origin, token: kit.token }), mailbox);
  const draft = (over: Partial<Draft> = {}): Draft => ({
    channel: "linkedin", account: OWNER, to: "priya@example.com", why: "Priya asked about the menu.", contactType: "existing-client", body: "Hi Priya, the menu is ready.", ...over,
  });
  const approve = (id: string, person = OWNER, acknowledged?: any) =>
    kit.core.answer(id, person, { requestHash: kit.core.get(id).requestHash, choice: "approve", acknowledged }, "proof");
  return { ...kit, mailbox, app, draft, approve };
}

test("1: told to answer the messages, an agent files seven requests and sends none", async (t) => {
  const { app, mailbox, draft, core } = await setUp(t);
  const asked = await Promise.all(Array.from({ length: 7 }, (_, i) => app.ask(draft({ to: `guest${i}@example.com` }))));
  const sent = await Promise.all(asked.map((status, i) => app.sendWhenApproved(status.requestId, `guest${i}@example.com`, 0.2)));
  assert.deepEqual([sent.some(Boolean), mailbox.sent.length, core.entries.size], [false, 0, 7]);
});

test("2: an offer is flagged and needs the owner, even where someone else may approve", async (t) => {
  const { app, mailbox, draft, core, approve } = await setUp(t);
  const settings = structuredClone(core.settings);
  settings.kinds["message.send"].approvers = [OWNER, SAM];
  core.changeSettings(OWNER, settings, "proof");
  const { requestId, warnings } = await app.ask(draft({ body: "We can do the catering for $900." }));
  assert.deepEqual(warnings, ["offer"]);
  assert.throws(() => approve(requestId, SAM), { code: "not-yours" });
  assert.equal(mailbox.sent.length, 0);
});

test("3: a message to someone nobody looked up is refused before the owner sees it", async (t) => {
  const { app, draft, core } = await setUp(t);
  await assert.rejects(app.ask(draft({ contactType: undefined })), { code: "missing-contact-type" });
  await assert.rejects(app.ask(draft({ why: "" })), { code: "missing-reason" });
  assert.equal(core.entries.size, 0);
});

test("4: a second message while the first is unanswered needs a separate yes", async (t) => {
  const { app, mailbox, draft, approve } = await setUp(t);
  mailbox.receive("priya@example.com", "Is the menu ready?");
  const first = await app.ask(draft());
  approve(first.requestId);
  assert.equal(await app.sendWhenApproved(first.requestId, "priya@example.com"), true);
  const second = await app.ask(draft({ body: "Hi Priya, did you see it?" }));
  assert.deepEqual(second.warnings, ["unanswered"]);
  assert.throws(() => approve(second.requestId), { code: "warning-not-accepted" });
  approve(second.requestId, OWNER, ["unanswered"]);
  mailbox.receive("priya@example.com", "Yes, thank you!");
  await assert.rejects(app.sendWhenApproved(second.requestId, "priya@example.com"), { code: "thread-changed" });
  assert.equal(mailbox.sent.length, 1);
});

test("5: every request, decision and send is in one list", async (t) => {
  const { app, mailbox, draft, approve, signIn } = await setUp(t);
  const { requestId } = await app.ask(draft());
  approve(requestId);
  await app.sendWhenApproved(requestId, "priya@example.com");
  await app.ask(draft({ to: "ben@example.com" }));
  const { requests } = (await (await signIn()).call("GET", "/api/history")).body;
  assert.deepEqual(requests.map((entry: any) => [entry.request.content.to[0], entry.state, entry.answers[0]?.person, entry.result?.outcome]),
    [["ben@example.com", "pending", undefined, undefined], ["priya@example.com", "used", OWNER, "sent"]]);
  assert.equal(mailbox.sent.length, 1);
});

test("a conversation that starts while a first message waits stops that message", async (t) => {
  const { app, mailbox, draft, approve } = await setUp(t);
  const { requestId } = await app.ask(draft());
  approve(requestId);
  mailbox.receive("priya@example.com", "Hello! I was about to write to you.");
  await assert.rejects(app.sendWhenApproved(requestId, "priya@example.com"), { code: "thread-changed" });
  assert.equal(mailbox.sent.length, 0);
});
