import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { Engine } from "../src/engine.ts";
import { Log } from "../src/log.ts";
import { firstSettings, parseSettings } from "../src/settings.ts";
import { OWNER, SAM, action, engine, invoice, message, refuses, tempDir } from "./helpers.ts";
import { service } from "./service.ts";

const code = ({ status, body }: any) => [status, body.error?.code];
const answerOf = (asked: any, over = {}) => ({ requestHash: asked.requestHash, choice: "approve", ...over });

test("one press: the default kind and a channel proof can't be called signed-in", () => {
  const settings = firstSettings(OWNER);
  assert.throws(() => parseSettings({ ...settings, kinds: { ...settings.kinds, default: { ...settings.kinds.default, answer: "signed-in" } } }), /default kind needs a passkey/);
  assert.throws(() => parseSettings({ ...settings, kinds: { ...settings.kinds, "message.send": { ...settings.kinds["message.send"], channels: { allow: ["chat"], proofs: ["signed-in"] } } } }), /one press/);
  assert.throws(() => parseSettings({ ...settings, kinds: { ...settings.kinds, "message.send": { ...settings.kinds["message.send"], answer: "yes" } } }), /signed-in, passkey/);
  // The first settings: one press for everyday things, a passkey for secrets and for every kind nobody named.
  assert.deepEqual(Object.entries(settings.kinds).map(([kind, rule]) => [kind, rule.answer ?? "passkey"]), [
    ["default", "passkey"], ["message.send", "signed-in"], ["pull-request.merge", "signed-in"], ["portunus.password", "passkey"], ["portunus.password.dev", "passkey"],
  ]);
});

test("a new install starts with one press for everyday things; an older log keeps the passkey everywhere", (t) => {
  const kit = engine(t);
  assert.equal(kit.core.settings.kinds["message.send"].answer, "signed-in");
  kit.restart();
  assert.equal(kit.core.settings.kinds["message.send"].answer, "signed-in", "the first entry says the log started with it");
  assert.deepEqual(Object.values(firstSettings(OWNER, false).kinds).map(({ answer }) => answer), [undefined, undefined, undefined, undefined, undefined]);
  const path = join(tempDir(t), "log.jsonl");
  const old = new Log(path);
  old.append("started", 1_700_000_000_000, {});
  old.close();
  const log = new Log(path);
  t.after(() => log.close());
  const core = new Engine(log, OWNER);
  assert.equal(core.settings.kinds["message.send"].answer, undefined);
  const { token } = core.addApp(OWNER, { name: "Mailer", kinds: ["message.send"] }, "proof");
  const asked = core.ask(core.appByToken(token)!, message());
  assert.throws(() => core.pressAnswer(asked.request.requestId, OWNER, answerOf(asked)), refuses("passkey-needed"));
});

test("one press is refused for a passkey kind, an unnamed kind, an offer, and a kind that needs a passkey since", (t) => {
  const kit = engine(t, { "message.send": { answer: "signed-in" }, "pull-request.merge": { answer: "signed-in" } });
  const press = (entry: any) => kit.core.pressAnswer(entry.request.requestId, OWNER, answerOf(entry));
  assert.throws(() => press(kit.ask(action("portunus.password"))), refuses("passkey-needed"));
  assert.throws(() => press(kit.ask(invoice())), refuses("passkey-needed"), "new.kind falls to the default");
  assert.throws(() => press(kit.ask(message({ offer: true }))), refuses("passkey-needed"));
  const before = kit.ask(message());
  const settings = structuredClone(kit.core.settings);
  delete settings.kinds["message.send"].answer;
  kit.core.changeSettings(OWNER, settings, "proof");
  assert.throws(() => press(before), refuses("passkey-needed"), "made under one press, but the setting changed");
  assert.throws(() => press(kit.ask(message())), refuses("passkey-needed"), "made under the new setting");
  assert.ok([...kit.core.entries.values()].every((entry) => entry.state === "pending" && !entry.answers.length));
  assert.equal(press(kit.ask(merge())).state, "approved");
  assert.equal(kit.core.get(kit.core.entries.keys().toArray().at(-1)!).answers[0].press, true);
});

