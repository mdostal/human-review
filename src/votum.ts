import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { dirname } from "node:path";
import { hashOf } from "./canonical.ts";
import { HIDDEN } from "./content.ts";
import { Refusal, invalid } from "./errors.ts";
import { boolean, integer, line, list, object, oneOf, optional, sha256Hex, text, webLink } from "./validate.ts";

/** `problem` says why this one can't be answered here. It is still shown, so that nobody waits for it in vain. */
export type VotumRequest = { requestHash: string; request: Record<string, any>; problem?: string };

/** One request and what became of it. Times are in milliseconds, as in Human Review's own requests. */
export type VotumPast = VotumRequest & {
  state: string;
  decision?: { choice: string; person: string; at: number; reason?: string; acknowledged?: string[] };
  usedAt?: number;
  result?: { outcome: string; note?: string; reference?: string; at: number };
  refusedUses: { code: string; at: number }[];
};

const MESSAGE = "votum.human-request/2";
const COMMENT = "votum.human-request/3";
const FORMATS = ["votum.human-request/1", MESSAGE, COMMENT];
const HISTORY_PAGE = 50;
const WEEK = 7 * 24 * 60 * 60 * 1000;

/** Strict, because the person signs all of it: a field that the page doesn't know would be signed unseen. */
const parseMessage = object({
  channel: line(60), account: line(200), to: list(line(320), 50, 1), cc: optional(list(line(320), 50)), subject: optional(line(500)), body: text(20_000),
  attachments: optional(list(object({ name: line(255), sha256: sha256Hex, size: integer(0, 2 ** 40) }), 20)),
});
const parseThread = object({
  id: line(500), state: line(200), unanswered: boolean,
  messages: list(object({ from: line(320), at: line(40), text: text(40_000), mine: boolean }), 1000),
});
/** Where it can't be written out: who sends it, and where the comment goes. */
const unhidden = (check: (value: unknown, name: string) => string) => (value: unknown, name: string) => {
  const result = check(value, name);
  if (HIDDEN.test(result)) throw invalid(`${name} has a hidden character.`);
  return result;
};
const postAddress = (value: unknown, name: string) => {
  const result = unhidden(line(2000))(value, name);
  if (!/^https?:\/\//.test(result)) throw invalid(`${name} must start with https:// or http://.`);
  return result;
};
const postState = (value: unknown, name: string) => {
  const result = line(200)(value, name);
  if (result === "none") throw invalid(`${name} can't be none.`);
  return result;
};
/** A public comment, under someone's post. It has no recipient. */
const parseComment = object({
  channel: unhidden(line(60)), account: unhidden(line(200)), body: text(20_000),
  post: object({ url: postAddress, author: line(320), text: text(40_000), state: postState }),
});
/** A comment has no conversation, so nobody can be waiting for an answer to it. */
const commentWarnings = (value: unknown, name: string) => {
  const result = list(line(60), 20)(value, name);
  if (result.includes("unanswered")) throw invalid(`${name} can't hold unanswered: a comment has no conversation.`);
  return result;
};
const words = text(Infinity, 0);
const number = integer(0, Number.MAX_SAFE_INTEGER);
const orNull = (value: unknown, name: string) => value === null ? null : words(value, name);
/** Older requests have no why, what, askedBy and links. */
const FIELDS = {
  format: words, requestId: words, asks: oneOf("vote", "overrule"), ballotId: words, seat: orNull, person: words,
  subject: object({ action: words, id: words, revision: words, title: optional(words), attributes: optional((value) => value) }), subjectHash: sha256Hex, contentHash: sha256Hex,
  title: words, why: optional(words), what: optional(words), ifRefused: optional(words), askedBy: optional(object({ name: words, verified: boolean })),
  links: optional(list(object({ label: words, url: webLink }), 100)), body: words,
  findings: list(object({ seat: words, voter: words, title: words, score: number, detail: optional(words), location: optional(words) }), Infinity),
  rules: object({ policy: object({ id: words, version: number, hash: sha256Hex }), mode: oneOf("live", "shadow"), round: number, deadlineAt: optional(orNull) }), createdAt: words, expiresAt: words,
};
const parseFirst = object(FIELDS);
const parseSecond = object({
  ...FIELDS, message: parseMessage, thread: optional(parseThread), newConversation: optional(boolean), contactType: optional(words), warnings: list(line(60), 20),
});
/** Only what a comment has: a message's fields would be signed unseen, and could make it look private. */
const parseThird = object({ ...FIELDS, comment: parseComment, warnings: commentWarnings });
const PUBLISH = "comment.publish";

/** The warnings a person has to accept before they can approve, as for Human Review's own messages. */
export const votumMustAccept = (request: Record<string, any>): string[] =>
  (request.warnings ?? []).filter((warning: string) => warning !== "offer" && warning !== "hidden-characters");

function problemOf(requestHash: string, request: any): string | undefined {
  if (!FORMATS.includes(request?.format)) return `Votum sent a request in a format that this version doesn't know (${String(request?.format).slice(0, 60)}). Update Human Review to answer it.`;
  if (hashOf(request) !== requestHash) return "Votum sent a request that doesn't fit its hash.";
  try {
    // A comment comes only in its own format, so that it is never shown as a private message.
    if ((request.format === COMMENT) !== (request.subject?.action === PUBLISH)) throw invalid(`Only ${COMMENT} can publish a comment, and it can do nothing else.`);
    if (request.format === COMMENT) parseThird(request, "request");
    else if (request.format !== MESSAGE) parseFirst(request, "request");
    else if (!parseSecond(request, "request").thread === !request.newConversation) throw invalid("The request doesn't say whether there is a conversation.");
  } catch (error: any) {
    return `Votum sent a request that can't be shown in full. ${error.message}`;
  }
}

/** Carries Votum's requests to the page and the signed answers back. Votum checks the proof itself. */
export class Votum {
  #socket: string;
  #tokenFile: string;
  #seen = new Map<string, VotumRequest>();

  constructor({ socket, tokenFile }: { socket: string; tokenFile: string }) {
    this.#socket = socket;
    this.#tokenFile = tokenFile;
  }

  async list(): Promise<VotumRequest[]> {
    const { requests } = await this.#call("GET", "/v1/human-requests");
    if (!Array.isArray(requests)) throw unavailable("gave an unexpected answer");
    const seen = new Map<string, VotumRequest>();
    for (const listed of requests) seen.set(listed.requestHash, this.#seen.get(listed.requestHash) ?? await this.#fetch(listed));
    // A request never changes, so each one is fetched once.
    this.#seen = seen;
    return [...seen.values()];
  }

  async #fetch({ requestHash, person, title, createdAt }: any): Promise<VotumRequest> {
    if (!/^[0-9a-f]{64}$/.test(requestHash)) throw unavailable("gave an unexpected answer");
    const { request } = await this.#call("GET", `/v1/human-requests/${requestHash}`);
    const problem = problemOf(requestHash, request);
    return problem ? { requestHash, request: { person, title, createdAt }, problem } : { requestHash, request };
  }

  async find(requestHash: string): Promise<VotumRequest> {
    const found = (await this.list()).find((item) => item.requestHash === requestHash);
    if (!found) throw new Refusal("not-found", "Votum no longer waits for this answer.", 404);
    return found;
  }

  /** Whether it is stopped now, in its own words. */
  async isStopped(): Promise<boolean> {
    const { stopped } = await this.#call("GET", "/v1/history?limit=1", undefined, 5000).catch(tooOld("can't say whether it is stopped"));
    if (stopped === undefined) throw unavailable("gave an unexpected answer");
    return stopped !== null;
  }

  /** One page of what Votum was ever asked, newest first. `next` leads to the page after it. */
  async history(before?: string): Promise<{ items: VotumPast[]; next: string | null; stoppedAt?: number }> {
    const query = new URLSearchParams({ limit: String(HISTORY_PAGE), ...(before && { before }) });
    const { items, next, stopped } = await this.#call("GET", `/v1/history?${query}`).catch(tooOld("has no history to show"));
    if (!Array.isArray(items)) throw unavailable("gave an unexpected answer");
    return { items: items.map(pastOf), next: next ?? null, stoppedAt: stopped ? Date.parse(stopped.at) : undefined };
  }

  /** Every use is refused from then on. Only Votum's command line can resume. */
  async stop() {
    const { stopped } = await this.#call("POST", "/v1/stop", {}, 5000).catch(tooOld("can't be stopped from here"));
    if (stopped !== true) throw unavailable("gave an unexpected answer");
  }

  /**
   * Calls `found` once for each request, so that the person gets a push. The file remembers them across restarts.
   * Each one is written down first: after a crash a push may be missing, but never comes twice. Returns a function that ends it.
   */
  watch(file: string, found: (request: VotumRequest) => void, seconds = 15): () => void {
    let known: Record<string, number> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    const look = async () => {
      const requests = await this.list().catch(() => null);
      const fresh = requests?.filter(({ requestHash }) => !Object.hasOwn(known, requestHash));
      if (!requests || !fresh!.length) return;
      const now = Date.now();
      const listed = new Set(requests.map(({ requestHash }) => requestHash));
      const kept = Object.entries(known).filter(([hash, at]) => listed.has(hash) || at > now - WEEK);
      const next = Object.fromEntries([...kept, ...fresh!.map(({ requestHash }) => [requestHash, now])]);
      writeFileSync(`${file}.new`, JSON.stringify(next), { mode: 0o600 });
      renameSync(`${file}.new`, file);
      known = next;
      fresh!.forEach(found);
    };
    const safely = () => void look().catch((error) => console.error(`votum: ${error.message}`));
    safely();
    const timer = setInterval(safely, seconds * 1000).unref();
    return () => clearInterval(timer);
  }

  async decide(decision: { choice: string }) {
    const answer = await this.#call("POST", "/v1/human-decisions", { format: "votum.human-decision/1", decidedAt: new Date().toISOString(), ...decision }).catch((error) => {
      if (error.code === "check-failed") {
        throw new Refusal("check-failed", "Not approved. A check failed since you were asked, so the app has to ask again with a new request. You can still refuse this one.");
      }
      if (error.code === "wrong-choice" && decision.choice === "reject") {
        throw new Refusal("wrong-choice", "This version of Votum can't record a no yet. Nothing goes ahead without your yes.");
      }
      if (error.status < 500 || error.code === NOT_REACHED) throw error;
    });
    // Votum had the answer in its hands, so it may count.
    if (answer?.recorded !== true) {
      throw new Refusal("outcome-unknown", "Votum didn't confirm your answer, so it isn't known whether it counts. Look in History before you answer again.", 502);
    }
  }

  #call(method: string, path: string, body?: object, timeout = 15_000): Promise<any> {
    this.#checkSocket();
    const token = readFileSync(this.#tokenFile, "utf8").trim();
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = { Host: "localhost", Authorization: `Bearer ${token}` };
      if (body) headers["Content-Type"] = "application/json";
      const call = request({ socketPath: this.#socket, method, path, headers, timeout, agent: false }, (answer) => {
        let text = "";
        answer.setEncoding("utf8").on("data", (chunk) => {
          text += chunk;
          if (text.length > 32 * 1024 * 1024) call.destroy();
        });
        answer.on("error", () => reject(unavailable("gave no whole answer")));
        answer.on("end", () => {
          try {
            const json = JSON.parse(text);
            if (answer.statusCode! < 300) resolve(json);
            else reject(new Refusal(json.error.code, `Votum: ${json.error.message}`, answer.statusCode! < 500 ? answer.statusCode! : 502));
          } catch {
            reject(unavailable("gave an answer that isn't JSON"));
          }
        });
      });
      call.on("timeout", () => call.destroy());
      let connected = false;
      call.on("socket", (socket) => socket.once("connect", () => { connected = true; }));
      call.on("error", () => reject(connected ? unavailable("gave no answer") : unavailable("can't be reached", NOT_REACHED)));
      call.end(body && JSON.stringify(body));
    });
  }

  /** Only a program of this same user can be listening in a private folder. */
  #checkSocket() {
    try {
      const folder = lstatSync(dirname(this.#socket));
      const socket = lstatSync(this.#socket);
      const uid = process.getuid!();
      if (folder.isDirectory() && folder.uid === uid && (folder.mode & 0o077) === 0 && socket.isSocket() && socket.uid === uid) return;
    } catch {}
    throw unavailable("has no private socket at the configured place", NOT_REACHED);
  }
}

/** Nothing was sent to it. */
const NOT_REACHED = "votum-not-reached";
const unavailable = (what: string, code = "votum-unavailable") => new Refusal(code, `Votum ${what}.`, 502);

/** A Votum from before this call existed answers 404. */
const tooOld = (what: string) => (error: any): never => {
  throw error.status === 404 ? unavailable(`${what}. It may need an update`) : error;
};

function pastOf({ requestHash, request = {}, state, decision, use, result, refusedUses = [] }: any): VotumPast {
  const at = (time: string) => Date.parse(time);
  return {
    requestHash, request, state, problem: problemOf(requestHash, request),
    decision: decision && { ...decision, at: at(decision.at) },
    usedAt: use && at(use.at),
    result: result && { ...result, at: at(result.at) },
    refusedUses: refusedUses.map((refused: any) => ({ code: refused.code, at: at(refused.at) })),
  };
}
