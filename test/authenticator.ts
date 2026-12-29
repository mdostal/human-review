import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

/** Just enough CBOR to write what a device writes. */
export function cbor(value: any): Buffer {
  const head = (type: number, length: number) => {
    if (length < 24) return Buffer.from([(type << 5) | length]);
    if (length < 256) return Buffer.from([(type << 5) | 24, length]);
    const out = Buffer.alloc(3);
    out[0] = (type << 5) | 25;
    out.writeUInt16BE(length, 1);
    return out;
  };
  if (typeof value === "number") return value >= 0 ? head(0, value) : head(1, -1 - value);
  if (Buffer.isBuffer(value)) return Buffer.concat([head(2, value.length), value]);
  if (typeof value === "string") return Buffer.concat([head(3, Buffer.byteLength(value)), Buffer.from(value)]);
  if (Array.isArray(value)) return Buffer.concat([head(4, value.length), ...value.map(cbor)]);
  if (value instanceof Map) return Buffer.concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
  throw new Error("cbor: unsupported");
}

const sha = (data: Buffer | string) => createHash("sha256").update(data).digest();
const b64 = (data: Buffer) => data.toString("base64url");

/**
 * A software passkey device, for the tests. `verified: false` acts like a device that didn't check the person,
 * `counting: false` like one that always says 0 (as iCloud Keychain does).
 */
export function authenticator({ alg = -7, counting = true }: { alg?: -7 | -257; counting?: boolean } = {}) {
  let privateKey: KeyObject;
  let cose: Map<number, any>;
  if (alg === -7) {
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    privateKey = pair.privateKey;
    const jwk = pair.publicKey.export({ format: "jwk" });
    cose = new Map<number, any>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(jwk.x!, "base64url")], [-3, Buffer.from(jwk.y!, "base64url")]]);
  } else {
    const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
    privateKey = pair.privateKey;
    const jwk = pair.publicKey.export({ format: "jwk" });
    cose = new Map<number, any>([[1, 3], [3, -257], [-1, Buffer.from(jwk.n!, "base64url")], [-2, Buffer.from(jwk.e!, "base64url")]]);
  }
  const id = randomBytes(32);
  let count = 0;
  const flags = (verified: boolean, attested = false) => (verified ? 0b101 : 0b001) | (attested ? 0x40 : 0);
  const counter = () => {
    const out = Buffer.alloc(4);
    if (counting) out.writeUInt32BE(++count);
    return out;
  };

  return {
    id: b64(id),
    /** What navigator.credentials.create gives the page, in the shape the page sends. */
    create(publicKey: any, { origin, verified = true, rpId = publicKey.rp.id, type = "webauthn.create" }: { origin: string; verified?: boolean; rpId?: string; type?: string }) {
      const clientDataJSON = Buffer.from(JSON.stringify({ type, challenge: publicKey.challenge, origin, crossOrigin: false }));
      const length = Buffer.alloc(2);
      length.writeUInt16BE(id.length);
      const authData = Buffer.concat([sha(rpId), Buffer.from([flags(verified, true)]), counter(), Buffer.alloc(16), length, id, cbor(cose)]);
      const attestationObject = cbor(new Map<string, any>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
      return { id: b64(id), rawId: b64(id), type: "public-key", response: { clientDataJSON: b64(clientDataJSON), attestationObject: b64(attestationObject), transports: ["internal"] } };
    },
    /** What navigator.credentials.get gives the page, as the proof the page sends. */
    get(challenge: { challengeId: string; publicKey: any }, { origin, verified = true, rpId = challenge.publicKey.rpId, type = "webauthn.get" }: { origin: string; verified?: boolean; rpId?: string; type?: string }) {
      const clientDataJSON = Buffer.from(JSON.stringify({ type, challenge: challenge.publicKey.challenge, origin, crossOrigin: false }));
      const authenticatorData = Buffer.concat([sha(rpId), Buffer.from([flags(verified)]), counter()]);
      const signature = sign("sha256", Buffer.concat([authenticatorData, sha(clientDataJSON)]), privateKey);
      return { type: "passkey", challengeId: challenge.challengeId, credentialId: b64(id), clientDataJSON: b64(clientDataJSON), authenticatorData: b64(authenticatorData), signature: b64(signature) };
    },
    /** Sets the count back, as a copied key would. */
    rewind() {
      count = 0;
    },
  };
}