const merge = () => action("pull-request.merge");

test("one press: no session, another site, a sign-out and an old session answer nothing", async (t) => {
  let clock = Date.now();
  const { app, call, signIn, origin, core } = await service(t, { press: true, now: () => clock });
  const { body: asked } = await app("POST", "/v1/requests", message());
  const path = `/api/requests/${asked.requestId}/answer`;
  assert.deepEqual(code(await call("POST", path, answerOf(asked), { Origin: origin })), [401, "signed-out"]);
  const olive = await signIn();
  assert.deepEqual(code(await call("POST", path, answerOf(asked), { Cookie: olive.cookie })), [403, "bad-origin"], "no Origin");
  assert.deepEqual(code(await call("POST", path, answerOf(asked), { Cookie: olive.cookie, Origin: "https://evil.example" })), [403, "bad-origin"]);
  assert.deepEqual(code(await call("POST", path, answerOf(asked), { Cookie: olive.cookie, Origin: origin, "Sec-Fetch-Site": "cross-site" })), [403, "bad-origin"]);
  assert.deepEqual(code(await call("POST", path, answerOf(asked), { Cookie: olive.cookie, Origin: origin, "Sec-Fetch-Site": "same-site" })), [403, "bad-origin"]);
  assert.deepEqual(code(await olive.call("POST", path, { requestHash: "0".repeat(64), choice: "approve" })), [409, "hash-mismatch"]);
  clock += 7 * 24 * 3600_000 + 1;
  assert.deepEqual(code(await olive.call("POST", path, answerOf(asked))), [401, "signed-out"], "the sign-in lasts seven days");
  clock = Date.now();
  const again = await signIn();
  const other = await signIn();
  await other.call("POST", "/api/sign-out/everywhere", {});
  for (const each of [olive, again, other]) assert.deepEqual(code(await each.call("POST", path, answerOf(asked))), [401, "signed-out"]);
  assert.equal(core.get(asked.requestId).state, "pending");
  assert.ok(core.history.some(({ type, by }) => type === "signed-out-everywhere" && by === OWNER));
  const last = await signIn();
  const done = await last.call("POST", path, answerOf(asked));
  assert.deepEqual([done.status, done.body.state, done.body.answers[0].press], [200, "approved", true]);
  const listed = await last.call("GET", "/api/history?proof=signed-in");
  assert.deepEqual(listed.body.rows.map(({ answers }: any) => answers.map(({ proof }: any) => proof)), [["signed-in"]]);
  assert.deepEqual((await last.call("GET", "/api/history?proof=passkey")).body.rows, []);
});

test("one press: only an approver, and a refusal still needs a reason", async (t) => {
  const { app, signIn, core } = await service(t, { press: true });
  const { body: asked } = await app("POST", "/v1/requests", message());
  const sam = await signIn(SAM);
  const path = `/api/requests/${asked.requestId}/answer`;
  assert.deepEqual(code(await sam.call("POST", path, answerOf(asked))), [403, "not-yours"]);
  const olive = await signIn();
  assert.deepEqual(code(await olive.call("POST", path, answerOf(asked, { choice: "reject" }))), [422, "missing-reason"]);
  await olive.call("POST", "/api/stop", {});
  assert.deepEqual(code(await olive.call("POST", path, answerOf(asked))), [409, "stopped"]);
  assert.equal(core.get(asked.requestId).state, "pending");
});

test("one press: on a plain http address it is off, because every localhost port gets the cookie", async (t) => {
  const { app, signIn, core } = await service(t, { press: true, httpsOnly: true });
  const { body: asked } = await app("POST", "/v1/requests", message());
  const olive = await signIn();
  assert.equal((await olive.call("GET", `/api/requests/${asked.requestId}`)).body.press, false);
  assert.deepEqual(code(await olive.call("POST", `/api/requests/${asked.requestId}/answer`, answerOf(asked))), [422, "passkey-needed"]);
  assert.equal(core.get(asked.requestId).state, "pending");
});
