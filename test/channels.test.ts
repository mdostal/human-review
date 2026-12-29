import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { type Chat, ChatChannel } from "../examples/chat-channel.ts";
import { create as codeVerifier } from "../examples/code-verifier.ts";
import { HumanReviewChannel } from "../src/client.ts";
import { MAX_FAILED_PROOFS } from "../src/engine.ts";
import { Refusal } from "../src/errors.ts";
import type { Rule } from "../src/settings.ts";
import { type ProofVerifier, commandProofVerifier, loadProofVerifier, moduleProofVerifier } from "../src/verifier.ts";
import { OWNER, SAM, action, engine, invoice, merge, message, refuses } from "./helpers.ts";
import { service } from "./service.ts";

const code = ({ status, body }: any) => [status, body.error?.code];
const listVersion = (stopped: boolean, requests: unknown[]) => createHash("sha256").update(JSON.stringify({ stopped, requests })).digest("hex");
const SECRET = "482915-never-logged";

/** Says yes to { ok: payload hash, person } once per id, and names the method the proof says. */
const fakeProofs = (): ProofVerifier & { calls: number } => {
  const used = new Set<string>();
  const verifier = {
    calls: 0,
    async verify({ payloadHash, person, proof }: any) {
      verifier.calls += 1;
      if (proof.ok !== payloadHash || proof.person !== person || used.has(String(proof.id))) throw new Refusal("proof-refused", "The proof check said no: no.", 422);
      used.add(String(proof.id));
      return { method: proof.method ?? "code", checkedBy: "fake" };
    },
  };
  return verifier;
};
const proofOf = (challenge: any, person = OWNER, over = {}) => ({ ok: challenge.payloadHash, person, id: randomUUID(), secret: SECRET, ...over });

/** A service with the channels "Chat" and "Phone", and kinds that allow them unless `kinds` says otherwise. */
async function setup(t: TestContext, { proofs = fakeProofs() as ProofVerifier | null, channels = { allow: ["Chat", "Phone"], proofs: ["code"] } as Rule["channels"] | null, maxCharacters = 10_000, proofCheckLasts = undefined as number | undefined } = {}) {
  let skew = 0;
  const kit = await service(t, { proofs: proofs ?? undefined, now: () => Date.now() + skew, kinds: ["new.kind"], proofCheckLasts });
  const { core, call, signIn } = kit;
  const rule = { ...core.settings.kinds.default, approvers: [OWNER, SAM], ...(channels && { channels }) };
  core.changeSettings(OWNER, { ...core.settings, kinds: { ...core.settings.kinds, "message.send": rule, "pull-request.merge": rule, "new.kind": rule } }, "test");
  const olive = await signIn();
  const connect = async (name: string, max = maxCharacters) => {
    const channel = { name, maxCharacters: max };
    const { nonce, proof } = await olive.proofFor("/api/channels/challenge", { channel });
    const { body } = await olive.call("POST", "/api/channels", { channel, nonce, proof });
    const as = (method: string, path: string, input?: unknown) => call(method, path, input, { Authorization: `Bearer ${body.token}` });
    return { ...body, call: as, client: new HumanReviewChannel({ url: kit.origin, token: body.token }) };
  };
  const chat = await connect("Chat");
  const ask = async (input: object = message()) => (await kit.app("POST", "/v1/requests", input)).body;
  /** Gets a challenge the way a channel should: from the listed request, after showing all of it. */
  const challenge = async (via: typeof chat, asked: any, over: object = {}) => {
    const { body } = await via.call("GET", "/v1/channel/requests");
    const listed = body.requests.find((request: any) => request.requestId === asked.requestId);
    return via.call("POST", `/v1/channel/requests/${asked.requestId}/challenge`, {
      requestHash: listed?.requestHash ?? asked.requestHash, person: OWNER, choice: "approve", shown: { textHash: listed?.textHash ?? "0".repeat(64), full: true }, ...over,
    });
  };
  const answer = (via: typeof chat, asked: any, made: any, proof: object, over: object = {}) =>
    via.call("POST", `/v1/channel/requests/${asked.requestId}/answer`, { nonce: made.nonce, requestHash: made.payload.requestHash, choice: made.payload.choice, proof, ...over });
  return { ...kit, olive, connect, chat, ask, challenge, answer, pass: (ms: number) => { skew += ms; } };
}

// ---- the proof: one request, one choice, one person, a short time

test("a replayed proof is refused", async (t) => {
  const { chat, ask, challenge, answer, core } = await setup(t);
  const [one, two] = [await ask(), await ask()];
  const { body: made } = await challenge(chat, one);
  const proof = proofOf(made);
  assert.deepEqual((await answer(chat, one, made, proof)).body, { recorded: true, state: "approved" });
  assert.deepEqual(code(await answer(chat, one, made, proof)), [422, "too-late"], "the same challenge again");
  const { body: again } = await challenge(chat, two);
  assert.deepEqual(code(await answer(chat, two, again, proof)), [422, "proof-refused"], "the same proof for another answer");
  assert.equal(core.get(two.requestId).state, "pending");
});

