import { createHash, createPublicKey, randomBytes, randomUUID, verify as checkSignature } from "node:crypto";
import { Refusal } from "../src/errors.ts";
import type { Verifier } from "../src/verifier.ts";

/**
 * A passkey check for the demo and the tests. It also shows what an adapter looks like.
 * DON'T use it for real approvals: it forgets everything on restart, any code enrols anyone, and nobody audited it.
 */
export function create({ origin, code = "DEMO" }: { origin: string; code?: string }): Verifier {
  const rpId = new URL(origin).hostname;
  const keys = new Map<string, { person: string; key: ReturnType<typeof createPublicKey> }>();
  const open = new Map<string, { person: string; challenge: string; payloadHash?: string }>();
  const no = (why: string): never => { throw new Refusal("proof-refused", `The passkey check said no: ${why}.`, 422); };
  const bytes = (text: unknown) => Buffer.from(String(text), "base64url");
  const sha = (...parts: Uint8Array[]) => createHash("sha256").update(Buffer.concat(parts)).digest();
  const issue = (person: string, payloadHash?: string) => {
    const id = randomUUID();
    const challenge = (payloadHash ? sha(randomBytes(32), Buffer.from(payloadHash, "hex")) : randomBytes(32)).toString("base64url");
    open.set(id, { person, challenge, payloadHash });
    return { id, challenge };
  };
  const take = (id: unknown, person: string, type: string, clientData: Buffer) => {
    const made = open.get(String(id)) ?? no("unknown_challenge");
    open.delete(String(id));
    const client = JSON.parse(clientData.toString());
    if (made.person !== person || client.type !== type || client.origin !== origin || client.challenge !== made.challenge) no("wrong_challenge");
    return made;
  };
  const checkDevice = (data: Buffer) => {
    if (!data.subarray(0, 32).equals(sha(Buffer.from(rpId)))) no("wrong_relying_party");
    if ((data[32] & 0b101) !== 0b101) no("user_not_verified");
  };

  return {
    proofType: "local",
    async registerBegin(input) {
      if (input.code !== code) throw new Refusal("proof-refused", "This code is wrong or too old. Get a new one.", 422);
      const { id, challenge } = issue(input.person);
      return { registrationId: id, publicKey: {
        challenge, rp: { id: rpId, name: "Human Review demo" }, user: { id: bytes(sha(Buffer.from(input.person)).toString("base64url")).toString("base64url"), name: input.person, displayName: input.person },
        pubKeyCredParams: [{ type: "public-key", alg: -7 }], authenticatorSelection: { userVerification: "required", residentKey: "preferred" }, attestation: "none",
      } };
    },
    async registerFinish({ person, registrationId, credential }: any) {
      take(registrationId, person, "webauthn.create", bytes(credential.response.clientDataJSON));
      const data: Buffer = readCbor(bytes(credential.response.attestationObject)).get("authData");
      checkDevice(data);
      const idLength = data.readUInt16BE(53);
      const cose = readCbor(data.subarray(55 + idLength));
      const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: cose.get(-2).toString("base64url"), y: cose.get(-3).toString("base64url") } });
      keys.set(data.subarray(55, 55 + idLength).toString("base64url"), { person, key });
      return { registered: true };
    },
    async challenge({ payloadHash, person }) {
      const mine = [...keys].filter(([, key]) => key.person === person).map(([id]) => ({ type: "public-key", id }));
      if (!mine.length) no("no_passkey");
      const { id, challenge } = issue(person, payloadHash);
      return { challengeId: id, publicKey: { challenge, rpId, allowCredentials: mine, userVerification: "required", timeout: 300_000 } };
    },
    async verify({ payloadHash, person, proof }) {
      const clientData = bytes(proof.clientDataJSON);
      const data = bytes(proof.authenticatorData);
      if (take(proof.challengeId, person, "webauthn.get", clientData).payloadHash !== payloadHash) no("payload_mismatch");
      const known = keys.get(String(proof.credentialId));
      if (known?.person !== person) no("unknown_credential");
      checkDevice(data);
      if (!checkSignature("sha256", Buffer.concat([data, sha(clientData)]), known!.key, bytes(proof.signature))) no("bad_signature");
    },
  };
}

/** Just enough CBOR for a passkey's public data. */
function readCbor(data: Buffer): any {
  let at = 0;
  const read = (): any => {
    const first = data[at++];
    const type = first >> 5;
    const short = first & 31;
    const size = short < 24 ? 0 : 2 ** (short - 24);
    const value = size ? data.readUIntBE(at, size) : short;
    at += size;
    if (type === 0) return value;
    if (type === 1) return -1 - value;
    if (type === 2 || type === 3) { const part = data.subarray(at, at += value); return type === 2 ? part : part.toString(); }
    if (type === 4) return Array.from({ length: value }, read);
    if (type === 5) return new Map(Array.from({ length: value }, () => [read(), read()] as [any, any]));
    throw new Error("Unexpected CBOR");
  };
  return read();
}
