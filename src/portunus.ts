import { isAbsolute } from "node:path";
import { hashOf } from "./canonical.ts";
import { Refusal, invalid } from "./errors.ts";
import { boolean, integer, line, list, object, oneOf, sha256Hex, webLink } from "./validate.ts";
import { runJson } from "./verifier.ts";
import { watchList } from "./watch.ts";

/** `problem` says why this one can't be answered here. It is still shown, so that nobody waits for it in vain. */
export type PortunusRequest = { requestHash: string; request: Record<string, any>; problem?: string };

export type PortunusConfig = {
  /** Starts with an absolute path to the same `portunus` that holds the secrets. */
  command: string[];
  /** Must hold PORTUNUS_HOME, the same home as that Portunus. Nothing else of the service's environment is passed on. */
  env: Record<string, string>;
  timeoutSeconds?: number;
  /** The `type` the page puts in each proof. */
  proofType?: string;
};

const FORMAT = "portunus.human-request/1";
const DECISION = "portunus.human-decision/1";
const MAX_OUTPUT = 1024 * 1024;

/** Portunus cleans each of these to one line already. Empty means it doesn't know. */
const words = line(4000, 0);
const notVerified = (value: unknown, name: string) => {
  if (value !== false) throw invalid(`${name} must be false: Portunus can't verify who asks.`);
  return false;
};
const seconds = integer(0, Number.MAX_SAFE_INTEGER);
/** Strict, because the person signs all of it: a field that the page doesn't know would be signed unseen. */
const parseRequest = object({
  format: oneOf(FORMAT), requestId: line(200), kind: oneOf("approval", "access"), question: line(4000),
  item: object({
    reference: line(200), kind: words, service: words, account: words, org: words, project: words, environment: words,
    description: words, used_for: words, is_card: boolean, brand: words, last4: words,
  }),
  itemHash: sha256Hex, reason: words, ifRefused: words,
  requester: object({ name: line(200), verified: notVerified, note: words, program: words, agent: words }),
  amount: words, merchant: words,
  scope: object({ action: line(60), once: boolean, access: words, seconds, startsWhen: oneOf("approved"), command: words }),
  links: list(object({ label: words, url: webLink }), 100), approvers: list(line(320), 100, 1),
  vault: words, createdAt: seconds, expiresAt: seconds, terminal: words,
});

function problemOf(requestHash: string, request: any): string | undefined {
  if (request?.format !== FORMAT) return `Portunus sent a request in a format that this version doesn't know (${String(request?.format).slice(0, 60)}). Update Human Review to answer it.`;
  if (hashOf(request) !== requestHash) return "Portunus sent a request that doesn't fit its hash.";
  try {
    parseRequest(request, "request");
  } catch (error: any) {
    return `Portunus sent a request that can't be shown in full. ${error.message}`;
  }
}

/** Portunus's own reasons for a no, in words. Anything else is shown as Portunus says it. */
const REFUSED: Record<string, string> = {
  late: "The time to answer is up.",
  not_waiting: "Portunus no longer waits for this answer.",
  unknown_request: "Portunus no longer waits for this answer.",
  terminal_only: "Portunus lets this be answered only at its terminal.",
  request_changed: "The request changed after it was asked. It can only be answered at the terminal.",
  unknown_approver: "Portunus doesn't count you among the people who answer this.",
  off: "Human Review approvals are off in Portunus.",
  busy: "Portunus was busy with another step. Try again.",
};

/**
 * Carries Portunus's requests to the page and the signed answers back, through its command line: Portunus listens on no
 * port and holds no token of Human Review. Portunus checks the passkey itself. Some of its requests never come here:
 * rotations and the most powerful items stay at its terminal.
 */
export class Portunus {
  #command: string[];
  #env: Record<string, string>;
  #timeoutSeconds: number;
  readonly proofType: string;
  #seen = new Map<string, PortunusRequest>();
  /** What couldn't be fetched just now, so it is asked for again. */
  #retry = new WeakSet<PortunusRequest>();

  constructor({ command, env, timeoutSeconds = 15, proofType = "portunus-passkey" }: PortunusConfig) {
    if (!command?.length || !isAbsolute(command[0])) throw new Error("portunus.command must start with an absolute path, such as /home/you/.local/bin/portunus.");
    if (!env?.PORTUNUS_HOME || !isAbsolute(env.PORTUNUS_HOME)) {
      throw new Error("portunus.env.PORTUNUS_HOME must be the absolute path of the home of the Portunus that holds the secrets.");
    }
    this.#command = command;
    this.#env = env;
    this.#timeoutSeconds = timeoutSeconds;
    this.proofType = proofType;
  }

  /** What Portunus waits for now. What it no longer lists is dropped. */
  async list(): Promise<PortunusRequest[]> {
    const listing = await this.#ask(["review", "list", "--json"]);
    if (listing.enabled === false) {
      this.#seen = new Map();
      return [];
    }
    if (listing.enabled !== true || !Array.isArray(listing.requests)) throw unavailable("gave an unexpected answer");
    const seen = new Map<string, PortunusRequest>();
    for (const listed of listing.requests) {
      if (!/^[0-9a-f]{64}$/.test(listed?.requestHash)) throw unavailable("gave an unexpected answer");
      const item = this.#seen.get(listed.requestHash) ?? await this.#fetch(listed);
      if (item) seen.set(listed.requestHash, item);
    }
    // A request never changes, so each one is fetched once.
    this.#seen = new Map([...seen].filter(([, item]) => !this.#retry.has(item)));
    return [...seen.values()];
  }

