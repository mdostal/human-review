import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Passkeys, makeCode } from "../src/passkeys.ts";
import { authenticator } from "./authenticator.ts";
import { OWNER, SAM, message, tempDir } from "./helpers.ts";
import { service } from "./service.ts";

/** A service with the built-in check and the owner's passkey made with the setup code. */
async function withPasskeys(t: TestContext) {
  const home = tempDir(t);
  let passkeys!: Passkeys;
  const s = await service(t, { verifier: (origin) => (passkeys = new Passkeys({ home, origins: [origin] })) });
  const page = { Origin: s.origin };
  const device = authenticator();
  const enrol = async (person: string, code: string, with_ = device) => {
    const begun = await s.call("POST", "/api/enrol/begin", { person, code }, page);
    assert.equal(begun.status, 200, JSON.stringify(begun.body));
    return s.call("POST", "/api/enrol/finish", { person, code, registrationId: begun.body.registrationId, credential: with_.create(begun.body.publicKey, { origin: s.origin }) }, page);
  };
  assert.equal((await enrol(OWNER, makeCode(home, { purpose: "setup", person: null, origin: s.origin }))).status, 200);
  const signIn = async (person = OWNER, with_ = device) => {
    const begun = await s.call("POST", "/api/sign-in/begin", { person }, page);
    const done = await s.call("POST", "/api/sign-in/finish", { person, nonce: begun.body.nonce, proof: with_.get(begun.body, { origin: s.origin }) }, page);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    const cookie = done.headers.get("set-cookie")!.split(";")[0];
    return (method: string, path: string, body?: unknown) => s.call(method, path, body, { ...page, Cookie: cookie });
  };
  return { ...s, home, device, enrol, signIn, passkeys: () => passkeys };
}

test("built-in: the owner signs in and approves with the passkey made at setup", async (t) => {
  const { app, signIn, device, origin } = await withPasskeys(t);
  const { body: filed } = await app("POST", "/v1/requests", message());
  const as = await signIn();
  const answer = { requestHash: filed.requestHash, choice: "approve" };
  const challenge = (await as("POST", `/api/requests/${filed.requestId}/challenge`, answer)).body;
  assert.ok(challenge.publicKey, JSON.stringify(challenge));
  const done = await as("POST", `/api/requests/${filed.requestId}/answer`, { ...answer, proof: device.get(challenge, { origin }) });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.state, "approved");
});

test("built-in: a second passkey needs an approval, and the code works once for that person", async (t) => {
  const { signIn, device, enrol, origin, call } = await withPasskeys(t);
  const as = await signIn();
  // Without a proof, or with a proof for another invitation, there is no code.
  const begun = (await as("POST", "/api/passkeys/invite/challenge", { person: SAM })).body;
  assert.equal((await as("POST", "/api/passkeys/invite", { person: SAM, nonce: begun.nonce })).status, 400);
  const other = (await as("POST", "/api/passkeys/invite/challenge", { person: OWNER })).body;
  const wrong = await as("POST", "/api/passkeys/invite", { person: SAM, nonce: other.nonce, proof: device.get(other, { origin }) });
  assert.equal(wrong.status, 422);

  const again = (await as("POST", "/api/passkeys/invite/challenge", { person: SAM })).body;
  const made = await as("POST", "/api/passkeys/invite", { person: SAM, nonce: again.nonce, proof: device.get(again, { origin }) });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  const link = new URL(made.body.link);
  assert.equal(link.origin + link.pathname, `${origin}/enrol`);
  assert.equal(link.search, "", "the code is only after #, so the browser never sends it");
  const code = new URLSearchParams(link.hash.slice(1)).get("code")!;

  const sams = authenticator();
  assert.equal((await call("POST", "/api/enrol/begin", { person: OWNER, code }, { Origin: origin })).status, 422, "the code is for Sam only");
  assert.equal((await enrol(SAM, code, sams)).status, 200);
  assert.equal((await call("POST", "/api/enrol/begin", { person: SAM, code }, { Origin: origin })).status, 422, "used up");
  await signIn(SAM, sams);
});

test("built-in: only the owner invites somebody else; a person may add a passkey of their own", async (t) => {
  const { signIn, enrol, home, origin, passkeys } = await withPasskeys(t);
  const sams = authenticator();
  await enrol(SAM, passkeys().invite(SAM, origin), sams);
  const sam = await signIn(SAM, sams);
  assert.equal((await sam("POST", "/api/passkeys/invite/challenge", { person: OWNER })).status, 403);
  assert.equal((await sam("POST", "/api/passkeys/invite/challenge", { person: SAM })).status, 200);
  assert.equal((await sam("POST", "/api/passkeys/invite/challenge", { person: "eve@example.com" })).status, 403);
  // Sam sees only Sam's passkeys; the owner sees all, never a key.
  assert.deepEqual((await sam("GET", "/api/passkeys")).body.passkeys.map((key: any) => key.person), [SAM]);
  const owner = await signIn();
  const all = (await owner("GET", "/api/passkeys")).body.passkeys;
  assert.deepEqual(all.map((key: any) => key.person), [OWNER, SAM]);
  assert.ok(all.every((key: any) => !("publicKey" in key)));
  assert.throws(() => makeCode(home, { purpose: "setup", person: null, origin }), { code: "set-up-already" });
});

test("built-in: nobody signed in gets no invitation", async (t) => {
  const { call, origin } = await withPasskeys(t);
  const page = { Origin: origin };
  assert.equal((await call("POST", "/api/passkeys/invite/challenge", { person: SAM }, page)).status, 401);
  assert.equal((await call("POST", "/api/passkeys/invite", { person: SAM, nonce: "x", proof: {} }, page)).status, 401);
});

test("built-in: the practice approval needs the passkey, works once, and writes nothing", async (t) => {
  const { signIn, device, origin, call, dir } = await withPasskeys(t);
  assert.equal((await call("POST", "/api/sample/challenge", {}, { Origin: origin })).status, 401);
  const as = await signIn();
  const before = readFileSync(join(dir, "log.jsonl"), "utf8");
  const begun = (await as("POST", "/api/sample/challenge", {})).body;
  assert.equal((await as("POST", "/api/sample", { nonce: begun.nonce })).status, 400, "no proof");
  const other = (await as("POST", "/api/sample/challenge", {})).body;
  assert.equal((await as("POST", "/api/sample", { nonce: begun.nonce, proof: device.get(other, { origin }) })).status, 422, "a proof for another nonce");
  const again = (await as("POST", "/api/sample/challenge", {})).body;
  const proof = device.get(again, { origin });
  assert.deepEqual((await as("POST", "/api/sample", { nonce: again.nonce, proof })).body, { approved: true });
  assert.equal((await as("POST", "/api/sample", { nonce: again.nonce, proof })).status, 422, "once");
  assert.equal(readFileSync(join(dir, "log.jsonl"), "utf8"), before);
  assert.equal((await call("GET", "/api/me")).body.passkeys, "built-in");
});