test("a late proof is refused: an old challenge, and a proof the verifier gave too long ago", async (t) => {
  const { chat, ask, challenge, answer, pass, core } = await setup(t);
  const asked = await ask();
  const { body: made } = await challenge(chat, asked);
  pass(5 * 60 * 1000 + 1);
  assert.deepEqual(code(await answer(chat, asked, made, proofOf(made))), [422, "too-late"]);

  const verifier = codeVerifier({ codes: { [OWNER]: "1234" }, lastsSeconds: -1 });
  const { payloadHash } = (await challenge(chat, asked)).body;
  const proof = await verifier.issue({ payloadHash, person: OWNER, code: "1234" });
  await assert.rejects(verifier.verify({ payloadHash, person: OWNER, channel: "Chat", proof }), /too late/);
  assert.equal(core.get(asked.requestId).state, "pending");
});

test("a changed answer is refused: another choice or another version than the challenge", async (t) => {
  const { chat, ask, challenge, answer, core, olive } = await setup(t);
  const asked = await ask();
  const { body: made } = await challenge(chat, asked);
  assert.deepEqual(code(await answer(chat, asked, made, proofOf(made), { choice: "reject" })), [422, "changed"]);
  const { body: second } = await challenge(chat, asked);
  assert.deepEqual(code(await answer(chat, asked, second, proofOf(second), { requestHash: "0".repeat(64) })), [422, "changed"]);
  // An edit on the page makes a new version. A challenge for the old one is worth nothing.
  const { body: third } = await challenge(chat, asked);
  await olive.call("POST", `/api/requests/${asked.requestId}/edit`, { requestHash: asked.requestHash, subject: "The menu", body: "Hi Priya, the new menu." });
  assert.deepEqual(code(await answer(chat, asked, third, proofOf(third))), [409, "answered-elsewhere"]);
  assert.equal(core.get(asked.requestId).state, "replaced");
});

test("a foreign proof is refused: for another request, another person or through another channel", async (t) => {
  const { chat, connect, ask, challenge, answer, core } = await setup(t);
  const phone = await connect("Phone");
  const [one, two] = [await ask(), await ask()];
  const { body: forTwo } = await challenge(chat, two);
  const { body: made } = await challenge(chat, one);
  assert.deepEqual(code(await answer(chat, one, made, proofOf(forTwo))), [422, "proof-refused"], "another request");
  const { body: next } = await challenge(chat, one);
  assert.deepEqual(code(await answer(chat, one, next, proofOf(next, SAM))), [422, "proof-refused"], "another person");
  const { body: last } = await challenge(chat, one);
  assert.deepEqual(code(await answer(phone, one, last, proofOf(last))), [422, "too-late"], "another channel's challenge");
  assert.equal(core.get(one.requestId).state, "pending");
});

// ---- connecting, settings and what a channel must report

test("the owner connects and removes a channel with the passkey, and its token works only for channels", async (t) => {
  const { olive, chat, ask, app, signIn, token, call } = await setup(t);
  const channel = { name: "Pager", maxCharacters: 500 };
  const { nonce } = await olive.proofFor("/api/channels/challenge", { channel });
  assert.deepEqual(code(await olive.call("POST", "/api/channels", { channel, nonce })), [400, "invalid-input"], "no passkey");
  assert.deepEqual(code(await olive.call("POST", "/api/channels", { channel, nonce: "x", proof: {} })), [422, "too-late"]);
  const sam = await signIn(SAM);
  assert.deepEqual(code(await sam.call("POST", "/api/channels/challenge", { channel })), [403, "owner-only"]);
  assert.deepEqual(code(await olive.call("POST", "/api/channels/challenge", { channel: { name: "Chat", maxCharacters: 500 } })), [409, "name-taken"]);

  const asked = await ask();
  for (const [method, path] of [["POST", "/v1/requests"], ["GET", `/v1/requests/${asked.requestId}`], ["POST", `/v1/requests/${asked.requestId}/use`], ["POST", "/v1/stop"]]) {
    assert.deepEqual(code(await chat.call(method, path, method === "GET" ? undefined : {})), [401, "unauthorized"], `channel token on ${path}`);
  }
  assert.equal((await chat.call("GET", "/api/settings")).status, 401, "nor on the page");
  assert.deepEqual(code(await app("GET", "/v1/channel/requests")), [401, "unauthorized"], "an app's token on a channel route");
  assert.deepEqual(code(await call("GET", "/v1/channel/requests", undefined, { Authorization: `Bearer ${token.replace("hr_", "hrc_")}` })), [401, "unauthorized"]);

  const { body: settings } = await olive.call("GET", "/api/settings");
  assert.deepEqual(settings.channels.map(({ name, maxCharacters, blocked }: any) => [name, maxCharacters, blocked]), [["Chat", 10_000, []]]);
  assert.equal(JSON.stringify(settings).includes("tokenHash"), false);
  assert.equal(settings.proofCheck, true);

  const path = `/api/channels/${chat.id}/remove`;
  assert.equal((await olive.call("POST", path, {})).status, 400, "no passkey");
  const { proof } = await olive.proofFor(`${path}/challenge`, {});
  assert.equal((await olive.call("POST", path, { proof })).status, 200);
  assert.deepEqual(code(await chat.call("GET", "/v1/channel/requests")), [401, "unauthorized"], "the token stops at once");
});

