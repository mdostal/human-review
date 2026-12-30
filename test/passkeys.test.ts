import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Passkeys, makeCode, readCbor, readPasskeys } from "../src/passkeys.ts";
import { authenticator } from "./authenticator.ts";
import { MINUTE, OWNER, SAM, tempDir } from "./helpers.ts";

const LOCAL = "http://localhost:7806";
const TAILNET = "https://cafe.example-tailnet.ts.net";
const HASH = "a".repeat(64);
const refused = (why: string | RegExp) => ({ code: "proof-refused", message: typeof why === "string" ? new RegExp(why) : why });

function setUp(t: TestContext, origins = [LOCAL]) {
  const home = tempDir(t);
  let now = Date.UTC(2026, 11, 29, 14);
  const passkeys = new Passkeys({ home, origins, now: () => now });
  return { home, passkeys, later: (ms: number) => { now += ms; }, now: () => now };
}

/** Enrols a device with a code and returns it. */
async function enrol(passkeys: Passkeys, code: string, person = OWNER, origin = LOCAL, device = authenticator()) {
  const { registrationId, publicKey } = await passkeys.registerBegin({ person, code, origin });
  await passkeys.registerFinish({ person, code, registrationId, credential: device.create(publicKey, { origin }), label: "Laptop" });
  return device;
}
const approve = async (passkeys: Passkeys, device: ReturnType<typeof authenticator>, over: { person?: string; origin?: string; payloadHash?: string; signedAs?: string } = {}) => {
  const { person = OWNER, origin = LOCAL, payloadHash = HASH } = over;
  const challenge = await passkeys.challenge({ payloadHash, person, origin });
  return passkeys.verify({ payloadHash: over.signedAs ?? payloadHash, person, proof: device.get(challenge, { origin }) });
};

test("the first passkey needs the setup code, and only works while nobody has one", async (t) => {
  const { home, passkeys } = setUp(t);
  await assert.rejects(passkeys.registerBegin({ person: OWNER, code: "x".repeat(22) }), refused("code is wrong"));
  const code = makeCode(home, { purpose: "setup", person: null, origin: LOCAL });
  await enrol(passkeys, code);
  assert.equal(passkeys.hasAny(), true);
  // Used up, and no second setup code once somebody has a passkey.
  await assert.rejects(passkeys.registerBegin({ person: SAM, code }), refused("code is wrong"));
  assert.throws(() => makeCode(home, { purpose: "setup", person: null, origin: LOCAL }), { code: "set-up-already" });
});

test("a setup code is good for 10 minutes, at its own address, and a new one replaces it", async (t) => {
  const { home, passkeys, later, now } = setUp(t, [LOCAL, TAILNET]);
  const old = makeCode(home, { purpose: "setup", person: null, origin: LOCAL, now: now() });
  const code = makeCode(home, { purpose: "setup", person: null, origin: LOCAL, now: now() });
  await assert.rejects(passkeys.registerBegin({ person: OWNER, code: old, origin: LOCAL }), refused("code is wrong"));
  await assert.rejects(passkeys.registerBegin({ person: OWNER, code, origin: TAILNET }), refused("code is wrong"));
  later(10 * MINUTE + 1);
  await assert.rejects(passkeys.registerBegin({ person: OWNER, code, origin: LOCAL }), refused("code is wrong"));
});

test("after a move, a setup code at the new address is only for someone who has a passkey, and only once", async (t) => {
  const { home, passkeys } = setUp(t, [LOCAL, TAILNET]);
  await enrol(passkeys, makeCode(home, { purpose: "setup", person: null, origin: LOCAL }));
  // Nobody new becomes somebody through a move, and the old address stays set up.
  assert.throws(() => makeCode(home, { purpose: "setup", person: null, origin: TAILNET }), { code: "set-up-already" });
  assert.throws(() => makeCode(home, { purpose: "setup", person: SAM, origin: TAILNET }), { code: "set-up-already" });
  assert.throws(() => makeCode(home, { purpose: "setup", person: OWNER, origin: LOCAL }), { code: "set-up-already" });
  const code = makeCode(home, { purpose: "setup", person: OWNER, origin: TAILNET });
  await assert.rejects(passkeys.registerBegin({ person: SAM, code, origin: TAILNET }), refused("code is wrong"));
  await enrol(passkeys, code, OWNER, TAILNET);
  assert.deepEqual(readPasskeys(home).map((key) => key.origin), [LOCAL, TAILNET]);
  assert.throws(() => makeCode(home, { purpose: "setup", person: OWNER, origin: TAILNET }), { code: "set-up-already" });
});