  async #fetch({ requestHash, requestId, kind, title, approvers, createdAt, expiresAt }: any): Promise<PortunusRequest | undefined> {
    const listed = { requestId: String(requestId ?? "").slice(0, 200), kind: String(kind ?? "").slice(0, 60), title: String(title ?? "").slice(0, 300),
      approvers: Array.isArray(approvers) ? approvers.filter((person) => typeof person === "string") : [], createdAt: Number(createdAt) || 0, expiresAt: Number(expiresAt) || 0 };
    let got: any;
    try {
      got = await this.#ask(["review", "get", requestHash, "--json"]);
    } catch (error: any) {
      // Answered or ended in the meantime.
      if (error.extra?.reason === "not_waiting" || error.extra?.reason === "off") return;
      if (error.extra?.reason === "request_changed") return { requestHash, request: listed, problem: REFUSED.request_changed };
      const item = { requestHash, request: listed, problem: `${error.message} It can't be answered here now.` };
      this.#retry.add(item);
      return item;
    }
    if (got?.requestHash !== requestHash) return { requestHash, request: listed, problem: "Portunus sent a request that doesn't fit its hash." };
    const problem = problemOf(requestHash, got.request);
    return problem ? { requestHash, request: listed, problem } : { requestHash, request: got.request };
  }

  async find(requestHash: string): Promise<PortunusRequest> {
    const found = (await this.list()).find((item) => item.requestHash === requestHash);
    if (!found) throw new Refusal("not-found", "Portunus no longer waits for this answer.", 404);
    return found;
  }

  /** Calls `found` once for each request, so that the people who answer it get a push. See watchList. */
  watch(file: string, found: (request: PortunusRequest) => void, seconds = 15): () => void {
    return watchList("portunus", () => this.list(), file, found, seconds);
  }

  /** Portunus's own challenge for this payload hash, because Portunus checks the passkey. */
  async challenge(payloadHash: string, person: string): Promise<{ challengeId: string; publicKey: object; proofType: string }> {
    const answer = await this.#ask(["passkey", "challenge", "--payload-hash", payloadHash, `--person=${person}`], true);
    if (typeof answer.challengeId !== "string" || typeof answer.publicKey !== "object" || answer.publicKey === null) throw unavailable("gave an unexpected answer");
    return { challengeId: answer.challengeId, publicKey: answer.publicKey, proofType: this.proofType };
  }

  /** Passes the signed answer on. A no from Portunus is shown, never tried again. */
  async decide({ requestHash, choice, person, reason, proof }: { requestHash: string; choice: string; person: string; reason?: string; proof: unknown }) {
    const decision = { format: DECISION, requestHash, choice, person, ...(reason !== undefined && { reason }), proof };
    const { code, answer } = await runJson([...this.#command, "review", "decide", "--json"], this.#env, this.#timeoutSeconds, decision, MAX_OUTPUT).catch((error) => {
      if (error.extra?.checked === false) throw unavailable("can't be reached");
      throw outcomeUnknown();
    });
    if (answer?.accepted === false && typeof answer.reason === "string") throw refused(answer);
    // Portunus had the answer in its hands, so it may count.
    if (code !== 0 || answer?.accepted !== true || answer.choice !== choice || answer.person !== person) throw outcomeUnknown();
    return answer;
  }

  /** Runs one command that answers JSON, and turns its error into a refusal. `answering` when a person is answering. */
  async #ask(args: string[], answering = false): Promise<any> {
    const { code, answer } = await runJson([...this.#command, ...args], this.#env, this.#timeoutSeconds, undefined, MAX_OUTPUT).catch(() => {
      throw unavailable("can't be reached");
    });
    if (typeof answer?.error === "string") throw refused({ reason: answer.error, message: answer.message }, answering);
    if (code !== 0 || typeof answer !== "object" || answer === null) throw unavailable("gave an unexpected answer");
    return answer;
  }
}

const unavailable = (what: string) => new Refusal("portunus-unavailable", `Portunus ${what}. Nothing was approved.`, 502);
const outcomeUnknown = () => new Refusal("outcome-unknown",
  "Portunus didn't confirm your answer, so it isn't known whether it counts. Look at the terminal (portunus requests show) before you answer again.", 502);
const refused = ({ reason, message }: { reason: string; message?: unknown }, answering = true) => {
  const word = reason.replace(/[^\w-]/g, "").slice(0, 40) || "no";
  const said = REFUSED[word] ?? `Portunus said no${typeof message === "string" && message ? `: ${message.slice(0, 300)}` : ""}.`;
  return new Refusal("portunus-refused", `${said}${answering ? " Your answer was not recorded." : ""} (${word})`, 409, { reason: word });
};
