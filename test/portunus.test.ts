import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { hashOf } from "../src/canonical.ts";
import { checkConfig } from "../src/config.ts";
import { Portunus, type PortunusRequest } from "../src/portunus.ts";
import { fakePortunus, portunusRequest } from "./fake-portunus.ts";
import { OWNER, SAM } from "./helpers.ts";
import { service } from "./service.ts";

const code = ({ status, body }: any) => [status, body.error?.code];
const decides = (fake: ReturnType<typeof fakePortunus>) => fake.calls().filter(({ args }) => args[1] === "decide");

test("Portunus: a command without an absolute path, or without Portunus's own home, is refused", () => {
  const home = { PORTUNUS_HOME: "/home/olive/.portunus" };
  for (const config of [{ command: ["portunus"], env: home }, { command: [], env: home }, { command: ["/usr/bin/portunus"], env: {} },
    { command: ["/usr/bin/portunus"], env: { PORTUNUS_HOME: "portunus" } }]) {
    assert.throws(() => new Portunus(config), /absolute/);
    assert.throws(() => checkConfig({ owner: OWNER, origin: "https://review.example.com", port: 7806, verifier: {}, portunus: config }), /absolute|at least 1/);
  }
  assert.throws(() => checkConfig({ owner: OWNER, origin: "https://review.example.com", port: 7806, verifier: {}, portunus: { command: ["/usr/bin/portunus"], env: home, extra: 1 } }), /unknown field/);
  assert.ok(new Portunus({ command: ["/usr/bin/portunus"], env: home }));
});

