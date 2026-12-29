import assert from "node:assert/strict";
import { request } from "node:http";
import { test } from "node:test";
import { hashOf } from "../src/canonical.ts";
import { HumanReview } from "../src/client.ts";
import { OWNER, SAM, action, message } from "./helpers.ts";
import { service } from "./service.ts";

const code = ({ status, body }: any) => [status, body.error?.code];

test("R1, R13: an app asks, a person approves, and the app sends once", async (t) => {
  const { app, signIn, call } = await service(t);
  assert.deepEqual(code(await call("POST", "/v1/requests", message(), { Authorization: "Bearer nonsense" })), [401, "unauthorized"]);
  const asked = await app("POST", "/v1/requests", message());
  assert.deepEqual([asked.status, asked.body.state], [201, "pending"]);
  const path = `/requests/${asked.body.requestId}`;
  const olive = await signIn();
  const answer = { requestHash: asked.body.requestHash, choice: "approve" };
  const waiting = app("GET", `/v1${path}?wait=20`);
  const { proof } = await olive.proofFor(`/api${path}/challenge`, answer);
  assert.equal((await olive.call("POST", `/api${path}/answer`, { ...answer, proof })).body.state, "approved");
  assert.equal((await waiting).body.state, "approved", "the waiting call ends at once");
  const use = { requestHash: asked.body.requestHash, threadState: "s1" };
  const both = await Promise.all([app("POST", `/v1${path}/use`, use), app("POST", `/v1${path}/use`, use)]);
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409], "two calls at the same moment give one permission");
});

test("R6, R23: a session alone changes nothing, and a signature fits only what was signed", async (t) => {
  const { app, signIn, core } = await service(t);
  const [one, two] = [await app("POST", "/v1/requests", message()), await app("POST", "/v1/requests", message())].map(({ body }) => body);
  const olive = await signIn();
  const answer = { requestHash: one.requestHash, choice: "approve" };
  const path = `/api/requests/${one.requestId}`;
  const { proof } = await olive.proofFor(`${path}/challenge`, answer);
  const refused = [
    await olive.call("POST", `${path}/answer`, answer),
    await olive.call("POST", `${path}/answer`, { ...answer, proof: {} }),
    await olive.call("POST", `${path}/answer`, { ...answer, reason: "added", proof }),
    await olive.call("POST", `/api/requests/${two.requestId}/answer`, { requestHash: two.requestHash, choice: "approve", proof }),
    await olive.call("POST", "/api/settings", { settings: { ...core.settings }, proof }),
    await olive.call("POST", "/api/apps", { app: { name: "Evil", kinds: ["portunus.password.dev"] }, nonce: "x", proof }),
  ];
  assert.ok(refused.every(({ status }) => status >= 400), JSON.stringify(refused.map(code)));
  await olive.call("POST", "/api/stop", {});
  assert.equal((await olive.call("POST", "/api/resume", { proof })).status, 422);
  assert.ok(core.stopped);
  assert.deepEqual([...core.entries.values()].map((entry) => entry.state), ["pending", "pending"]);
});

test("the answer without warnings is signed exactly as Votum would", async (t) => {
  const { app, signIn, verifier } = await service(t);
  const { body } = await app("POST", "/v1/requests", message());
  const olive = await signIn();
  await olive.proofFor(`/api/requests/${body.requestId}/challenge`, { requestHash: body.requestHash, choice: "approve", reason: "ok" });
  assert.equal((verifier as any).seen.at(-1), hashOf({ requestHash: body.requestHash, choice: "approve", reason: "ok", person: OWNER }));
});