test("two setups racing: only the first finishes", async (t) => {
  const { home, passkeys } = setUp(t);
  const code = makeCode(home, { purpose: "setup", person: null, origin: LOCAL });
  const [first, second] = [authenticator(), authenticator()];
  const a = await passkeys.registerBegin({ person: OWNER, code, origin: LOCAL });
  const b = await passkeys.registerBegin({ person: SAM, code, origin: LOCAL });
  await passkeys.registerFinish({ person: OWNER, code, registrationId: a.registrationId, credential: first.create(a.publicKey, { origin: LOCAL }) });
  await assert.rejects(passkeys.registerFinish({ person: SAM, code, registrationId: b.registrationId, credential: second.create(b.publicKey, { origin: LOCAL }) }), refused("code is wrong"));
  assert.deepEqual(readPasskeys(home).map((key) => key.person), [OWNER]);
});

test("a later passkey needs an invitation for exactly that person and address", async (t) => {
  const { home, passkeys } = setUp(t, [LOCAL, TAILNET]);
  await enrol(passkeys, makeCode(home, { purpose: "setup", person: null, origin: LOCAL }));
  const code = passkeys.invite(SAM, LOCAL);
  await assert.rejects(passkeys.registerBegin({ person: OWNER, code, origin: LOCAL }), refused("code is wrong"));
  await assert.rejects(passkeys.registerBegin({ person: SAM, code, origin: TAILNET }), refused("code is wrong"));
  const device = await enrol(passkeys, code, SAM);
  await approve(passkeys, device, { person: SAM });
  await assert.rejects(passkeys.registerBegin({ person: SAM, code, origin: LOCAL }), refused("code is wrong"));
});

test("the code is stored only as a hash, and the files only for this user", async (t) => {
  const { home, passkeys } = setUp(t);
  const code = makeCode(home, { purpose: "setup", person: null, origin: LOCAL });
  assert.doesNotMatch(readFileSync(join(home, "enrol-codes.json"), "utf8"), new RegExp(code));
  await enrol(passkeys, code);
  if (process.platform !== "win32") {
    for (const file of ["passkeys.json", "enrol-codes.json"]) assert.equal(statSync(join(home, file)).mode & 0o077, 0, file);
  }
});

test("enrolment refuses a device that didn't check the person, another address or another challenge", async (t) => {
  const { home, passkeys } = setUp(t, [LOCAL, TAILNET]);
  const code = makeCode(home, { purpose: "setup", person: null, origin: LOCAL });
  const device = authenticator();
  const tries: [string, (publicKey: any) => any][] = [
    ["user_not_verified", (publicKey) => device.create(publicKey, { origin: LOCAL, verified: false })],
    ["wrong_address", (publicKey) => device.create(publicKey, { origin: TAILNET })],
    ["wrong_relying_party", (publicKey) => device.create(publicKey, { origin: LOCAL, rpId: "example.com" })],
    ["wrong_challenge", (publicKey) => device.create({ ...publicKey, challenge: "AAAA" }, { origin: LOCAL })],
    ["wrong_challenge", (publicKey) => device.create(publicKey, { origin: LOCAL, type: "webauthn.get" })],
  ];
  for (const [why, make] of tries) {
    const { registrationId, publicKey } = await passkeys.registerBegin({ person: OWNER, code, origin: LOCAL });
    await assert.rejects(passkeys.registerFinish({ person: OWNER, code, registrationId, credential: make(publicKey) }), refused(why), why);
  }
  // A challenge is used up by a failed try too.
  const { registrationId, publicKey } = await passkeys.registerBegin({ person: OWNER, code, origin: LOCAL });
  await assert.rejects(passkeys.registerFinish({ person: SAM, code, registrationId, credential: device.create(publicKey, { origin: LOCAL }) }), refused("wrong_challenge"));
  await assert.rejects(passkeys.registerFinish({ person: OWNER, code, registrationId, credential: device.create(publicKey, { origin: LOCAL }) }), refused("unknown_challenge"));
  assert.equal(passkeys.hasAny(), false);
});

test("approves with ES256 and RS256, each only for the payload it was asked for", async (t) => {
  const { home, passkeys } = setUp(t);
  const ec = await enrol(passkeys, makeCode(home, { purpose: "setup", person: null, origin: LOCAL }));
  const rsa = await enrol(passkeys, passkeys.invite(OWNER), OWNER, LOCAL, authenticator({ alg: -257 }));
  await approve(passkeys, ec);
  await approve(passkeys, rsa);
  await assert.rejects(approve(passkeys, ec, { signedAs: "b".repeat(64) }), refused("payload_mismatch"));
  assert.deepEqual(readPasskeys(home).map((key) => key.alg), [-7, -257]);
});