test("Portunus: when it can't be reached, nothing is approved", async (t) => {
  const gone = new Portunus({ command: ["/nonexistent/portunus"], env: { PORTUNUS_HOME: "/nonexistent/.portunus" } });
  await assert.rejects(gone.list(), { code: "portunus-unavailable", message: /can't be reached. Nothing was approved/ });
  await assert.rejects(gone.decide({ requestHash: "a".repeat(64), choice: "approve", person: OWNER, proof: {} }), { code: "portunus-unavailable" });
  const { signIn } = await service(t, { portunus: gone });
  const olive = await signIn();
  const { body } = await olive.call("GET", "/api/queue");
  assert.deepEqual(body.portunus.requests, []);
  assert.match(body.portunus.problem, /can't be reached/);
  assert.deepEqual(code(await olive.call("POST", `/api/portunus/${"a".repeat(64)}/challenge`, { choice: "approve" })), [502, "portunus-unavailable"]);
});

test("Portunus: an answer it doesn't confirm counts as unknown, and is not sent again", async (t) => {
  const fake = fakePortunus(t, { timeoutSeconds: 1 });
  const { signIn } = await service(t, { portunus: fake.portunus });
  const olive = await signIn();
  for (const broken of [{ garbled: true }, { hangs: true }, { forgets: true }]) {
    const path = `/api/portunus/${fake.add(portunusRequest({ requestId: `req-${Object.keys(broken)[0]}` })).requestHash}`;
    const { proof } = await olive.proofFor(`${path}/challenge`, { choice: "approve" });
    const before = decides(fake).length;
    fake.set(broken);
    const answered = await olive.call("POST", `${path}/answer`, { choice: "approve", proof });
    fake.set({ garbled: false, hangs: false, forgets: false });
    assert.deepEqual(code(answered), [502, "outcome-unknown"]);
    assert.match(answered.body.error.message, /isn't known whether it counts.*terminal/);
    if (!("hangs" in broken)) assert.equal(decides(fake).length, before + 1, "sent once");
  }
});

test("Portunus: what it no longer lists is dropped", async (t) => {
  const fake = fakePortunus(t);
  const first = fake.add();
  const second = fake.add(portunusRequest({ requestId: "req-2" }));
  assert.deepEqual((await fake.portunus.list()).map(({ requestHash }) => requestHash), [first.requestHash, second.requestHash]);
  fake.set({ items: fake.items().map((item) => item.requestHash === first.requestHash ? { ...item, done: "approve" } : item) });
  assert.deepEqual((await fake.portunus.list()).map(({ requestHash }) => requestHash), [second.requestHash]);
  await assert.rejects(fake.portunus.find(first.requestHash), { code: "not-found", status: 404 });
  const { signIn } = await service(t, { portunus: fake.portunus });
  const olive = await signIn();
  assert.deepEqual(code(await olive.call("GET", `/api/portunus/${first.requestHash}`)), [404, "not-found"]);
  assert.deepEqual(code(await olive.call("POST", `/api/portunus/${first.requestHash}/challenge`, { choice: "approve" })), [404, "not-found"]);
  fake.set({ enabled: false });
  assert.deepEqual(await fake.portunus.list(), [], "turned off in Portunus");
});

test("Portunus: what can't be shown in full is listed, but can't be answered", async (t) => {
  const fake = fakePortunus(t);
  const request = portunusRequest();
  fake.add(portunusRequest({ requestId: "extra", extra: "unseen" }));
  fake.add(portunusRequest({ requestId: "verified", requester: { verified: true } }));
  fake.add(portunusRequest({ requestId: "secret", item: { value: "hunter2" } }));
  fake.add(portunusRequest({ requestId: "format", format: "portunus.human-request/2" }));
  fake.add(portunusRequest({ requestId: "two-lines", question: "Use it?\nAlso the other one" }));
  fake.add(portunusRequest({ requestId: "changed" }), { changed: true });
  // Portunus lists it under one hash, but sends something else.
  fake.set({ items: [...fake.items(), { requestHash: hashOf({ ...request, requestId: "other" }), request }] });
  const listed = await fake.portunus.list();
  assert.equal(listed.length, 7);
  assert.deepEqual(listed.map(({ problem }) => !!problem), Array(7).fill(true));
  assert.match(listed[0].problem!, /unknown field "extra"/);
  assert.match(listed[1].problem!, /verified must be false/);
  assert.match(listed[2].problem!, /unknown field "value"/);
  assert.match(listed[3].problem!, /format that this version doesn't know/);
  assert.match(listed[4].problem!, /one line/);
  assert.match(listed[5].problem!, /changed after it was asked.*terminal/);
  assert.match(listed[6].problem!, /doesn't fit its hash/);
  assert.equal(listed[2].request.item, undefined, "only what the list says is shown");
  const { signIn } = await service(t, { portunus: fake.portunus });
  const olive = await signIn();
  for (const { requestHash } of listed) {
    assert.deepEqual(code(await olive.call("POST", `/api/portunus/${requestHash}/challenge`, { choice: "reject" })), [409, "unknown-format"]);
  }
  assert.equal(fake.calls().filter(({ args }) => args[0] === "passkey").length, 0);
});

test("Portunus: a request it couldn't send just now is asked for again", async (t) => {
  const fake = fakePortunus(t);
  const { request } = fake.add();
  fake.set({ busy: true });
  assert.match((await fake.portunus.list())[0].problem!, /^Portunus was busy with another step. Try again. \(busy\) It can't be answered here now.$/);
  fake.set({ busy: false });
  assert.deepEqual((await fake.portunus.list())[0].request, request);
});

test("Portunus: someone it doesn't ask sees nothing and can't answer", async (t) => {
  const fake = fakePortunus(t);
  const { requestHash } = fake.add();
  const { signIn } = await service(t, { portunus: fake.portunus });
  const sam = await signIn(SAM);
  assert.deepEqual((await sam.call("GET", "/api/queue")).body.portunus.requests, []);
  assert.deepEqual(code(await sam.call("GET", `/api/portunus/${requestHash}`)), [404, "not-found"]);
  assert.deepEqual(code(await sam.call("POST", `/api/portunus/${requestHash}/challenge`, { choice: "reject", reason: "Not mine" })), [403, "not-yours"]);
  assert.deepEqual(code(await sam.call("POST", `/api/portunus/${requestHash}/answer`, { choice: "approve", proof: { ok: "x", person: SAM } })), [403, "not-yours"]);
  assert.equal(decides(fake).length, 0);
});

test("Portunus: its no is shown and not tried again", async (t) => {
  const fake = fakePortunus(t);
  const path = `/api/portunus/${fake.add().requestHash}`;
  const { signIn } = await service(t, { portunus: fake.portunus });
  const olive = await signIn();
  const { proof } = await olive.proofFor(`${path}/challenge`, { choice: "approve" });
  fake.set({ refuse: { reason: "terminal_only", message: "this item can only be answered at the terminal" } });
  const refused = await olive.call("POST", `${path}/answer`, { choice: "approve", proof });
  assert.deepEqual(code(refused), [409, "portunus-refused"]);
  assert.equal(refused.body.error.reason, "terminal_only");
  assert.match(refused.body.error.message, /only at its terminal. Your answer was not recorded/);
  assert.equal(decides(fake).length, 1);
  fake.set({ refuse: { reason: "bad_signature", message: "the passkey signature is wrong" } });
  assert.match((await olive.call("POST", `${path}/answer`, { choice: "approve", proof })).body.error.message, /Portunus said no: the passkey signature is wrong/);
  // A proof for something else: Portunus checks the hash itself.
  fake.set({ refuse: undefined });
  const other = await olive.call("POST", `${path}/answer`, { choice: "reject", reason: "No", proof });
  assert.deepEqual([...code(other), other.body.error.reason], [409, "portunus-refused", "payload_mismatch"]);
  assert.deepEqual(code(await olive.call("POST", `${path}/answer`, { choice: "approve" })), [400, "invalid-input"], "no proof, nothing sent");
  assert.equal(decides(fake).length, 3);
});

test("Portunus: while everything is stopped, only a no goes through", async (t) => {
  const fake = fakePortunus(t);
  const path = `/api/portunus/${fake.add().requestHash}`;
  const { signIn, core } = await service(t, { portunus: fake.portunus });
  const olive = await signIn();
  const { proof } = await olive.proofFor(`${path}/challenge`, { choice: "approve" });
  core.stop("test");
  assert.deepEqual(code(await olive.call("POST", `${path}/challenge`, { choice: "approve" })), [409, "stopped"]);
  assert.deepEqual(code(await olive.call("POST", `${path}/answer`, { choice: "approve", proof })), [409, "stopped"]);
  assert.deepEqual(code(await olive.call("POST", `${path}/challenge`, { choice: "abstain" })), [400, "invalid-input"]);
  const body = { choice: "reject", reason: "Not while it is stopped" };
  const no = await olive.proofFor(`${path}/challenge`, body);
  assert.equal((await olive.call("POST", `${path}/answer`, { ...body, proof: no.proof })).body.recorded, true);
  assert.deepEqual(decides(fake).map(({ input }) => input.choice), ["reject"]);
});

test("Portunus: the page shows its request, the passkey signs Votum's payload, and the answer goes back on standard input", async (t) => {
  const fake = fakePortunus(t);
  const { requestHash, request } = fake.add();
  const { signIn } = await service(t, { portunus: fake.portunus });
  const olive = await signIn();
  assert.equal((await olive.call("GET", "/api/me")).body.portunus, true);
  const { body } = await olive.call("GET", "/api/queue");
  assert.deepEqual(body.portunus, { requests: [{ requestHash, request }] });
  assert.deepEqual((await olive.call("GET", `/api/portunus/${requestHash}`)).body, { requestHash, request });
  const path = `/api/portunus/${requestHash}`;
  const answer = { choice: "approve", reason: "For the spring menu" };
  const challenge = (await olive.call("POST", `${path}/challenge`, answer)).body;
  assert.equal(challenge.proofType, "portunus-passkey");
  const payloadHash = hashOf({ requestHash, choice: "approve", reason: "For the spring menu", person: OWNER });
  assert.equal(challenge.publicKey.payloadHash, payloadHash);
  const asked = fake.calls().find(({ args }) => args[0] === "passkey")!;
  assert.deepEqual(asked.args, ["passkey", "challenge", "--payload-hash", payloadHash, `--person=${OWNER}`]);
  // A clean environment: nothing of the service's own is passed on, only where Portunus's home is.
  // macOS adds __CF_USER_TEXT_ENCODING to every process.
  assert.deepEqual(asked.env.filter((name) => !["PATH", "HOME", "LANG"].includes(name) && !name.startsWith("__CF_")), ["PORTUNUS_HOME"]);
  const proof = { ok: payloadHash, person: OWNER };
  assert.equal((await olive.call("POST", `${path}/answer`, { ...answer, proof })).body.recorded, true);
  const [sent] = decides(fake);
  assert.deepEqual(sent.args, ["review", "decide", "--json"]);
  assert.deepEqual(sent.input, { format: "portunus.human-decision/1", requestHash, choice: "approve", person: OWNER, reason: "For the spring menu", proof });
  assert.deepEqual((await olive.call("GET", "/api/queue")).body.portunus.requests, [], "answered, so Portunus no longer lists it");
  // Without a reason, the payload has none either, as in Portunus.
  const plain = fake.add(portunusRequest({ requestId: "req-2" }));
  assert.equal((await olive.call("POST", `/api/portunus/${plain.requestHash}/challenge`, { choice: "approve" })).body.publicKey.payloadHash,
    hashOf({ requestHash: plain.requestHash, choice: "approve", person: OWNER }));
});

test("Portunus: each new request is pushed once to the people it asks", async (t) => {
  const fake = fakePortunus(t);
  const { requestHash } = fake.add(portunusRequest({ approvers: [OWNER, SAM] }));
  const found: PortunusRequest[] = [];
  const stop = fake.portunus.watch(fake.seen, (item) => found.push(item), 0.2);
  for (let tries = 0; !found.length && tries < 50; tries++) await sleep(50);
  await sleep(500);
  stop();
  assert.deepEqual(found.map((item) => [item.requestHash, item.request.approvers]), [[requestHash, [OWNER, SAM]]]);
  const again: PortunusRequest[] = [];
  const stopAgain = new Portunus(fake.config).watch(fake.seen, (item) => again.push(item), 0.2);
  await sleep(500);
  stopAgain();
  assert.deepEqual(again, [], "remembered across restarts");
});