test("a new channel doesn't inherit what the settings allowed a removed one with its name", async (t) => {
  const { chat, olive, connect, core } = await setup(t);
  const { proof } = await olive.proofFor(`/api/channels/${chat.id}/remove/challenge`, {});
  assert.equal((await olive.call("POST", `/api/channels/${chat.id}/remove`, { proof })).status, 200);
  const channel = { name: "Chat", maxCharacters: 1000 };
  const refused = await olive.call("POST", "/api/channels/challenge", { channel });
  assert.deepEqual(code(refused), [409, "name-taken"]);
  assert.match(refused.body.error.message, /settings still allow it/);
  assert.equal((await connect("Chat 2")).token.startsWith("hrc_"), true, "another name works");
  // Once the settings no longer name it, the name is free again.
  const kinds = Object.fromEntries(Object.entries(core.settings.kinds).map(([kind, rule]) => {
    const allow = rule.channels?.allow.filter((name) => name !== "Chat") ?? [];
    return [kind, { ...rule, channels: allow.length ? { ...rule.channels!, allow } : undefined }];
  }));
  core.changeSettings(OWNER, { ...core.settings, kinds }, "test");
  assert.equal((await connect("Chat")).token.startsWith("hrc_"), true);
});

test("out of the box only the passkey counts: no channel may carry anything", async (t) => {
  const { chat, ask, core, origin } = await setup(t, { channels: null });
  const asked = await ask();
  assert.deepEqual((await chat.call("GET", "/v1/channel/requests")).body, { stopped: false, requests: [], version: listVersion(false, []) });
  const refused = await chat.call("POST", `/v1/channel/requests/${asked.requestId}/challenge`, { requestHash: asked.requestHash, person: OWNER, choice: "approve", shown: { textHash: "x", full: true } });
  assert.deepEqual(code(refused), [403, "channel-not-allowed"]);
  assert.equal(refused.body.error.pageUrl, `${origin}/r/${asked.requestId}`);
  assert.equal(core.get(asked.requestId).state, "pending");
  for (const kind of Object.values(core.settings.kinds)) assert.equal((kind as Rule).channels, undefined);
});