test("an approval is refused without the person checked, for another person, at another address or replayed", async (t) => {
  const { home, passkeys, later } = setUp(t, [LOCAL, TAILNET]);
  const device = await enrol(passkeys, makeCode(home, { purpose: "setup", person: null, origin: LOCAL }));
  await enrol(passkeys, passkeys.invite(SAM), SAM, LOCAL);

  let challenge = await passkeys.challenge({ payloadHash: HASH, person: OWNER, origin: LOCAL });
  await assert.rejects(passkeys.verify({ payloadHash: HASH, person: OWNER, proof: device.get(challenge, { origin: LOCAL, verified: false }) }), refused("user_not_verified"));
  challenge = await passkeys.challenge({ payloadHash: HASH, person: SAM, origin: LOCAL });
  await assert.rejects(passkeys.verify({ payloadHash: HASH, person: SAM, proof: device.get(challenge, { origin: LOCAL }) }), refused("unknown_credential"));
  // The passkey from localhost counts only there.
  await assert.rejects(passkeys.challenge({ payloadHash: HASH, person: OWNER, origin: TAILNET }), refused("no_passkey"));
  challenge = await passkeys.challenge({ payloadHash: HASH, person: OWNER, origin: LOCAL });
  await assert.rejects(passkeys.verify({ payloadHash: HASH, person: OWNER, proof: device.get(challenge, { origin: TAILNET }) }), refused("wrong_address"));

  challenge = await passkeys.challenge({ payloadHash: HASH, person: OWNER, origin: LOCAL });
  const proof = device.get(challenge, { origin: LOCAL });
  await passkeys.verify({ payloadHash: HASH, person: OWNER, proof });
  await assert.rejects(passkeys.verify({ payloadHash: HASH, person: OWNER, proof }), refused("unknown_challenge"));

  challenge = await passkeys.challenge({ payloadHash: HASH, person: OWNER, origin: LOCAL });
  later(5 * MINUTE + 1);
  await assert.rejects(passkeys.verify({ payloadHash: HASH, person: OWNER, proof: device.get(challenge, { origin: LOCAL }) }), refused("too_late"));
  await assert.rejects(passkeys.challenge({ payloadHash: HASH, person: OWNER, origin: "http://localhost:9999" }), refused("unknown_address"));
});

test("a bad signature and a count that goes back are refused; a device that doesn't count is fine", async (t) => {
  const { home, passkeys } = setUp(t);
  const device = await enrol(passkeys, makeCode(home, { purpose: "setup", person: null, origin: LOCAL }));
  let challenge = await passkeys.challenge({ payloadHash: HASH, person: OWNER, origin: LOCAL });
  const proof = device.get(challenge, { origin: LOCAL });
  const signature = Buffer.from(proof.signature, "base64url");
  signature[signature.length - 1] ^= 1;
  await assert.rejects(passkeys.verify({ payloadHash: HASH, person: OWNER, proof: { ...proof, signature: signature.toString("base64url") } }), refused("bad_signature"));
  await approve(passkeys, device);
  device.rewind();
  await assert.rejects(approve(passkeys, device), refused("sign_count"));

  const still = await enrol(passkeys, passkeys.invite(OWNER), OWNER, LOCAL, authenticator({ counting: false }));
  await approve(passkeys, still);
  await approve(passkeys, still);
});

test("the passkey file survives a restart", async (t) => {
  const { home, passkeys } = setUp(t);
  const device = await enrol(passkeys, makeCode(home, { purpose: "setup", person: null, origin: LOCAL }));
  const again = new Passkeys({ home, origins: [LOCAL] });
  await approve(again, device);
  assert.deepEqual(again.list().map(({ person, origin, label }) => ({ person, origin, label })), [{ person: OWNER, origin: LOCAL, label: "Laptop" }]);
});

test("CBOR: refuses what a device never sends", () => {
  assert.throws(() => readCbor(Buffer.from([0x9f])), /not supported/);
  assert.throws(() => readCbor(Buffer.from([0x42, 0x01])), /too early/);
  assert.throws(() => readCbor(Buffer.from([0x01, 0x02])), /extra bytes/);
  assert.throws(() => readCbor(Buffer.from([0xa2, 0x01, 0x01, 0x01, 0x02])), /twice/);
  assert.throws(() => readCbor(Buffer.from([0x81, 0x81, 0x81, 0x81, 0x81, 0x81, 0x00])), /deep/);
});
