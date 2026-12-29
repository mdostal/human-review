import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

/**
 * A made-up proof check for channels, as `proofs.module`. It shows what a verifier has to do (see guide/channels.md).
 * DON'T use it for real approvals: each person has one fixed code, it forgets everything on restart, and nobody audited it.
 *
 * The channel passes the person's code and the challenge's payload hash to `issue`, and gets a proof back. The proof
 * holds no code, only a signed statement: this person, this payload hash, until then.
 */
export function create({ codes, lastsSeconds = 120, secret = randomBytes(32) }: { codes: Record<string, string>; lastsSeconds?: number; secret?: Buffer }) {
  const used = new Set<string>();
  const tries = new Map<string, number>();
  const sign = (id: string, payloadHash: string, person: string, until: number) =>
    createHmac("sha256", secret).update(JSON.stringify([id, payloadHash, person, until])).digest("base64url");
  const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

  return {
    /** For the channel. Rejects without saying why, so that the error can't carry the code. */
    async issue({ payloadHash, person, code }: { payloadHash: string; person: string; code: string }) {
      // Its own limit, besides the one in Human Review.
      if ((tries.get(person) ?? 0) >= 10) throw new Error("no");
      const expected = Object.hasOwn(codes, person) ? codes[person] : undefined;
      if (expected === undefined || !same(String(code), expected)) {
        tries.set(person, (tries.get(person) ?? 0) + 1);
        throw new Error("no");
      }
      tries.delete(person);
      const id = randomUUID();
      const until = Date.now() + lastsSeconds * 1000;
      return { id, until, signature: sign(id, payloadHash, person, until) };
    },

    /** For Human Review. Each proof counts once, only before it runs out and only for what it was given for. */
    async verify({ payloadHash, person, proof }: { payloadHash: string; person: string; channel: string; proof: Record<string, unknown> }) {
      const { id, until, signature } = proof;
      if (typeof id !== "string" || typeof until !== "number" || typeof signature !== "string") throw new Error("not a proof");
      if (!same(signature, sign(id, payloadHash, person, until))) throw new Error("for something else");
      if (until < Date.now()) throw new Error("too late");
      if (used.has(id)) throw new Error("used");
      used.add(id);
      return { method: "code", checkedBy: "code-verifier" };
    },
  };
}