test("R17: settings and apps change with the owner's proof only", async (t) => {
  const { signIn, core, call } = await service(t);
  const olive = await signIn();
  const settings = structuredClone(core.settings);
  settings.kinds["message.send"].approvalLastsSeconds = 3600;
  const replaces = hashOf(core.settings);
  const first = await olive.proofFor("/api/settings/challenge", { settings, replaces });
  assert.equal((await olive.call("POST", "/api/settings", { settings, replaces, proof: first.proof })).status, 200);
  assert.equal(core.settings.kinds["message.send"].approvalLastsSeconds, 3600);
  assert.deepEqual(code(await olive.call("POST", "/api/settings", { settings, replaces, proof: first.proof })), [409, "changed-meanwhile"], "an old tab");
  assert.equal((await olive.call("POST", "/api/settings", { settings, replaces: hashOf(core.settings), proof: first.proof })).status, 422, "the old proof is for the old settings");

  const app = { name: "CI", kinds: ["pull-request.merge"] };
  const { nonce, proof } = await olive.proofFor("/api/apps/challenge", { app });
  const added = await olive.call("POST", "/api/apps", { app, nonce, proof });
  assert.match(added.body.token, /^hr_/);
  assert.deepEqual(code(await call("POST", "/v1/requests", message(), { Authorization: `Bearer ${added.body.token}` })), [403, "kind-not-allowed"]);
  const listed = await olive.call("GET", "/api/settings");
  assert.doesNotMatch(JSON.stringify(listed.body) + JSON.stringify((await olive.call("GET", "/api/history")).body), /tokenHash|hr_/);

  const sam = await signIn(SAM);
  assert.deepEqual(code(await sam.call("POST", "/api/settings/challenge", { settings })), [403, "owner-only"]);
  assert.equal((await sam.call("POST", "/api/stop", {})).status, 200, "anyone signed in can stop");
  assert.deepEqual(code(await sam.call("POST", "/api/resume/challenge", {})), [403, "owner-only"]);
  assert.deepEqual(code(await sam.call("POST", `/api/apps/${added.body.id}/remove`, {})), [403, "owner-only"]);
  assert.equal((await olive.call("POST", `/api/apps/${added.body.id}/remove`, {})).status, 400, "removing needs a passkey too");
  const removal = await olive.proofFor(`/api/apps/${added.body.id}/remove/challenge`, {});
  await olive.call("POST", `/api/apps/${added.body.id}/remove`, { proof: removal.proof });
  assert.equal((await call("POST", "/v1/stop", {}, { Authorization: `Bearer ${added.body.token}` })).status, 401);
});

test("the first steps count a request only for those who can approve it, and for the owner", async (t) => {
  const { core, app, signIn } = await service(t);
  const [olive, sam] = [await signIn(OWNER), await signIn(SAM)];
  const asked = async (who: typeof sam) => (await who.call("GET", "/api/queue")).body.setup.asked;
  const kinds = (approvers: string[]) => core.changeSettings(OWNER, { ...core.settings, kinds: { ...core.settings.kinds, "message.send": { ...core.settings.kinds.default, approvers } } }, "test");
  assert.deepEqual([await asked(olive), await asked(sam)], [false, false]);
  kinds([OWNER]);
  assert.equal((await app("POST", "/v1/requests", message())).status, 201);
  assert.deepEqual([await asked(olive), await asked(sam)], [true, false]);
  kinds([OWNER, SAM]);
  assert.equal((await app("POST", "/v1/requests", message({ content: { to: ["ben@example.com"] } }))).status, 201);
  assert.deepEqual([await asked(olive), await asked(sam)], [true, true]);
});

test("other sites, other hosts and strangers get nothing", async (t) => {
  const { call, app, signIn, origin, port } = await service(t);
  const olive = await signIn();
  assert.equal((await call("GET", "/api/queue")).status, 401);
  assert.deepEqual(code(await call("POST", "/api/sign-in/begin", { person: OWNER }, { Origin: "https://evil.example" })), [403, "bad-origin"]);
  assert.deepEqual(code(await call("POST", "/api/sign-in/begin", { person: OWNER })), [403, "bad-origin"]);
  assert.deepEqual(code(await call("GET", "/health", undefined, { Origin: origin })), [403, "bad-origin"]);
  assert.equal((await olive.call("GET", "/nothing")).status, 404);
  assert.equal((await olive.call("GET", "/api/stop")).status, 405);
  assert.equal((await app("POST", "/v1/requests", { ...message(), extra: 1 })).status, 400);
  const status = await new Promise((resolve) => request({ port, host: "127.0.0.1", path: "/", headers: { Host: "evil.example" } }, (r) => { r.resume(); resolve(r.statusCode); }).end());
  assert.equal(status, 403);
  const page = await call("GET", "/");
  assert.match(page.headers.get("content-security-policy")!, /default-src 'none'.*frame-ancestors 'none'/);
});

