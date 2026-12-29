import { createHash, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify as checkSignature, type KeyObject } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Refusal } from "./errors.ts";
import type { Verifier } from "./verifier.ts";

/**
 * Human Review's own passkey check, the default. It needs no other program. Each passkey belongs to one address (origin)
 * and one person. The first passkey needs the setup code; every later one needs a code that a person made with an
 * approval by a passkey that exists already (`invite`). So a program that can only reach the files of the service can't
 * enrol a passkey after setup, and nothing here can approve without the device checking the person (user verification).
 */
export type PasskeysOptions = {
  /** The service's home: passkeys.json and enrol-codes.json live there. */
  home: string;
  /** The addresses the page is opened at. A passkey made at one counts only there. */
  origins: string[];
  now?: () => number;
};

/** A stored passkey. The public key is a JWK, so that the file can be read by a person. */
export type StoredPasskey = {
  id: string; person: string; origin: string; alg: number; publicKey: JsonWebKey; signCount: number; label: string; createdAt: number;
};
/** Only the hash of a code is stored. `person` null is the setup code: whoever finishes setup with it becomes the owner. */
type StoredCode = { hash: string; person: string | null; origin: string; until: number; purpose: "setup" | "invite" };

const FORMAT = "human-review.passkeys/1";
const ES256 = -7;
const RS256 = -257;
const CHALLENGE_LASTS = 5 * 60_000;
const MAX_OPEN = 500;
export const SETUP_CODE_LASTS = 10 * 60_000;
export const INVITE_LASTS = 10 * 60_000;

const no = (why: string): never => { throw new Refusal("proof-refused", `The passkey check said no: ${why}.`, 422); };
const badCode = (): never => { throw new Refusal("proof-refused", "This code is wrong, used or too old. Get a new one.", 422); };
const sha = (...parts: Uint8Array[]) => createHash("sha256").update(Buffer.concat(parts)).digest();
const hashOfCode = (code: string) => sha(Buffer.from(code)).toString("hex");
const bytes = (value: unknown) => {
  if (typeof value !== "string" || !/^[\w-]*$/.test(value)) no("not_base64url");
  return Buffer.from(value as string, "base64url");
};

/** Writes the whole file and then renames it, so that a crash never leaves half a file. */
function writeJson(path: string, value: unknown) {
  const temporary = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}
function readJson<T>(path: string, empty: T): T {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error: any) {
    if (error.code === "ENOENT") return empty;
    throw new Error(`${path} can't be read: ${error.message}`);
  }
}

export const passkeysFile = (home: string) => join(home, "passkeys.json");
const codesFile = (home: string) => join(home, "enrol-codes.json");

export function readPasskeys(home: string): StoredPasskey[] {
  const file = readJson<{ format?: string; keys?: StoredPasskey[] }>(passkeysFile(home), { format: FORMAT, keys: [] });
  if (file.format !== FORMAT || !Array.isArray(file.keys)) throw new Error(`${passkeysFile(home)} is not a passkey file of this version.`);
  return file.keys;
}
const writePasskeys = (home: string, keys: StoredPasskey[]) => writeJson(passkeysFile(home), { format: FORMAT, keys });

/**
 * A setup code works while nobody has a passkey. After a move to another address, it works there once more, for a person
 * who has a passkey at the old one, until somebody has one at the new address.
 */
function setUpAlready(home: string, origin: string, person: string | null) {
  const keys = readPasskeys(home);
  if (!keys.length) return;
  if (person && keys.some((key) => key.person === person) && !keys.some((key) => key.origin === origin)) return;
  throw new Refusal("set-up-already", "Human Review is set up. Sign in with your passkey.", 409);
}

/**
 * Makes a one-time code for a passkey and stores only its hash. The setup code works only while there is no passkey (or, after a
 * move, none at the new address), and a new one replaces the old. The caller decides who may make an invitation; the HTTP
 * service asks for an approval with a passkey first.
 */
