import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chmodSync } from "node:fs";
import { test } from "node:test";
import { hashOf } from "../src/canonical.ts";
import { PROOF_VERIFY, SignedInPresses, askService, serveChecks } from "../src/signedin.ts";
import { fakeVotum, votumMessage, votumRequest } from "./fake-votum.ts";
import { OWNER, SAM, tempDir } from "./helpers.ts";
import { service } from "./service.ts";

const HASH = "a".repeat(64);
const check = (proof: unknown, over: object = {}) => ({ format: PROOF_VERIFY, payloadHash: HASH, person: OWNER, channel: "page", proof, ...over });

test("Signed in: never a yes for another method, channel, person, payload or a second check", () => {
  let now = 1_000_000;
  const presses = new SignedInPresses(() => now);
  const reasons = (input: unknown) => (presses.check(input) as { reason?: string }).reason;
  // Each check below gets a fresh press, so only the one difference can be the reason.
  const fresh = () => presses.issue(HASH, OWNER);
  for (const type of ["passkey", "totp", "key-pair", "key-pair-and-totp", undefined]) {
    assert.equal(reasons(check({ ...fresh(), type })), "not-signed-in", `${type} is never Human Review's to vouch for`);
  }
  assert.equal(reasons(check({ ...fresh(), factors: ["passkey"] })), "not-signed-in", "nothing may be added to the proof");
  for (const channel of ["Chat", "Email", "", undefined]) assert.equal(reasons(check(fresh(), { channel })), "channel-not-page");
  assert.equal(reasons(check(fresh(), { format: "human-review.proof-verify/2" })), "unknown-format");
  assert.equal(reasons(check(fresh(), { person: SAM })), "does-not-match");
  assert.equal(reasons(check(fresh(), { payloadHash: "b".repeat(64) })), "does-not-match");
  for (const input of [null, [], "x", check(null), check([]), check({ type: "signed-in", pressId: "short" })]) assert.equal(presses.check(input).verified, false);

  const wrongFormat = fresh();
  assert.equal(reasons(check(wrongFormat, { format: "x" })), "unknown-format");
  assert.equal(reasons(check(wrongFormat)), "unknown-or-used", "a check of the wrong kind uses it up too");

  const used = fresh();
  assert.equal(presses.check(check(used)).verified, true);
  assert.equal(reasons(check(used)), "unknown-or-used", "once only");
  const wrong = fresh();
  assert.equal(reasons(check(wrong, { person: SAM })), "does-not-match");
  assert.equal(reasons(check(wrong)), "unknown-or-used", "a wrong check uses it up as well");

  const late = fresh();
  now += 60_001;
  assert.equal(reasons(check(late)), "unknown-or-used", "only within a minute");

  const replaced = fresh();
  const newer = fresh();
  assert.equal(reasons(check(replaced)), "unknown-or-used", "one check per challenge: a new press for it replaces the old one");
  assert.equal(presses.check(check(newer)).verified, true);
  const stopped = fresh();
  presses.clear();
  assert.equal(reasons(check(stopped)), "unknown-or-used", "a stop voids every press");
});

test("Signed in: the yes names the method, the factor and who checked it, and nothing secret", () => {
  const presses = new SignedInPresses(() => 5000);
  const proof = presses.issue(HASH, OWNER);
  assert.deepEqual(presses.check(check(proof)), {
    verified: true, payloadHash: HASH, person: OWNER, channel: "page", method: "signed-in", factors: ["signed-in"], checkedBy: "human-review", checkedAt: 5000, expiresAt: 65_000,
  });
});

test("Signed in: without the running service the command says unavailable, and with it each press is checked once", async (t) => {
  const path = `${tempDir(t)}/verify.sock`;
  const input = (proof: unknown) => JSON.stringify(check(proof), null, 2);
  assert.deepEqual(await askService(input({}), path), { verified: false, reason: "unavailable" });
  const presses = new SignedInPresses();
  const server = await serveChecks(presses, path);
  t.after(() => server.close());
  assert.deepEqual(await askService("not json", path), { verified: false, reason: "bad-input" });
  const proof = presses.issue(HASH, OWNER);
  assert.equal((await askService(input(proof), path)).verified, true);
  assert.deepEqual(await askService(input(proof), path), { verified: false, reason: "unknown-or-used" });
  // The real command, as Votum runs it.
  const again = presses.issue(HASH, OWNER);
  const command = promisify(execFile)(process.execPath, ["src/cli.ts", "verify", "--json"], { env: { ...process.env, HUMAN_REVIEW_HOME: path.replace(/\/verify\.sock$/, "") } });
  command.child.stdin!.end(input(again));
  assert.equal(JSON.parse((await command).stdout).method, "signed-in");
});