test("R20: a push goes to the approvers, is empty, and only to push services", async (t) => {
  const sent: any[] = [];
  const { app, signIn } = await service(t, { send: async (url, init) => { sent.push({ url, ...init }); return { status: 201 }; } });
  const olive = await signIn();
  for (const endpoint of ["http://fcm.googleapis.com/x", "https://evil.example/x", "https://fcm.googleapis.com.evil.example/", "https://169.254.169.254/", "https://web.push.apple.com:8443/x", 5]) {
    assert.equal((await olive.call("POST", "/api/push", { endpoint })).status, 400, String(endpoint));
  }
  await olive.call("POST", "/api/push", { endpoint: "https://web.push.apple.com/abc" });
  await app("POST", "/v1/requests", message());
  await app("POST", "/v1/requests", action("portunus.password.dev"));
  assert.equal(sent.length, 1, "an automatic approval doesn't ring");
  assert.equal(sent[0].body, undefined);
  assert.match(sent[0].headers.Authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]{86}, k=[\w-]{87}$/);
  assert.doesNotMatch(JSON.stringify(sent), /menu|priya/i);
});

test("the client follows an edit, sends what was approved, and never sends twice", async (t) => {
  const { origin, token, core } = await service(t);
  const review = new HumanReview({ url: origin, token });
  const first = await review.ask({ ...message(), key: "mail-1" } as any);
  assert.equal((await review.ask({ ...message(), key: "mail-1" } as any)).requestId, first.requestId, "asking again after a lost answer");
  await assert.rejects(review.ask({ ...message({ content: { body: "Other" } }), key: "mail-1" } as any), { code: "key-reused" });
  const waiting = review.wait(first.requestId, 20);
  const edited = core.edit(first.requestId, OWNER, { requestHash: first.requestHash, subject: "Menu", body: "Edited text." });
  core.answer(edited.request.requestId, OWNER, { requestHash: edited.requestHash, choice: "approve" }, "p");
  const status = await waiting;
  assert.equal(status.requestId, edited.request.requestId);
  let sends = 0;
  const send = async (content: any) => { sends += 1; assert.equal(content.body, "Edited text."); throw new Error("connection lost"); };
  await assert.rejects(review.sendOnce(status, async () => "s1", send), /connection lost/);
  await assert.rejects(review.sendOnce(status, async () => "s1", send), { code: "not-approved" });
  assert.deepEqual([sends, core.get(status.requestId).result!.outcome], [1, "unknown"]);
});

test("R15: with the service down, or its log damaged, the client gets no permission", async (t) => {
  const down = new HumanReview({ url: "http://127.0.0.1:9", token: "hr_x" });
  await assert.rejects(down.ask(message() as any), { code: "unreachable" });
  const { origin, token, dir, call } = await service(t);
  const { appendFileSync } = await import("node:fs");
  appendFileSync(`${dir}/log.jsonl`, "x");
  assert.equal((await call("GET", "/health")).status, 503);
  await assert.rejects(new HumanReview({ url: origin, token }).ask(message() as any), { code: "internal" });
});

test("one app can't use up the connections, and nobody can lock the owner out", async (t) => {
  const { app, call, signIn, origin } = await service(t);
  const { body } = await app("POST", "/v1/requests", message());
  const waits = Array.from({ length: 14 }, () => app("GET", `/v1/requests/${body.requestId}?wait=2`));
  const answers = await Promise.all(waits);
  assert.equal(answers.filter(({ status }) => status === 429).length, 4);
  assert.equal((await app("GET", `/v1/requests/${body.requestId}?wait=1`)).status, 200, "ended waits are given back");
  for (let i = 0; i < 60; i += 1) await call("POST", "/api/sign-in/begin", { person: OWNER }, { Origin: origin });
  assert.equal((await (await signIn()).call("GET", "/api/queue")).status, 200);
});

test("a sent message stays sent when its result can't be recorded", async (t) => {
  const { origin, token, core } = await service(t);
  const review = new HumanReview({ url: origin, token });
  const asked = await review.ask(message() as any);
  core.answer(asked.requestId, OWNER, { requestHash: asked.requestHash, choice: "approve" }, "p");
  const sent = await review.sendOnce(await review.status(asked.requestId), async () => "s1", async () => {
    core.result = () => { throw new Error("disk full"); };
    return "message-id";
  });
  assert.equal(sent, "message-id");
});