export function makeCode(home: string, input: { purpose: "setup" | "invite"; person: string | null; origin: string; lasts?: number; now?: number }): string {
  const now = input.now ?? Date.now();
  if (input.purpose === "setup") setUpAlready(home, input.origin, input.person);
  if (input.purpose === "invite" && !input.person) throw new Error("An invitation is for one person.");
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const code = randomBytes(16).toString("base64url");
  const kept = readCodes(home, now).filter((made) => !(input.purpose === "setup" ? made.purpose === "setup" : made.person === input.person && made.origin === input.origin));
  const lasts = input.lasts ?? (input.purpose === "setup" ? SETUP_CODE_LASTS : INVITE_LASTS);
  writeJson(codesFile(home), [...kept, { hash: hashOfCode(code), person: input.person, origin: input.origin, until: now + lasts, purpose: input.purpose }]);
  return code;
}
const readCodes = (home: string, now: number) => readJson<StoredCode[]>(codesFile(home), []).filter((made) => made.until > now);

/** The code's record if it is good for this person at this address, without using it up. */
function findCode(home: string, code: string, person: string, origin: string, now: number): StoredCode {
  if (typeof code !== "string" || code.length < 16) badCode();
  const hash = Buffer.from(hashOfCode(code), "hex");
  const made = readCodes(home, now).find((each) => each.hash.length === 64 && timingSafeEqual(Buffer.from(each.hash, "hex"), hash)) ?? badCode();
  if (made.origin !== origin || (made.person !== null && made.person !== person)) badCode();
  if (made.purpose === "setup") setUpAlready(home, made.origin, made.person);
  return made;
}

type Open = { person: string; origin: string; challenge: string; until: number; payloadHash?: string; codeHash?: string };

export class Passkeys implements Verifier {
  readonly proofType = "passkey";
  #home: string;
  #origins: string[];
  #now: () => number;
  #open = new Map<string, Open>();

  constructor({ home, origins, now = Date.now }: PasskeysOptions) {
    if (!origins.length) throw new Error("The passkey check needs at least one address.");
    this.#home = home;
    this.#origins = origins;
    this.#now = now;
    readPasskeys(home);
  }

  /** The first address is the default. Any other must be one of the configured ones. */
  #originOf(origin?: string) {
    const chosen = origin ?? this.#origins[0];
    if (!this.#origins.includes(chosen)) no("unknown_address");
    return chosen;
  }

