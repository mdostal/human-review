import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import { type Server, createConnection, createServer } from "node:net";
import { dirname } from "node:path";

/** The only method Human Review vouches for: one press on the page, in a browser signed in with the passkey. */
export const SIGNED_IN = "signed-in";
export const PAGE = "page";
export const PROOF_VERIFY = "human-review.proof-verify/1";
/** Votum asks while the press is still being answered, so a minute is plenty. */
const PRESS_LASTS = 60_000;
const MAX_PER_PERSON = 20;
const MAX_INPUT = 64 * 1024;

type Press = { payloadHash: string; person: string; madeAt: number; expiresAt: number };
export type VerifyAnswer = { verified: true; payloadHash: string; person: string; channel: string; method: string; factors: string[]; checkedBy: string; checkedAt: number; expiresAt: number }
  | { verified: false; reason: string };

const no = (reason: string): VerifyAnswer => ({ verified: false, reason });

/**
 * Presses that another program, such as Votum, may check once with `human-review verify --json`.
 * Each one is for one person and one payload hash, and a new press for the same ones replaces it: one check per challenge.
 */
export class SignedInPresses {
  #open = new Map<string, Press>();
  #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** The caller has checked the session, and that the press came from the page. */
  issue(payloadHash: string, person: string): { type: typeof SIGNED_IN; pressId: string } {
    const now = this.#now();
    for (const [id, press] of this.#open) {
      if (press.expiresAt < now || (press.payloadHash === payloadHash && press.person === person)) this.#open.delete(id);
    }
    // The oldest makes room, so nobody can fill the memory.
    const mine = [...this.#open].filter(([, press]) => press.person === person);
    if (mine.length >= MAX_PER_PERSON) this.#open.delete(mine[0][0]);
    const pressId = randomBytes(32).toString("hex");
    this.#open.set(pressId, { payloadHash, person, madeAt: now, expiresAt: now + PRESS_LASTS });
    return { type: SIGNED_IN, pressId };
  }

  /** Every press made so far is void, for example after a stop. */
  clear() {
    this.#open.clear();
  }

  /** A yes only for a press of this person, for exactly this payload hash, on the page, once. Everything else is a no. */
  check(input: unknown): VerifyAnswer {
    if (typeof input !== "object" || input === null || Array.isArray(input)) return no("bad-input");
    const { format, payloadHash, person, channel, proof } = input as Record<string, unknown>;
    // Taken out first, so a press can't be checked twice whatever the answer, also when the rest is wrong.
    const id = typeof proof === "object" && proof !== null && typeof (proof as { pressId?: unknown }).pressId === "string" ? (proof as { pressId: string }).pressId : undefined;
    const press = id === undefined ? undefined : this.#open.get(id);
    if (id !== undefined) this.#open.delete(id);
    if (format !== PROOF_VERIFY) return no("unknown-format");
    if (typeof payloadHash !== "string" || !/^[0-9a-f]{64}$/.test(payloadHash) || typeof person !== "string" || !person) return no("bad-input");
    if (channel !== PAGE) return no("channel-not-page");
    if (typeof proof !== "object" || proof === null || Array.isArray(proof)) return no("bad-proof");
    const { type, pressId, ...rest } = proof as Record<string, unknown>;
    // Human Review knows its sign-ins, and nothing else. A passkey, a code or anything new is never its to vouch for.
    if (type !== SIGNED_IN || Object.keys(rest).length) return no("not-signed-in");
    if (typeof pressId !== "string" || !/^[0-9a-f]{64}$/.test(pressId)) return no("bad-proof");
    const now = this.#now();
    if (!press || press.expiresAt < now) return no("unknown-or-used");
    if (press.person !== person || press.payloadHash !== payloadHash) return no("does-not-match");
    return { verified: true, payloadHash, person, channel: PAGE, method: SIGNED_IN, factors: [SIGNED_IN], checkedBy: "human-review", checkedAt: now, expiresAt: press.expiresAt };
  }
}

/** Only a program of this same user can be listening, or start to, in a folder of this user that nobody else may enter. */
const isPrivate = (folder: string) => {
  try {
    const found = lstatSync(folder);
    return found.isDirectory() && found.uid === process.getuid!() && (found.mode & 0o077) === 0;
  } catch {
    return false;
  }
};
const isOwnSocket = (path: string) => {
  try {
    const found = lstatSync(path);
    return isPrivate(dirname(path)) && found.isSocket() && found.uid === process.getuid!();
  } catch {
    return false;
  }
};

/** Where `human-review verify` asks the running service. Only the user who runs it can reach the socket. */
export function serveChecks(presses: SignedInPresses, path: string): Promise<Server> {
  if (!isPrivate(dirname(path))) return Promise.reject(new Error(`${dirname(path)} must belong to you alone (chmod 700) before Votum can check presses there.`));
  try {
    if (lstatSync(path).isSocket()) unlinkSync(path);
  } catch {}
  const server = createServer((socket) => {
    let text = "";
    let answered = false;
    socket.setEncoding("utf8").setTimeout(5000, () => socket.destroy());
    socket.on("data", (chunk) => {
      // One question per connection: what comes after it is ignored.
      if (answered) return;
      text += chunk;
      if (text.length > MAX_INPUT) return socket.destroy();
      const end = text.indexOf("\n");
      if (end < 0) return;
      answered = true;
      let answer: VerifyAnswer;
      try {
        answer = presses.check(JSON.parse(text.slice(0, end)));
      } catch {
        answer = no("bad-input");
      }
      socket.end(`${JSON.stringify(answer)}\n`);
    });
    socket.on("error", () => {});
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject).listen(path, () => {
      chmodSync(path, 0o600);
      resolve(server);
    });
  });
}

/**
 * What `human-review verify --json` prints. It never looks at the proof itself: without the running service it says
 * `unavailable`, which the caller knows doesn't count as a try.
 */
export function askService(input: string, path: string, timeout = 8000): Promise<VerifyAnswer> {
  // Someone else's socket could say anything. The proof wasn't looked at, so it is unavailable, not a no.
  if (!isOwnSocket(path)) return Promise.resolve(no("unavailable"));
  return new Promise((resolve) => {
    let text = "";
    let sent = false;
    const socket = createConnection(path);
    const done = (answer: VerifyAnswer) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setEncoding("utf8").setTimeout(timeout, () => done(sent ? no("no-answer") : no("unavailable")));
    socket.on("connect", () => {
      sent = true;
      socket.write(`${input.replace(/\n/g, " ")}\n`);
    });
    socket.on("data", (chunk) => {
      text += chunk;
      if (text.length > MAX_INPUT) done(no("no-answer"));
    });
    socket.on("end", () => {
      try {
        const answer = JSON.parse(text);
        done(answer?.verified === true || answer?.verified === false ? answer : no("no-answer"));
      } catch {
        done(no("no-answer"));
      }
    });
    socket.on("error", () => done(sent ? no("no-answer") : no("unavailable")));
  });
}
