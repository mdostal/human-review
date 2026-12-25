import { lstatSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { dirname } from "node:path";
import { hashOf } from "./canonical.ts";
import { Refusal } from "./errors.ts";

export type VotumRequest = { requestHash: string; request: Record<string, any> };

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
    for (const { requestHash } of requests) {
      seen.set(requestHash, this.#seen.get(requestHash) ?? await this.#fetch(requestHash));
    }
    // A request never changes, so each one is fetched once.
    this.#seen = seen;
    return [...seen.values()];
  }

  async #fetch(requestHash: string): Promise<VotumRequest> {
    if (!/^[0-9a-f]{64}$/.test(requestHash)) throw unavailable("gave an unexpected answer");
    const { request } = await this.#call("GET", `/v1/human-requests/${requestHash}`);
    if (request?.format !== "votum.human-request/1") throw unavailable("sent a request in an unknown format");
    if (hashOf(request) !== requestHash) throw unavailable("sent a request that doesn't fit its hash");
    return { requestHash, request };
  }

  async find(requestHash: string): Promise<VotumRequest> {
    const found = (await this.list()).find((item) => item.requestHash === requestHash);
    if (!found) throw new Refusal("not-found", "Votum no longer waits for this answer.", 404);
    return found;
  }

  /** Calls `found` once for each new request, so that the person gets a push. Returns a function that ends it. */
  watch(found: (request: VotumRequest) => void, seconds = 15): () => void {
    let known: Set<string> | null = null;
    const look = async () => {
      const requests = await this.list().catch(() => null);
      if (!requests) return;
      for (const item of requests) if (known && !known.has(item.requestHash)) found(item);
      known = new Set(requests.map((item) => item.requestHash));
    };
    void look();
    const timer = setInterval(look, seconds * 1000).unref();
    return () => clearInterval(timer);
  }

  decide(decision: object) {
    return this.#call("POST", "/v1/human-decisions", { format: "votum.human-decision/1", decidedAt: new Date().toISOString(), ...decision });
  }

  #call(method: string, path: string, body?: object): Promise<any> {
    this.#checkSocket();
    const token = readFileSync(this.#tokenFile, "utf8").trim();
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = { Host: "localhost", Authorization: `Bearer ${token}` };
      if (body) headers["Content-Type"] = "application/json";
      const call = request({ socketPath: this.#socket, method, path, headers, timeout: 15_000, agent: false }, (answer) => {
        let text = "";
        answer.setEncoding("utf8").on("data", (chunk) => {
          text += chunk;
          if (text.length > 8 * 1024 * 1024) call.destroy();
        });
        answer.on("error", () => reject(unavailable("stopped answering")));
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
      call.on("error", () => reject(unavailable("can't be reached")));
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
    throw unavailable("has no private socket at the configured place");
  }
}

const unavailable = (what: string) => new Refusal("votum-unavailable", `Votum ${what}.`, 502);