test("Signed in: one press on a Votum request sends a proof that only Human Review's check accepts, once", async (t) => {
  const fake = await fakeVotum(t);
  const presses = new SignedInPresses();
  const { signIn, call, origin } = await service(t, { votum: fake.votum, press: true, presses });
  const { requestHash } = fake.add(votumRequest());
  const olive = await signIn();
  const path = `/api/votum/${requestHash}/answer`;
  assert.equal((await call("POST", path, { choice: "approve" }, { Origin: origin, Cookie: olive.cookie, "Sec-Fetch-Site": "cross-site" })).status, 403, "not from another site");
  assert.equal((await olive.call("POST", path, { choice: "approve" })).body.recorded, true);
  const sent = fake.calls.find(({ path }) => path === "POST /v1/human-decisions")!.body;
  assert.equal(sent.proof.type, "signed-in");
  const payloadHash = hashOf({ requestHash, choice: "approve", person: OWNER });
  assert.deepEqual(presses.check(check(sent.proof, { payloadHash, person: SAM })), { verified: false, reason: "does-not-match" });
  assert.equal(fake.calls.filter(({ path }) => path === "POST /v1/human-decisions").length, 1, "the 403 never reached Votum");
});

test("Signed in: no press for Votum on a plain http address", async (t) => {
  const fake = await fakeVotum(t);
  const { signIn } = await service(t, { votum: fake.votum, press: true, httpsOnly: true });
  const { requestHash } = fake.add(votumRequest());
  const answered = await (await signIn()).call("POST", `/api/votum/${requestHash}/answer`, { choice: "approve" });
  assert.deepEqual([answered.status, answered.body.error.code], [422, "passkey-needed"]);
  assert.equal(fake.calls.some(({ path }) => path === "POST /v1/human-decisions"), false);
});

test("Signed in: Votum's proof checks the press it was made for", async (t) => {
  const fake = await fakeVotum(t);
  const presses = new SignedInPresses();
  const { signIn } = await service(t, { votum: fake.votum, press: true, presses });
  const { requestHash } = fake.add(votumRequest());
  await (await signIn()).call("POST", `/api/votum/${requestHash}/answer`, { choice: "approve" });
  const { proof } = fake.calls.find(({ path }) => path === "POST /v1/human-decisions")!.body;
  const payloadHash = hashOf({ requestHash, choice: "approve", person: OWNER });
  assert.equal(presses.check(check(proof, { payloadHash })).verified, true);
  assert.equal(presses.check(check(proof, { payloadHash })).verified, false);
});

test("Signed in: no press for a Votum offer, nor to let through what Votum stopped", async (t) => {
  const fake = await fakeVotum(t);
  const { signIn } = await service(t, { votum: fake.votum, press: true });
  const olive = await signIn();
  const offer = fake.add(votumMessage({ warnings: ["offer"] }));
  const stopped = fake.add(votumRequest({ asks: "overrule", seat: null }));
  for (const [{ requestHash }, choice] of [[offer, "approve"], [stopped, "overrule"], [stopped, "approve"]] as const) {
    const answered = await olive.call("POST", `/api/votum/${requestHash}/answer`, { choice, reason: "Fine." });
    assert.deepEqual([answered.status, answered.body.error.code], [422, "passkey-needed"], `${choice} on ${requestHash}`);
  }
  assert.equal(fake.calls.some(({ path }) => path === "POST /v1/human-decisions"), false);
  // A plain message still takes one press, so the refusal above is about the offer.
  const { requestHash } = fake.add(votumMessage());
  assert.equal((await olive.call("POST", `/api/votum/${requestHash}/answer`, { choice: "approve" })).body.recorded, true);
});

test("Signed in: no socket in a folder others may enter, and no trust in a socket that isn't private", async (t) => {
  const dir = tempDir(t);
  const path = `${dir}/verify.sock`;
  chmodSync(dir, 0o755);
  await assert.rejects(serveChecks(new SignedInPresses(), path), /must belong to you alone/);
  chmodSync(dir, 0o700);
  const presses = new SignedInPresses();
  const server = await serveChecks(presses, path);
  t.after(() => server.close());
  const proof = presses.issue(HASH, OWNER);
  // Someone else could have put the socket there: the command doesn't ask it, and the press stays unused.
  chmodSync(dir, 0o755);
  assert.deepEqual(await askService(JSON.stringify(check(proof)), path), { verified: false, reason: "unavailable" });
  chmodSync(dir, 0o700);
  assert.equal((await askService(JSON.stringify(check(proof)), path)).verified, true);
});