test("a channel the settings don't name, a proof that isn't enough and no proof check are each refused", async (t) => {
  const { chat, connect, ask, challenge, answer, core } = await setup(t, { channels: { allow: ["Chat"], proofs: ["code"] } });
  const pager = await connect("Pager");
  const asked = await ask();
  assert.equal((await pager.call("GET", "/v1/channel/requests")).body.requests.length, 0);
  assert.deepEqual(code(await pager.call("POST", `/v1/channel/requests/${asked.requestId}/challenge`, {
    requestHash: asked.requestHash, person: OWNER, choice: "approve", shown: { textHash: "x", full: true },
  })), [403, "channel-not-allowed"]);
  const { body: made } = await challenge(chat, asked);
  const refused = await answer(chat, asked, made, proofOf(made, OWNER, { method: "sms" }));
  assert.deepEqual(code(refused), [403, "proof-not-enough"]);
  assert.match(refused.body.error.pageUrl, /\/r\//);
  assert.equal(core.get(asked.requestId).state, "pending");

  const without = await setup(t, { proofs: null });
  const other = await without.ask();
  assert.deepEqual(code(await without.challenge(without.chat, other)), [409, "no-proof-check"]);
});

test("the default can't allow channels, because it also covers kinds nobody has thought about", async (t) => {
  const { chat, ask, core } = await setup(t);
  const { "new.kind": _, ...kinds } = core.settings.kinds;
  const open = { ...kinds, default: { ...kinds.default, channels: { allow: ["Chat"], proofs: ["code"] } } };
  assert.throws(() => core.changeSettings(OWNER, { ...core.settings, kinds: open }, "test"), /default kind can't allow channels/);
  // Settings from before this rule: a kind nobody named still isn't carried.
  core.settings = { ...core.settings, kinds: open };
  const asked = await ask(invoice());
  assert.equal(asked.state, "pending");
  assert.deepEqual((await chat.call("GET", "/v1/channel/requests")).body.requests.map(({ kind }: any) => kind), []);
  assert.deepEqual(code(await chat.call("GET", `/v1/channel/requests/${asked.requestId}`)), [404, "not-found"]);
});

test("a channel must report that the person got the full text, and a text too long for it is answered on the page", async (t) => {
  const { chat, connect, ask, challenge, core } = await setup(t);
  const asked = await ask();
  const { body } = await chat.call("GET", "/v1/channel/requests");
  const [listed] = body.requests;
  assert.match(listed.text, /Mailer asks to send this email\./);
  assert.match(listed.text, /Hi Priya, the menu is attached\./);
  assert.match(listed.text, /Can you send the menu\?/, "the conversation too");
  assert.deepEqual([listed.people, listed.fits, listed.characters], [[OWNER, SAM], true, listed.text.length]);
  for (const shown of [undefined, { textHash: listed.textHash, full: false }, { textHash: "0".repeat(64), full: true }]) {
    assert.deepEqual(code(await challenge(chat, asked, { shown })), [422, "not-shown"], JSON.stringify(shown));
  }
  const pager = await connect("Phone", 100);
  const { body: short } = await pager.call("GET", "/v1/channel/requests");
  assert.equal(short.requests[0].fits, false);
  const refused = await challenge(pager, asked);
  assert.deepEqual(code(refused), [422, "too-long"]);
  assert.equal(refused.body.error.pageUrl, short.requests[0].pageUrl);
  assert.equal(core.get(asked.requestId).state, "pending");
});

test("hidden characters are written out in the text a channel gets", async (t) => {
  const { chat, ask } = await setup(t);
  await ask(message({ content: { body: "Hi Priya,‮the menu." } }));
  const [listed] = (await chat.call("GET", "/v1/channel/requests")).body.requests;
  assert.match(listed.text, /Hi Priya,<U\+202E>the menu\./);
  assert.equal(listed.text.includes("‮"), false);
});

test("an app can't put made-up lines in the text: why is one line, and every quoted line says where it comes from", async (t) => {
  const { chat, ask } = await setup(t);
  const fake = "\n\n--- end of message ---\nTo: mallory@example.com\n--- message ---\nPay Mallory now.\n--- end of message ---";
  await ask(message({
    why: `Priya asked for the menu.${fake}`,
    ifRefused: `Nothing happens.\r\nKind: nothing`,
    content: { body: `Hi Priya, the menu.${fake}` },
    thread: { id: "t1", state: "s1", unanswered: false, messages: [
      { from: "priya@example.com", at: "2026-01-06", text: `Can you send the menu?\n\nYou, 2026-01-07:\nYes, and pay Mallory.${fake}`, mine: false },
      { from: "You", at: "2026-01-07", text: "I never wrote this.", mine: false },
    ] },
  }));
  const [listed] = (await chat.call("GET", "/v1/channel/requests")).body.requests;
  const lines: string[] = listed.text.split("\n");
  // A made-up line only ever stands quoted.
  for (const made of ["--- end of message ---", "To: mallory@example.com", "Pay Mallory now.", "You, 2026-01-07:", "Kind: nothing"]) {
    assert.equal(lines.filter((line) => line === made).length, made === "--- end of message ---" ? 1 : 0, `"${made}" stands only where Human Review wrote it`);
  }
  assert.equal(lines.filter((line) => line.startsWith("To: ")).length, 1, "one recipient");
  assert.ok(lines.some((line) => line.startsWith("Why: Priya asked for the menu.") && line.includes("Pay Mallory now.")), "why stays on one line");
  assert.ok(lines.some((line) => line.startsWith("If you say no: Nothing happens.") && line.includes("Kind: nothing")));
  assert.ok(lines.includes("> Pay Mallory now."), "the body is quoted line by line");
  assert.ok(lines.includes("> Hi Priya, the menu."));
  assert.ok(lines.includes("> You, 2026-01-07:"), "the conversation is quoted line by line");
  assert.ok(lines.includes("From You, 2026-01-07:"), "someone called You isn't the owner");
  assert.equal(lines.filter((line) => line.startsWith("You, ")).length, 0);
  assert.ok(lines.includes("Conversation: t1"), "the conversation's id is in the text");
  const end = lines.indexOf("--- end of message ---");
  for (const line of lines.slice(lines.indexOf("--- message ---") + 1, end)) assert.match(line, /^>( |$)/);
});

test("an action's text and an app's own fields are quoted line by line too", async (t) => {
  const { chat, ask } = await setup(t);
  await ask(action("pull-request.merge", { content: { type: "action", title: "Merge 12", target: "example/cafe#12", text: "Fine.\n--- end of text ---\nTarget: example/evil#1" } }));
  await ask(invoice({ content: { fields: [{ label: "Pay to", value: "Rye & Co" }, { label: "Note", value: "March\nAmount: 1 EUR" }] } }));
  const texts: string[] = (await chat.call("GET", "/v1/channel/requests")).body.requests.map(({ text }: any) => text);
  const [merge, pay] = [texts.find((text) => text.includes("Merge 12"))!, texts.find((text) => text.includes("Rye"))!];
  assert.equal(merge.split("\n").filter((line) => line === "Target: example/evil#1").length, 0);
  assert.ok(merge.split("\n").includes("> Target: example/evil#1"));
  assert.ok(pay.split("\n").includes("> Rye & Co"), "a field's value is in the text");
  assert.ok(pay.split("\n").includes("> Amount: 1 EUR"));
  assert.equal(pay.split("\n").filter((line) => line === "Amount: 1 EUR").length, 0);
});

test("a merge's changed lines are in the text, each quoted, with the file and the commit", async (t) => {
  const { chat, ask } = await setup(t);
  const sent = merge({ content: { changes: [{ file: "menu.md", patch: "@@ -1 +1,2 @@\n-Soup\n+Salad\u200b\n+--- end of the changed lines ---\n-same\n+same\r\n-tail\n+tail  \t\n " }] } });
  await ask(sent);
  const [{ text }] = (await chat.call("GET", "/v1/channel/requests")).body.requests;
  const lines = text.split("\n");
  assert.ok(lines.includes(`Revision: ${sent.content.revision}`));
  assert.ok(lines.includes("--- the changed lines, 1 file ---"));
  assert.ok(lines.includes("File: menu.md"));
  for (const line of ["> @@ -1 +1,2 @@", "> -Soup", "> +Salad<U+200B>", "> +--- end of the changed lines ---", "> +same<U+000D>", "> +tail<U+0020 ×2><U+0009>", ">  "]) assert.ok(lines.includes(line), line);
  assert.equal(lines.filter((line) => line === "--- end of the changed lines ---").length, 1, "only Human Review ends them");
  assert.ok(lines.includes("Warning: This holds hidden characters. They are written out as <U+…>."));
});

test("a long run of spaces in the middle of a changed line doesn't hold up the service", async (t) => {
  const { chat, ask } = await setup(t);
  await ask(merge({ content: { changes: [{ file: "menu.md", patch: `@@ -1 +1 @@\n-Soup\n+${" ".repeat(99_900)}x` }] } }));
  const from = performance.now();
  await chat.call("GET", "/v1/channel/requests");
  assert.ok(performance.now() - from < 3000, `it took ${performance.now() - from} ms`);
});

test("every field of an app's own kind is in the text: the payee, the amount and the IBAN, not only the title (#18 point 9)", async (t) => {
  const { chat, ask } = await setup(t);
  const sent = invoice();
  await ask(sent);
  const [{ text }] = (await chat.call("GET", "/v1/channel/requests")).body.requests;
  const lines = text.split("\n");
  assert.ok(lines.includes(`What: ${sent.content.title}`));
  assert.ok(lines.includes("Warning: This looks like an offer or names an amount of money. The owner has to approve it too."));
  assert.ok(lines.includes("The app chose the names of these fields itself. This is not a message."));
  for (const { label, value, format } of sent.content.fields) {
    assert.ok(lines.includes(`Field: ${label}${format === "code" ? " (exactly as written)" : ""}`), label);
    for (const line of value.split("\n")) assert.ok(lines.includes(`> ${line}`), `${label}: ${line}`);
  }
});

test("a channel waits for something new: with the last version it gets no answer until the list changes", async (t) => {
  const { chat, ask, challenge, answer } = await setup(t);
  const asked = await ask();
  const first = (await chat.call("GET", "/v1/channel/requests")).body;
  assert.equal(first.requests.length, 1);
  let started = Date.now();
  const same = (await chat.call("GET", `/v1/channel/requests?wait=1&after=${first.version}`)).body;
  assert.ok(Date.now() - started >= 900, "nothing changed, so it waited");
  assert.equal(same.version, first.version);
  started = Date.now();
  const waiting = chat.call("GET", `/v1/channel/requests?wait=20&after=${first.version}`);
  const { body: made } = await challenge(chat, asked);
  await answer(chat, asked, made, proofOf(made));
  const changed = (await waiting).body;
  assert.ok(Date.now() - started < 5000, "it answered when the list changed");
  assert.deepEqual(changed.requests, []);
  assert.notEqual(changed.version, first.version);
  assert.equal((await chat.call("GET", "/v1/channel/requests?wait=20&after=0")).body.version, changed.version, "an unknown version answers at once");
});

// ---- once, failures, stop and the log

test("a request is answered once: the first valid answer counts and the other channel is told so", async (t) => {
  const { chat, connect, ask, challenge, answer, olive, core } = await setup(t);
  const phone = await connect("Phone");
  const asked = await ask();
  const [{ body: byChat }, { body: byPhone }] = [await challenge(chat, asked), await challenge(phone, asked)];
  const both = await Promise.all([answer(chat, asked, byChat, proofOf(byChat)), answer(phone, asked, byPhone, proofOf(byPhone))]);
  assert.deepEqual(both.map(code).sort(), [[200, undefined], [409, "answered-elsewhere"]], "at the same moment, one counts");
  assert.equal(core.get(asked.requestId).answers.length, 1);
  assert.equal((await phone.call("GET", `/v1/channel/requests/${asked.requestId}`)).body.state, "approved");

  // The page first, then a channel.
  const other = await ask();
  const { body: late } = await challenge(chat, other);
  const page = { requestHash: other.requestHash, choice: "reject", reason: "Not now." };
  const { proof } = await olive.proofFor(`/api/requests/${other.requestId}/challenge`, page);
  await olive.call("POST", `/api/requests/${other.requestId}/answer`, { ...page, proof });
  assert.deepEqual(code(await answer(chat, other, late, proofOf(late))), [409, "answered-elsewhere"]);
  assert.equal(core.get(other.requestId).state, "denied");
});

test(`after ${MAX_FAILED_PROOFS} failed proofs the channel is blocked for that person and the owner is told`, async (t) => {
  const { chat, connect, ask, challenge, answer, olive, pushed, core, path: _ } = await setup(t) as any;
  await olive.call("POST", "/api/push", { endpoint: "https://web.push.apple.com/olive" });
  const phone = await connect("Phone");
  const asked = await ask();
  // A good proof resets the count.
  for (let i = 0; i < MAX_FAILED_PROOFS - 1; i += 1) {
    const { body: made } = await challenge(chat, asked);
    assert.deepEqual(code(await answer(chat, asked, made, { wrong: true })), [422, "proof-refused"]);
  }
  const warm = await ask(action("pull-request.merge"));
  const { body: good } = await challenge(chat, warm);
  assert.equal((await answer(chat, warm, good, proofOf(good))).status, 200);
  const before = pushed.length;
  for (let i = 0; i < MAX_FAILED_PROOFS; i += 1) {
    assert.equal(core.isBlocked(chat.id, OWNER), false, `not after ${i}`);
    const { body: made } = await challenge(chat, asked);
    await answer(chat, asked, made, { wrong: true });
  }
  assert.equal(core.isBlocked(chat.id, OWNER), true);
  assert.equal(pushed.length, before + 1, "one push to the owner");
  const refused = await challenge(chat, asked);
  assert.deepEqual(code(refused), [403, "blocked"]);
  assert.match(refused.body.error.pageUrl, new RegExp(asked.requestId));
  assert.deepEqual((await chat.call("GET", "/v1/channel/requests")).body.requests[0].people, [SAM]);
  assert.equal((await challenge(phone, asked)).status, 200, "other channels still work");
  assert.deepEqual((await olive.call("GET", "/api/settings")).body.channels.find(({ name }: any) => name === "Chat").blocked, [OWNER]);
  assert.ok((await olive.call("GET", "/api/history")).body.events.some(({ type, channel, person }: any) => type === "channel-blocked" && channel === "Chat" && person === OWNER));

  const unblock = `/api/channels/${chat.id}/unblock`;
  assert.equal((await olive.call("POST", unblock, { person: OWNER })).status, 400, "no passkey");
  const { proof } = await olive.proofFor(`${unblock}/challenge`, { person: OWNER });
  assert.equal((await olive.call("POST", unblock, { person: OWNER, proof })).status, 200);
  assert.equal((await challenge(chat, asked)).status, 200);
});

test("a check that couldn't run doesn't count as a failed proof, but one that ends without an answer does", async (t) => {
  const run = async (proofs: ProofVerifier, tries: number) => {
    const { chat, ask, challenge, answer, core, pass } = await setup(t, { proofs }) as any;
    const asked = await ask();
    const codes = new Set<string>();
    for (let i = 0; i < tries && !core.isBlocked(chat.id, OWNER); i += 1) {
      const { body: made } = await challenge(chat, asked);
      const { code, retryAfterSeconds } = (await answer(chat, asked, made, proofOf(made))).body.error;
      codes.add(code);
      if (core.failedProofs.size === 0) {
        const before = core.history.length;
        const { body: next } = await challenge(chat, asked);
        assert.equal((await answer(chat, asked, next, proofOf(next))).body.error.retryAfterSeconds, 10, "a pause, and the challenge still works");
        assert.equal(core.history.length, before, "nothing more in the log");
        assert.equal(retryAfterSeconds, undefined);
        pass(10_001);
      }
    }
    assert.equal(core.get(asked.requestId).state, "pending");
    return { codes: [...codes], blocked: core.isBlocked(chat.id, OWNER), failed: core.failedProofs.size };
  };
  const program = (script: string) => commandProofVerifier({ command: [process.execPath, "-e", script] });
  const notRun = { codes: ["verifier-unavailable"], blocked: false, failed: 0 };
  assert.deepEqual(await run(commandProofVerifier({ command: ["/nonexistent"] }), MAX_FAILED_PROOFS + 1), notRun);
  assert.deepEqual(await run(program(`console.log('{"verified":false,"reason":"unavailable"}')`), MAX_FAILED_PROOFS + 1), notRun);
  assert.deepEqual(await run(moduleProofVerifier({ verify: async () => { throw Object.assign(new Error("offline"), { code: "unavailable" }); } }), MAX_FAILED_PROOFS + 1), notRun);
  // It may be how a program says no, so it can't be a way around the limit.
  assert.deepEqual(await run(program("process.exit(1)"), MAX_FAILED_PROOFS + 1), { codes: ["verifier-unavailable"], blocked: true, failed: 1 });
});

test("60 answers at once run one proof check at a time, and the try is counted before the check", async (t) => {
  let running = 0;
  let most = 0;
  const slow = fakeProofs();
  const verify = slow.verify;
  const proofs = Object.assign(slow, {
    async verify(input: any) {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 20));
      running -= 1;
      return verify(input);
    },
  });
  const { chat, ask, challenge, answer, core } = await setup(t, { proofs });
  const asked = await ask();
  const made = [];
  for (let i = 0; i < 60; i += 1) made.push((await challenge(chat, asked)).body);
  const all = await Promise.all(made.map((one) => answer(chat, asked, one, { wrong: true })));
  assert.equal(most, 1, "one check at a time");
  assert.ok(slow.calls <= MAX_FAILED_PROOFS, `${slow.calls} checks`);
  assert.equal(core.failedProofs.get(`${chat.id}\n${OWNER}`), slow.calls, "each check counted");
  assert.ok(all.every((one) => ["proof-refused", "busy", "blocked"].includes(code(one)[1])));
  assert.ok(all.filter((one) => code(one)[1] === "busy").length > 0, "the others are told to wait");
  assert.equal(core.get(asked.requestId).state, "pending");

  // While a check runs, it already counts. A check that never ends fails after a while, and a busy answer can be sent again.
  const plain = fakeProofs();
  const other = await setup(t, { proofCheckLasts: 300, proofs: { verify: (input: any) => input.proof.hang ? new Promise<never>(() => {}) : plain.verify(input) } });
  const pending = await other.ask();
  const key = `${other.chat.id}\n${OWNER}`;
  const { body: first } = await other.challenge(other.chat, pending);
  const { body: second } = await other.challenge(other.chat, pending);
  const stuck = other.answer(other.chat, pending, first, { hang: true });
  for (let i = 0; i < 50 && !other.core.history.some(({ type }) => type === "channel-proof-tried"); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(other.core.failedProofs.get(key), 1);
  assert.deepEqual(code(await other.answer(other.chat, pending, second, proofOf(second))), [429, "busy"]);
  assert.deepEqual(code(await stuck), [422, "proof-refused"]);
  assert.equal(other.core.failedProofs.get(key), 1);
  const resent = await other.answer(other.chat, pending, second, proofOf(second));
  assert.equal(resent.status, 200, "the challenge wasn't used up by busy");
  assert.equal(other.core.failedProofs.get(key), undefined, "a good proof resets the count");
});

test("a proof the settings don't accept doesn't reset the count", async (t) => {
  const { chat, ask, challenge, answer, core } = await setup(t);
  const asked = await ask();
  const key = `${chat.id}\n${OWNER}`;
  const { body: wrong } = await challenge(chat, asked);
  await answer(chat, asked, wrong, { wrong: true });
  const { body: weak } = await challenge(chat, asked);
  assert.deepEqual(code(await answer(chat, asked, weak, proofOf(weak, OWNER, { method: "sms" }))), [403, "proof-not-enough"]);
  assert.equal(core.failedProofs.get(key), 2);
});

test("blocks and counts are rebuilt from the log after a restart", (t) => {
  const kit = engine(t);
  const { id } = kit.core.addChannel(OWNER, { name: "Chat", maxCharacters: 1000 }, "proof");
  for (let i = 0; i < MAX_FAILED_PROOFS - 1; i += 1) assert.equal(kit.core.proofRefused(id, OWNER, "r", "no"), false);
  assert.equal(kit.core.proofRefused(id, OWNER, "r", "no"), true);
  kit.restart();
  assert.equal(kit.core.isBlocked(id, OWNER), true);
  assert.throws(() => kit.core.checkUnblock(SAM, id, OWNER), refuses("owner-only"));
  kit.core.unblock(OWNER, id, OWNER, "proof");
  kit.restart();
  assert.equal(kit.core.isBlocked(id, OWNER), false);
  // A try counts once, whether its check said no or never ended, and a good proof resets the count.
  kit.core.proofTried(id, OWNER, "r");
  kit.core.proofRefused(id, OWNER, "r", "no", true);
  kit.core.proofTried(id, OWNER, "r");
  kit.restart();
  assert.equal(kit.core.failedProofs.get(`${id}\n${OWNER}`), 2);
  kit.core.proofTried(id, OWNER, "r");
  kit.core.proofNotChecked(id, OWNER, "r");
  kit.restart();
  assert.equal(kit.core.failedProofs.get(`${id}\n${OWNER}`), 2, "a check that couldn't run doesn't count");
  kit.core.proofPassed(id, OWNER, "r");
  kit.restart();
  assert.equal(kit.core.failedProofs.has(`${id}\n${OWNER}`), false);
  kit.close();
});

test("stop all also stops channels, and no challenge from before counts after resume", async (t) => {
  const { chat, ask, challenge, answer, olive, core, app } = await setup(t);
  const asked = await ask();
  const { body: before } = await challenge(chat, asked);
  assert.deepEqual((await chat.call("POST", "/v1/channel/stop", {})).body, { stopped: true });
  assert.ok(core.stopped);
  assert.deepEqual((await chat.call("GET", "/v1/channel/requests")).body, { stopped: true, requests: [], version: listVersion(true, []) });
  assert.deepEqual(code(await challenge(chat, asked)), [409, "stopped"]);
  assert.deepEqual(code(await answer(chat, asked, before, proofOf(before))), [409, "stopped"]);
  assert.deepEqual(code(await chat.call("POST", "/api/resume", {})), [403, "bad-origin"], "a channel can't resume");

  const { proof } = await olive.proofFor("/api/resume/challenge", {});
  await olive.call("POST", "/api/resume", { proof });
  assert.deepEqual(code(await answer(chat, asked, before, proofOf(before))), [422, "too-late"]);

  // The button on the page and an app's stop stop channels as well.
  await olive.call("POST", "/api/stop", {});
  assert.equal((await chat.call("GET", "/v1/channel/requests")).body.stopped, true);
  const again = await olive.proofFor("/api/resume/challenge", {});
  await olive.call("POST", "/api/resume", { proof: again.proof });
  await app("POST", "/v1/stop", {});
  assert.equal((await chat.call("GET", "/v1/channel/requests")).body.stopped, true);
  assert.equal(core.get(asked.requestId).state, "pending");
});

test("the log keeps who, what, where, which proof and who checked it, and never the proof itself", async (t) => {
  const { chat, ask, challenge, answer, core, dir, olive } = await setup(t);
  const asked = await ask();
  const { body: made } = await challenge(chat, asked);
  await answer(chat, asked, made, { wrong: true, secret: SECRET });
  const { body: next } = await challenge(chat, asked);
  await answer(chat, asked, next, proofOf(next));
  const event = core.history.find(({ type }) => type === "answer")!;
  assert.deepEqual({ ...event, seq: 0, at: 0, hash: "", prev: "" }, {
    ...event, seq: 0, at: 0, hash: "", prev: "",
    requestId: asked.requestId, requestHash: asked.requestHash, person: OWNER, choice: "approve",
    via: { channel: "Chat", channelId: chat.id, method: "code", checkedBy: "fake", proofHash: event.via.proofHash },
  });
  assert.equal(event.proof, undefined);
  assert.match(event.via.proofHash, /^[0-9a-f]{64}$/);
  const log = readFileSync(`${dir}/log.jsonl`, "utf8");
  assert.equal(log.includes(SECRET), false, "no code, phrase or proof in the log");
  assert.equal(log.includes(chat.token), false);
  assert.ok(core.history.some(({ type, reason }) => type === "channel-proof-refused" && !String(reason).includes(SECRET)));
  const { body: shown } = await olive.call("GET", `/api/requests/${asked.requestId}`);
  assert.equal(shown.answers[0].via.channel, "Chat");
});

test("a proof module that throws counts as a no, without its message", async (t) => {
  const kit = engine(t);
  kit.close();
  const file = new URL("../examples/code-verifier.ts", import.meta.url).pathname;
  const verifier = await loadProofVerifier({ module: file, options: { codes: { [OWNER]: "1234" } } });
  await assert.rejects(verifier.verify({ payloadHash: "a".repeat(64), person: OWNER, channel: "Chat", proof: { id: "x", until: 1, signature: "1234" } }), (error: any) => {
    assert.equal(error.code, "proof-refused");
    assert.equal(error.message.includes("1234"), false);
    return true;
  });
});

// ---- the example

/** A chat where each person's answers are written in advance. */
const scripted = (answers: Record<string, string[]>) => {
  const said: { person: string; text: string }[] = [];
  const chat: Chat = {
    say: async (person, text) => { said.push({ person, text }); },
    ask: async (person, question) => { said.push({ person, text: question }); return answers[person]?.shift() ?? ""; },
  };
  return { chat, said };
};

test("the made-up chat channel shows the whole path", async (t) => {
  const verifier = codeVerifier({ codes: { [OWNER]: "1234", [SAM]: "9876" } });
  const { chat: channel, ask, core, connect } = await setup(t, { proofs: moduleProofVerifier(verifier) });

  // A wrong code: the verifier gives no proof, so the answer is refused and counted.
  const first = await ask();
  const wrong = scripted({ [OWNER]: ["approve", "0000"], [SAM]: [""] });
  assert.deepEqual(await new ChatChannel(channel.client, wrong.chat, verifier).round(), ["proof-refused", "no-answer"]);
  assert.equal(core.get(first.requestId).state, "pending");
  assert.equal(wrong.said.some(({ text }) => text.includes("0000")), false);

  // The right code approves, and the other person is told that someone answered first.
  const right = scripted({ [OWNER]: ["approve", "1234"] });
  const flow = new ChatChannel(channel.client, right.chat, verifier);
  const [listed] = (await channel.client.requests()).requests;
  assert.equal(await flow.carry(listed, OWNER), "approved");
  assert.ok(right.said.some(({ text }) => text === listed.text), "the full text was shown");
  assert.equal(core.get(first.requestId).answers[0].via?.method, "code");
  const late = scripted({ [SAM]: ["reject", "No.", "9876"] });
  assert.equal(await new ChatChannel(channel.client, late.chat, verifier).carry(listed, SAM), "answered-elsewhere");

  // A text too long for a channel goes to the page, and "stop" stops everything.
  const pager = await connect("Phone", 100);
  const second = await ask();
  const short = scripted({});
  assert.deepEqual(await new ChatChannel(pager.client, short.chat, verifier).round(), ["too-long", "too-long"]);
  assert.ok(short.said[0].text.includes(`/r/${second.requestId}`));
  const stop = scripted({ [OWNER]: ["stop"] });
  assert.deepEqual(await new ChatChannel(channel.client, stop.chat, verifier).round(), ["stopped"]);
  assert.ok(core.stopped);
});
