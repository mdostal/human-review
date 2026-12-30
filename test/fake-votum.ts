import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { hashOf } from "../src/canonical.ts";
import { ASKERS_WORDS, Votum } from "../src/votum.ts";
import { OWNER, tempDir } from "./helpers.ts";

/** Votum's calls with made-up answers, on a real private socket. `calls` holds what Human Review sent. */
export async function fakeVotum(t: TestContext) {
  const dir = tempDir(t);
  mkdirSync(join(dir, "votum"), { mode: 0o700 });
  const socket = join(dir, "votum/votum.sock");
  const tokenFile = join(dir, "votum/token");
  writeFileSync(tokenFile, "made-up", { mode: 0o600 });
  const items: any[] = [];
  const kit = {
    items, calls: [] as { path: string; body: any }[], old: false, down: false, slow: 0, loses: false, cantRefuse: false, checkFailed: false, stopped: null as { at: string; by: string } | null, pageSize: 50,
    /** What Votum says only the asker says. An older Votum sends neither this nor `altered`. */
    askersWords: ASKERS_WORDS as string[],
    config: { socket, tokenFile }, votum: new Votum({ socket, tokenFile }), seen: join(dir, "votum-seen.json"),
    /** Files a request that says otherwise than its ballot, as somebody who can write the log might. */
    alter(request: any, altered: string[], past: object = {}) {
      return kit.add(request, { state: "altered", altered, ...past });
    },
    /** Files a request, newest last. */
    add(request: any, past: object = {}) {
      const item = { requestHash: hashOf(request), request, state: "pending", refusedUses: [], ...past };
      items.push(item);
      return item;
    },
  };
  const answer = (method: string, url: URL, body: any): any => {
    if (method === "GET" && url.pathname === "/v1/human-requests") {
      const requests = items.filter(({ state }) => state === "pending").map(({ requestHash, request }) => ({ requestHash, person: request.person, title: request.title, createdAt: request.createdAt }));
      if (kit.old) return { requests };
      const altered = items.filter(({ state }) => state === "altered").map(({ requestHash, request: r, altered, createdAt }) =>
        ({ requestHash, asks: r.asks, ballotId: r.ballotId, seat: r.seat, person: r.person, createdAt: createdAt ?? r.createdAt, altered, message: ALTERED_MESSAGE }));
      return { requests, altered, askersWords: kit.askersWords };
    }
    const hash = /^\/v1\/human-requests\/(\w+)$/.exec(url.pathname)?.[1];
    if (hash) {
      const item = items.find((item) => item.requestHash === hash);
      return item?.state === "altered" ? { error: { code: "request-altered", message: ALTERED_MESSAGE } } : item && (kit.old ? item : { ...item, askersWords: kit.askersWords });
    }
    if (url.pathname === "/v1/human-decisions") {
      if (kit.checkFailed && ["approve", "overrule"].includes(body.choice)) return { error: { code: "check-failed", message: "A check fails." } };
      const item = items.find((item) => item.requestHash === body.requestHash);
      if (item.state === "altered" && body.choice !== "reject") return { error: { code: "request-altered", message: ALTERED_MESSAGE } };
      if (kit.cantRefuse && item.request.asks === "overrule" && body.choice === "reject") return { error: { code: "wrong-choice", message: "This request asks for overrule, not reject." } };
      Object.assign(item, { state: { approve: "approved", reject: "denied", abstain: "abstained", overrule: "overruled" }[body.choice as string],
        decision: { choice: body.choice, person: body.person, at: body.decidedAt, reason: body.reason, acknowledged: body.acknowledged } });
      return { recorded: true };
    }
    if (kit.old) return;
    if (url.pathname === "/v1/stop") {
      kit.stopped ??= { at: new Date().toISOString(), by: "token made-up" };
      return { stopped: true };
    }
    if (url.pathname === "/v1/history") {
      const newest = [...items].reverse();
      const start = Number(url.searchParams.get("before") ?? 0);
      const size = Math.min(kit.pageSize, Number(url.searchParams.get("limit")));
      return { items: newest.slice(start, start + size), next: start + size < newest.length ? String(start + size) : null, stopped: kit.stopped };
    }
  };
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const body = text ? JSON.parse(text) : undefined;
    kit.calls.push({ path: `${request.method} ${request.url}`, body });
    if (request.method === "GET" && kit.slow) await new Promise((resolve) => setTimeout(resolve, kit.slow));
    const found = kit.down ? undefined : answer(request.method!, new URL(request.url!, "http://localhost"), body);
    if (kit.loses) return request.destroy();
    const status = kit.down ? 500 : found?.error ? 409 : found ? 200 : 404;
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(found ?? { error: { code: "made-up", message: kit.down ? "It is broken." : "There is no such call." } }));
  });
  await new Promise<void>((resolve) => { server.listen(socket, resolve); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return kit;
}

const ALTERED_MESSAGE = "This request doesn't say what its ballot does. Only a no to it counts.";
const HASH = "a".repeat(64);
export function votumRequest(over: any = {}) {
  const createdAt = over.createdAt ?? new Date(Date.now() - 60_000).toISOString();
  return {
    format: "votum.human-request/1", requestId: randomUUID(), asks: "vote", ballotId: "b1", seat: "owner", person: OWNER,
    subject: { action: "portunus.access", id: "cafe-mail", revision: "1", attributes: {} }, subjectHash: HASH, contentHash: HASH,
    title: "Read the mailbox password", why: "The menu mail needs the mailbox login.", what: "Read the mailbox password once",
    askedBy: { name: "menu-agent", verified: false }, links: [], body: "You are asked to decide for the seat owner.", findings: [],
    rules: { policy: { id: "access", version: 2, hash: HASH }, mode: "live", round: 1 },
    createdAt, expiresAt: new Date(Date.parse(createdAt) + 24 * 3600_000).toISOString(), ...over,
  };
}
export const votumMessage = (over: any = {}) => votumRequest({
  format: "votum.human-request/2", title: "Send a message", why: "Priya asked for the menu on Tuesday.", what: "Send one email to priya@example.com", contactType: "existing-client",
  subject: { action: "message.send", id: "email:priya@example.com", revision: "r1", attributes: {} },
  rules: { policy: { id: "message-send", version: 1, hash: HASH }, mode: "live", round: 1 },
  thread: { id: "t1", state: "s1", unanswered: false, messages: [{ from: "priya@example.com", at: "2026-01-06", text: "Can you send the menu?", mine: false }] },
  warnings: [], ...over,
  message: { channel: "email", account: OWNER, to: ["priya@example.com"], subject: "The menu", body: "Hi Priya, the menu is attached.", ...over.message },
});
/** A public comment under someone's post, as Votum's format 3 has it. */
export const votumComment = (over: any = {}) => votumRequest({
  format: "votum.human-request/3", title: "Publish a comment", why: "Sam asked for contractors under their post.", what: "Publish one comment on LinkedIn",
  subject: { action: "comment.publish", id: "linkedin-comment:post-9312", revision: "r1", attributes: {} },
  rules: { policy: { id: "comment-publish", version: 1, hash: HASH }, mode: "live", round: 1 },
  warnings: [], ...over,
  comment: {
    channel: "linkedin", account: "olive", body: "Happy to help with the move to the new booking system. I did the same for two venues last year.", ...over.comment,
    post: { url: "https://www.example.com/posts/9312", author: "Sam Lee", text: "We are hiring a contractor for our booking system.", state: "e41c", ...over.comment?.post },
  },
});