  #issue(made: Omit<Open, "challenge" | "until">) {
    const now = this.#now();
    for (const [id, { until }] of this.#open) if (until < now) this.#open.delete(id);
    // The oldest makes room, so that nobody can fill the memory by asking often.
    if (this.#open.size >= MAX_OPEN) this.#open.delete(this.#open.keys().next().value!);
    const id = randomUUID();
    const challenge = randomBytes(32).toString("base64url");
    this.#open.set(id, { ...made, challenge, until: now + CHALLENGE_LASTS });
    return { id, challenge };
  }

  /** Each challenge works once, also when the answer to it fails. */
  #take(id: unknown, person: string, type: string, clientData: Buffer): Open {
    const made = this.#open.get(String(id)) ?? no("unknown_challenge");
    this.#open.delete(String(id));
    if (made.until < this.#now()) no("too_late");
    let client: any;
    try {
      client = JSON.parse(clientData.toString("utf8"));
    } catch {
      no("bad_client_data");
    }
    if (made.person !== person || client.type !== type || client.challenge !== made.challenge) no("wrong_challenge");
    if (client.origin !== made.origin || client.crossOrigin === true) no("wrong_address");
    return made;
  }

  async registerBegin({ person, code, origin }: { person: string; code: string; origin?: string }) {
    const at = this.#originOf(origin);
    const made = findCode(this.#home, code, person, at, this.#now());
    const { id, challenge } = this.#issue({ person, origin: at, codeHash: made.hash });
    const mine = readPasskeys(this.#home).filter((key) => key.person === person && key.origin === at);
    return { registrationId: id, publicKey: {
      challenge, rp: { id: new URL(at).hostname, name: "Human Review" },
      user: { id: sha(Buffer.from(person)).toString("base64url"), name: person, displayName: person },
      pubKeyCredParams: [{ type: "public-key", alg: ES256 }, { type: "public-key", alg: RS256 }],
      excludeCredentials: mine.map(({ id }) => ({ type: "public-key", id })),
      authenticatorSelection: { userVerification: "required", residentKey: "preferred" }, attestation: "none", timeout: CHALLENGE_LASTS,
    } };
  }

  async registerFinish({ person, code, registrationId, label, credential }: { person: string; code: string; registrationId: string; label?: string; credential: any }) {
    const response = credential?.response ?? no("no_credential");
    const made = this.#take(registrationId, person, "webauthn.create", bytes(response.clientDataJSON));
    // The code is checked again: it may have been used or replaced meanwhile.
    if (findCode(this.#home, code, person, made.origin, this.#now()).hash !== made.codeHash) badCode();
    let attestation: Map<any, any>;
    try {
      attestation = readCbor(bytes(response.attestationObject));
    } catch {
      no("bad_attestation");
    }
    const data = attestation!.get?.("authData");
    if (!Buffer.isBuffer(data) || data.length < 55) no("bad_attestation");
    checkDevice(data, made.origin);
    if (!(data[32] & 0x40)) no("no_key");
    const idLength = data.readUInt16BE(53);
    if (idLength < 16 || idLength > 1023 || data.length < 55 + idLength) no("bad_credential_id");
    const id = data.subarray(55, 55 + idLength).toString("base64url");
    let key: { alg: number; publicKey: JsonWebKey };
    try {
      key = keyOf(readCbor(data.subarray(55 + idLength), true));
    } catch (error) {
      if (error instanceof Refusal) throw error;
      no("bad_key");
    }
    const keys = readPasskeys(this.#home);
    if (keys.some((each) => each.id === id)) no("known_credential");
    const stored: StoredPasskey = {
      id, person, origin: made.origin, ...key!, signCount: data.readUInt32BE(33), label: (label ?? "").slice(0, 100) || "Passkey", createdAt: this.#now(),
    };
    // The code is used up before the key is stored, so that it can't count twice.
    writeJson(codesFile(this.#home), readCodes(this.#home, this.#now()).filter((each) => each.hash !== made.codeHash));
    writePasskeys(this.#home, [...readPasskeys(this.#home), stored]);
    return { registered: true as const };
  }

  async challenge({ payloadHash, person, origin }: { payloadHash: string; person: string; origin?: string }) {
    const at = this.#originOf(origin);
    const mine = readPasskeys(this.#home).filter((key) => key.person === person && key.origin === at);
    if (!mine.length) no("no_passkey");
    const { id, challenge } = this.#issue({ person, origin: at, payloadHash });
    return { challengeId: id, publicKey: {
      challenge, rpId: new URL(at).hostname, allowCredentials: mine.map(({ id }) => ({ type: "public-key", id })), userVerification: "required", timeout: CHALLENGE_LASTS,
    } };
  }

  async verify({ payloadHash, person, proof }: { payloadHash: string; person: string; proof: Record<string, unknown> }) {
    const clientData = bytes(proof.clientDataJSON);
    const data = bytes(proof.authenticatorData);
    const made = this.#take(proof.challengeId, person, "webauthn.get", clientData);
    if (made.payloadHash !== payloadHash) no("payload_mismatch");
    const keys = readPasskeys(this.#home);
    const known = keys.find((key) => key.id === proof.credentialId);
    if (!known || known.person !== person || known.origin !== made.origin) no("unknown_credential");
    if (data.length < 37) no("bad_authenticator_data");
    checkDevice(data, made.origin);
    const signed = Buffer.concat([data, sha(clientData)]);
    if (!checkSignature("sha256", signed, publicKeyOf(known!), bytes(proof.signature))) no("bad_signature");
    // A device that counts must count up. A count that doesn't may mean a copied key.
    const count = data.readUInt32BE(33);
    if ((count || known!.signCount) && count <= known!.signCount) no("sign_count");
    if (count) writePasskeys(this.#home, keys.map((key) => key.id === known!.id ? { ...key, signCount: count } : key));
  }

  /** Whether anybody has a passkey yet. Setup is open only while nobody has. */
  hasAny() {
    return readPasskeys(this.#home).length > 0;
  }
  /** The passkeys of a person, without their keys, for Settings. */
  list(person?: string) {
    return readPasskeys(this.#home).filter((key) => !person || key.person === person).map(({ id, person, origin, label, createdAt }) => ({ id, person, origin, label, createdAt }));
  }
  /** An invitation code for one person at one address. Only after an approval with an existing passkey: see the service. */
  invite(person: string, origin?: string) {
    return makeCode(this.#home, { purpose: "invite", person, origin: this.#originOf(origin), now: this.#now() });
  }
}

/** The person was there (UP) and the device checked who it is (UV), for this address. */
function checkDevice(data: Buffer, origin: string) {
  if (!data.subarray(0, 32).equals(sha(Buffer.from(new URL(origin).hostname)))) no("wrong_relying_party");
  if ((data[32] & 0b101) !== 0b101) no("user_not_verified");
}

function keyOf(cose: Map<any, any>): { alg: number; publicKey: JsonWebKey } {
  const alg = cose.get(3);
  if (cose.get(1) === 2 && alg === ES256 && cose.get(-1) === 1) {
    const [x, y] = [cose.get(-2), cose.get(-3)];
    if (!Buffer.isBuffer(x) || !Buffer.isBuffer(y) || x.length !== 32 || y.length !== 32) no("bad_key");
    const publicKey = { kty: "EC", crv: "P-256", x: x.toString("base64url"), y: y.toString("base64url") };
    createPublicKey({ format: "jwk", key: publicKey });
    return { alg, publicKey };
  }
  if (cose.get(1) === 3 && alg === RS256) {
    const [n, e] = [cose.get(-1), cose.get(-2)];
    if (!Buffer.isBuffer(n) || !Buffer.isBuffer(e) || n.length < 256) no("bad_key");
    const publicKey = { kty: "RSA", n: n.toString("base64url"), e: e.toString("base64url") };
    createPublicKey({ format: "jwk", key: publicKey });
    return { alg, publicKey };
  }
  return no("unsupported_algorithm");
}
const publicKeyOf = (key: StoredPasskey): KeyObject => createPublicKey({ format: "jwk", key: key.publicKey as any });

/**
 * Just enough CBOR for a passkey's public data: definite lengths only, nothing nested deeper than four. With `first`,
 * the bytes after the first item are allowed: in the device data, extensions may follow the key.
 */
export function readCbor(data: Buffer, first = false): any {
  let at = 0;
  const need = (count: number) => { if (at + count > data.length) throw new Error("CBOR ends too early"); };
  const read = (depth: number): any => {
    if (depth > 4) throw new Error("CBOR nested too deep");
    need(1);
    const head = data[at++];
    const type = head >> 5;
    const short = head & 31;
    if (short > 27) throw new Error("CBOR length not supported");
    const size = short < 24 ? 0 : 2 ** (short - 24);
    need(size);
    const value = size === 8 ? Number(data.readBigUInt64BE(at)) : size ? data.readUIntBE(at, size) : short;
    at += size;
    if (type === 0) return value;
    if (type === 1) return -1 - value;
    if (type === 2 || type === 3) {
      need(value);
      const part = data.subarray(at, at += value);
      return type === 2 ? Buffer.from(part) : part.toString("utf8");
    }
    if (value > 1000) throw new Error("CBOR too long");
    if (type === 4) return Array.from({ length: value }, () => read(depth + 1));
    if (type === 5) {
      const map = new Map();
      for (let index = 0; index < value; index += 1) {
        const key = read(depth + 1);
        if (map.has(key)) throw new Error("CBOR key twice");
        map.set(key, read(depth + 1));
      }
      return map;
    }
    throw new Error("CBOR type not supported");
  };
  const value = read(0);
  if (!first && at !== data.length) throw new Error("CBOR has extra bytes");
  return value;
}
