import type { Ask, Content } from "./content.ts";

export type Status = {
  requestId: string; requestHash: string; kind: string; warnings: string[]; automatic?: "approve" | "deny"; expiresAt?: number;
  state: "pending" | "approved" | "denied" | "expired" | "cancelled" | "replaced" | "used"; replacedBy?: string; reason?: string; result?: string;
};

/** Thrown for every answer but a yes. If you catch it, don't send. */
export class NotApproved extends Error {
  code: string;
  /** For a channel: where the person can answer instead. */
  pageUrl?: string;
  constructor(code: string, message: string, pageUrl?: string) {
    super(message);
    this.code = code;
    this.pageUrl = pageUrl;
  }
}

/** For a sending app. Needs nothing but Node. */
export class HumanReview {
  #url: string;
  #token: string;

  constructor({ url = "http://127.0.0.1:7806", token }: { url?: string; token: string }) {
    this.#url = url.replace(/\/$/, "");
    this.#token = token;
  }

  /** Who the token belongs to. `computer` is set for a token made with Link another computer. */
  me(): Promise<{ name: string; computer?: string; kinds: string[] }> {
    return this.#call("GET", "/v1/me");
  }

  ask(request: Ask): Promise<Status> {
    return this.#call("POST", "/v1/requests", request);
  }

  status(requestId: string, waitSeconds = 0): Promise<Status> {
    return this.#call("GET", `/v1/requests/${encodeURIComponent(requestId)}?wait=${waitSeconds}`);
  }

  /** Waits for a person and follows edits. Resolves with whatever was decided; "pending" means the time ran out. */
  async wait(requestId: string, timeoutSeconds = Infinity): Promise<Status> {
    const until = Date.now() + timeoutSeconds * 1000;
    let id = requestId;
    for (;;) {
      const status = await this.status(id, Math.max(0, Math.min(25, Math.ceil((until - Date.now()) / 1000))));
      if (status.state === "replaced") id = status.replacedBy!;
      else if (status.state !== "pending" || Date.now() >= until) return status;
    }
  }

  /**
   * Uses the approval, sends, and records what happened. `send` gets the approved content and must send exactly that.
   * If `send` throws, the result is "unknown" and there is no second try, because the message may have gone out.
   */
  async sendOnce<T>(status: Status, readThreadState: (() => Promise<string>) | null, send: (content: Content) => Promise<T>): Promise<T> {
    const threadState = readThreadState ? await readThreadState() : undefined;
    const path = `/v1/requests/${encodeURIComponent(status.requestId)}`;
    const { content } = await this.#call("POST", `${path}/use`, { requestHash: status.requestHash, threadState });
    // A result that can't be recorded never looks like a failed send, because that would invite a second one.
    const record = (result: object) => this.#call("POST", `${path}/result`, result).catch((error) => console.error(`Human Review has no result for ${status.requestId}: ${error.message}`));
    let sent: T;
    try {
      sent = await send(content);
    } catch (error: any) {
      await record({ outcome: "unknown", note: String(error?.message ?? error).slice(0, 500) || undefined });
      throw error;
    }
    await record({ outcome: "sent" });
    return sent;
  }

  /** Uses the approval without sending. For the command line; an app is better off with `sendOnce`. */
  use(status: Status, threadState?: string): Promise<{ content: Content }> {
    return this.#call("POST", `/v1/requests/${encodeURIComponent(status.requestId)}/use`, { requestHash: status.requestHash, threadState });
  }

  result(requestId: string, outcome: "sent" | "failed" | "unknown", note?: string): Promise<Status> {
    return this.#call("POST", `/v1/requests/${encodeURIComponent(requestId)}/result`, { outcome, note });
  }

  /** `votum` says whether Votum stopped too, if it is connected. */
  stop(): Promise<{ stopped: true; votum?: { stopped: boolean; problem?: string } }> {
    return this.#call("POST", "/v1/stop", {});
  }

  #call(method: string, path: string, body?: object): Promise<any> {
    return call(this.#url, this.#token, method, path, body);
  }
}

/** A request as a channel gets it. Show or read `text` whole. See guide/channels.md. */
export type Carried = {
  requestId: string; requestHash: string; kind: string; people: string[]; text: string; textHash: string; characters: number; fits: boolean;
  mustAccept: string[]; proofs: string[]; pageUrl: string; automaticAt: number | null;
};
export type ChannelChallenge = { nonce: string; expiresAt: number; payload: Record<string, unknown>; payloadHash: string; proofs: string[] };
export type ChannelAnswer = { person: string; choice: "approve" | "reject"; reason?: string; acknowledged?: string[] };

/** For a channel, such as a chat bot or a phone agent. It carries requests and answers; the proof makes an answer count. */
export class HumanReviewChannel {
  #url: string;
  #token: string;

  constructor({ url = "http://127.0.0.1:7806", token }: { url?: string; token: string }) {
    this.#url = url.replace(/\/$/, "");
    this.#token = token;
  }

  /**
   * The waiting requests this channel may carry. Waits up to `waitSeconds` while there are none, or, given the
   * `version` of the last answer as `after`, while nothing changed since.
   */
  requests(waitSeconds = 0, after?: string): Promise<{ stopped: boolean; requests: Carried[]; version: string }> {
    return this.#call("GET", `/v1/channel/requests?wait=${waitSeconds}${after ? `&after=${encodeURIComponent(after)}` : ""}`);
  }

  status(requestId: string): Promise<Status & { stopped: boolean }> {
    return this.#call("GET", `/v1/channel/requests/${encodeURIComponent(requestId)}`);
  }

  /** Call it only after the person got all of `request.text`: that is what this reports. */
  challenge(request: Carried, answer: ChannelAnswer): Promise<ChannelChallenge> {
    return this.#call("POST", `/v1/channel/requests/${encodeURIComponent(request.requestId)}/challenge`, {
      ...answer, requestHash: request.requestHash, shown: { textHash: request.textHash, full: true },
    });
  }

  /** `proof` is what the verifier gave for `challenge.payloadHash`. */
  answer(requestId: string, challenge: ChannelChallenge, proof: object): Promise<{ recorded: true; state: Status["state"] }> {
    const { nonce, requestHash, choice } = challenge.payload as { nonce: string; requestHash: string; choice: string };
    return this.#call("POST", `/v1/channel/requests/${encodeURIComponent(requestId)}/answer`, { nonce, requestHash, choice, proof });
  }

  /** For "stop" said on a call. Only the owner can resume, on the page. */
  stop(): Promise<{ stopped: true }> {
    return this.#call("POST", "/v1/channel/stop", {});
  }

  #call(method: string, path: string, body?: object): Promise<any> {
    return call(this.#url, this.#token, method, path, body);
  }
}

async function call(url: string, token: string, method: string, path: string, body?: object): Promise<any> {
  let response: Response;
  try {
    response = await fetch(url + path, {
      method, redirect: "error", signal: AbortSignal.timeout(75_000),
      headers: { Authorization: `Bearer ${token}`, ...(body && { "Content-Type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new NotApproved("unreachable", "Human Review can't be reached, so nothing may be sent.");
  }
  const answer: any = await response.json().catch(() => null);
  if (!response.ok || !answer) throw new NotApproved(answer?.error?.code ?? "unreachable", answer?.error?.message ?? `Human Review answered ${response.status}.`, answer?.error?.pageUrl);
  return answer;
}
