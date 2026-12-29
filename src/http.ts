import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import { join } from "node:path";
import { hashOf, sha256 } from "./canonical.ts";
import { type App, type Engine, type Entry, approvalsOf, approversOf, mustAccept, neededFor, payloads } from "./engine.ts";
import { Refusal, invalid } from "./errors.ts";
import { type Wanted, findPast, historyPage } from "./history.ts";
import type { Push } from "./push.ts";
import { line, list, object, oneOf, optional, text } from "./validate.ts";
import type { Verifier } from "./verifier.ts";
import { type Votum, type VotumPast, type VotumRequest, votumMustAccept } from "./votum.ts";

export type Parts = { core: Engine; verifier: Verifier; push: Push; votum?: Votum; origin: string; now?: () => number };

const DAY = 24 * 60 * 60 * 1000;
const SESSION_LASTS = 30 * DAY;
const NONCE_LASTS = 5 * 60 * 1000;
const MAX_BODY = 512 * 1024;
const MAX_WAIT_SECONDS = 60;
const MAX_WAITS_PER_APP = 10;
const MAX_NONCES_PER_PERSON = 20;
const MAX_STRANGERS_AT_ONCE = 6;
const WEB = join(import.meta.dirname, "../web");
const TOKENS = join(import.meta.dirname, "../docs/tokens.css");

/** Addresses inside the page. The page itself decides what to show. */
const PAGES = /^\/(history|settings|enrol|(r|votum)\/[\w-]{1,100})?$/;
const FILES: Record<string, [string, string]> = {
  "/index.html": [join(WEB, "index.html"), "text/html"],
  "/app.js": [join(WEB, "app.js"), "text/javascript"],
  "/style.css": [join(WEB, "style.css"), "text/css"],
  "/tokens.css": [TOKENS, "text/css"],
  "/sw.js": [join(WEB, "sw.js"), "text/javascript"],
  "/manifest.webmanifest": [join(WEB, "manifest.webmanifest"), "application/manifest+json"],
  "/icon.svg": [join(WEB, "../docs/favicon.svg"), "image/svg+xml"],
  "/icon-192.png": [join(WEB, "../docs/favicon-192x192.png"), "image/png"],
  "/apple-touch-icon.png": [join(WEB, "../docs/apple-touch-icon.png"), "image/png"],
};
const HEADERS = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; " +
    "manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

type Call = { id: string; body: any; query: URLSearchParams; person: string; app: App; response: ServerResponse; request: IncomingMessage };
type Route = { method: string; path: string; who: "anyone" | "person" | "app"; run: (call: Call) => unknown };

export function createService({ core, verifier, push, votum, origin, now = Date.now }: Parts): Server {
  const host = new URL(origin).host;
  const secure = origin.startsWith("https:");
  const cookieName = secure ? "__Host-human-review" : "human-review";
  const sessions = new Map<string, { person: string; until: number }>();
  const nonces = new Map<string, { person: string; until: number }>();
  const appNonces: typeof nonces = new Map();
  const waiters = new Set<() => void>();
  const waitsOf = new Map<string, number>();

  const newNonce = (person: string, nonces: Map<string, { person: string; until: number }>) => {
    for (const [nonce, { until }] of nonces) if (until < now()) nonces.delete(nonce);
    // The oldest attempt makes room, so nobody can lock a person out by trying often.
    const mine = [...nonces].filter(([, made]) => made.person === person);
    if (mine.length >= MAX_NONCES_PER_PERSON) nonces.delete(mine[0][0]);
    const nonce = randomBytes(16).toString("hex");
    nonces.set(nonce, { person, until: now() + NONCE_LASTS });
    return nonce;
  };
  /** Each nonce works once, for the person it was made for. */
  const takeNonce = (nonce: string, person: string, nonces: Map<string, { person: string; until: number }>) => {
    const made = nonces.get(nonce);
    nonces.delete(nonce);
    if (!made || made.person !== person || made.until < now()) throw new Refusal("too-late", "This took too long. Try again.", 422);
    return nonce;
  };
  let strangers = 0;
  /** Calls that need no sign-in start a program each, so only a few run at a time. */
  const asStranger = async <T>(work: () => Promise<T>): Promise<T> => {
    if (strangers >= MAX_STRANGERS_AT_ONCE) throw new Refusal("busy", "Too many attempts at once. Try again.", 429);
    strangers += 1;
    try {
      return await work();
    } finally {
      strangers -= 1;
    }
  };
  const challengeFor = async (payload: object, person: string) => {
    const { challengeId, publicKey } = await verifier.challenge({ payloadHash: hashOf(payload), person });
    return { challengeId, publicKey, proofType: verifier.proofType };
  };
  const prove = async (payload: object, person: string, proof: unknown) => {
    if (typeof proof !== "object" || proof === null || Array.isArray(proof)) throw invalid("The proof is missing.");
    await verifier.verify({ payloadHash: hashOf(payload), person, proof: proof as Record<string, unknown> });
  };

  const { onChange } = core;
  core.onChange = (entry) => {
    onChange(entry);
    for (const wake of waiters) wake();
    // An edit is made by someone who is looking at it already.
    const settled = entry && (core.automaticAt(entry) ?? Infinity) <= now();
    if (entry?.state === "pending" && !settled && !entry.answers.length && !entry.request.editedBy && entry.request.rule.ask.includes("push")) {
      void push.notify(approversOf(entry.request, core.settings));
    }
  };

  const view = (entry: Entry, person?: string) => {
    const { request, answers } = entry;
    const answered = answers.some((answer) => answer.person === person);
    return {
      ...entry, app: core.apps.get(request.app)?.name ?? "removed app",
      needed: neededFor(request), given: approvalsOf(entry, core.settings), mustAccept: mustAccept(request), approvers: approversOf(request, core.settings),
      automaticAt: core.automaticAt(entry),
      canApprove: entry.state === "pending" && !answered && !!person && approversOf(request, core.settings).includes(person),
      canReject: entry.state === "pending" && !answered && !!person && [...request.rule.approvers, core.settings.owner].includes(person),
    };
  };
  const all = () => [...core.entries.values()].map((entry) => core.current(entry));
  /** What an app gets back: no names of the people who answered, but the reason for a no. */
  const forApp = (entry: Entry) => ({
    requestId: entry.request.requestId, requestHash: entry.requestHash, state: entry.state, kind: entry.request.kind,
    warnings: entry.request.warnings, automatic: entry.automatic, expiresAt: entry.expiresAt, replacedBy: entry.replacedBy,
    reason: entry.answers.find((answer) => answer.choice === "reject")?.reason, result: entry.result?.outcome,
  });

  const signIn = object({ person: line(200) });
  const votumAnswer = object({ choice: oneOf("approve", "reject", "abstain", "overrule"), reason: optional(text(2000)), acknowledged: optional(list(line(60), 20)) });
  const viewVotum = (item: VotumRequest) => ({ ...item, mustAccept: item.problem ? [] : votumMustAccept(item.request) });
  /** Why Votum couldn't be stopped, until it says itself whether it is. */
  let stopFailed: string | undefined;
  /** Votum is asked even if Human Review's own log fails. */
  const stopAll = async (by: string) => {
    stopFailed = undefined;
    let votumStop: { stopped: boolean; problem?: string } | undefined;
    try {
      core.stop(by);
    } finally {
      if (votum) votumStop = await votum.stop().then(() => ({ stopped: true }), (error) => ({ stopped: false, problem: stopFailed = error.message }));
    }
    return { stopped: core.stopped, votumStop };
  };
  /** While Human Review is stopped, also whether Votum is. `null` means that nobody knows. */
  const stops = (votumStop?: { stopped: boolean | null; problem?: string }) => ({ stopped: core.stopped, votumStop: votum && core.stopped ? votumStop : undefined });
  const unknownStop = (problem?: string) => ({ stopped: stopFailed ? false : null, problem: stopFailed ?? problem });
  const askStops = async () => stops(votum && core.stopped ? await votum.isStopped().then((stopped) => {
    stopFailed = undefined;
    return { stopped };
  }, (error) => unknownStop(error.message)) : undefined);
  const checkVotum = async (requestHash: string, person: string, input: unknown) => {
    if (!votum) throw new Refusal("not-found", "Votum isn't connected.", 404);
    const answer = votumAnswer(input, "answer");
    const { request, problem } = await votum.find(requestHash);
    if (problem) throw new Refusal("unknown-format", problem);
    if (request.person !== person) throw new Refusal("not-yours", "Votum asks someone else.", 403);
    if (core.stopped && answer.choice !== "reject" && answer.choice !== "abstain") {
      throw new Refusal("stopped", "Everything is stopped. Resume first.");
    }
    const plainNo = request.asks === "overrule" && answer.choice === "reject";
    if (answer.choice !== "approve" && !plainNo && !answer.reason) throw new Refusal("missing-reason", "Say why.", 422);
    const missing = ["approve", "overrule"].includes(answer.choice) ? votumMustAccept(request).filter((warning) => !answer.acknowledged?.includes(warning)) : [];
    if (missing.length) throw new Refusal("warning-not-accepted", `Accept the warning first: ${missing.join(", ")}.`, 422);
    return payloads.answer({ ...answer, requestHash, person });
  };
  const split = ({ proof, ...rest }: any = {}) => ({ proof, rest });

  const routes: Route[] = [
    // The service is up only if it can still write its log.
    { method: "GET", path: "/health", who: "anyone", run: () => {
      if (!core.healthy) throw new Refusal("log-broken", "The log can't be trusted. Restart the service.", 503);
      return { status: "ok", stopped: !!core.stopped };
    } },

    { method: "POST", path: "/v1/requests", who: "app", run: ({ app, body }) => forApp(core.ask(app, body)) },
    { method: "GET", path: "/v1/requests/:", who: "app", run: async ({ app, id, query, response }) => {
      const until = now() + Math.min(Number(query.get("wait")) || 0, MAX_WAIT_SECONDS) * 1000;
      const waits = waitsOf.get(app.id) ?? 0;
      if (until > now() && core.get(id, app).state === "pending" && waits >= MAX_WAITS_PER_APP) {
        throw new Refusal("too-many-waits", `An app can wait for ${MAX_WAITS_PER_APP} answers at once. Ask without wait instead.`, 429);
      }
      waitsOf.set(app.id, waits + 1);
      response.once("close", () => waitsOf.set(app.id, waitsOf.get(app.id)! - 1));
      while (core.get(id, app).state === "pending" && now() < until && !response.destroyed) {
        await new Promise<void>((resolve) => {
          const wake = () => { clearTimeout(timer); waiters.delete(wake); response.off("close", wake); resolve(); };
          const timer = setTimeout(wake, Math.max(1, Math.min(until - now(), 1000)));
          waiters.add(wake);
          response.on("close", wake);
        });
      }
      return forApp(core.get(id, app));
    } },
    { method: "POST", path: "/v1/requests/:/use", who: "app", run: ({ app, id, body }) => core.use(app, id, body) },
    { method: "POST", path: "/v1/requests/:/result", who: "app", run: ({ app, id, body }) => forApp(core.result(app, id, body)) },
    { method: "POST", path: "/v1/stop", who: "app", run: async ({ app }) => {
      const { votumStop } = await stopAll(`app ${app.name}`);
      return { stopped: true, votum: votumStop };
    } },

    { method: "GET", path: "/api/me", who: "anyone", run: ({ request }) => {
      const person = personOf(request);
      return person
        ? { person, owner: person === core.settings.owner, ...stops(unknownStop()), pushKey: push.publicKey, push: push.has(person), apps: core.apps.size, votum: !!votum }
        : { person: null };
    } },
    { method: "POST", path: "/api/enrol/begin", who: "anyone", run: ({ body }) => {
      const input = object({ person: line(200), code: line(100) })(body, "enrolment");
      if (!core.settings.people.includes(input.person)) throw new Refusal("not-listed", "The owner has to add this person first.", 403);
      return asStranger(() => verifier.registerBegin(input));
    } },
    { method: "POST", path: "/api/enrol/finish", who: "anyone", run: async ({ body }) => {
      const input = object({ person: line(200), code: line(100), registrationId: line(200), label: optional(line(100)), credential: (v) => v as object })(body, "enrolment");
      await asStranger(() => verifier.registerFinish(input));
      return { registered: true };
    } },
    { method: "POST", path: "/api/sign-in/begin", who: "anyone", run: async ({ body }) => {
      const { person } = signIn(body, "sign-in");
      if (!core.settings.people.includes(person)) throw new Refusal("proof-refused", "There is no passkey for this name.", 422);
      const nonce = newNonce(person, nonces);
      return { nonce, ...await asStranger(() => challengeFor(payloads.signIn(person, nonce), person)) };
    } },
    { method: "POST", path: "/api/sign-in/finish", who: "anyone", run: async ({ body, response }) => {
      const { proof, rest } = split(body);
      const { person, nonce } = object({ person: line(200), nonce: line(64) })(rest, "sign-in");
      const payload = payloads.signIn(person, takeNonce(nonce, person, nonces));
      await asStranger(() => prove(payload, person, proof));
      const token = randomBytes(32).toString("base64url");
      for (const [hash, { until }] of sessions) if (until < now()) sessions.delete(hash);
      sessions.set(sha256(token), { person, until: now() + SESSION_LASTS });
      setCookie(response, token, SESSION_LASTS / 1000);
      return { person };
    } },
    { method: "POST", path: "/api/sign-out", who: "anyone", run: ({ request, response }) => {
      sessions.delete(sha256(cookieOf(request) ?? ""));
      setCookie(response, "", 0);
      return {};
    } },

    { method: "GET", path: "/api/queue", who: "person", run: async ({ person }) => {
      const waiting = all().filter((entry) => entry.state === "pending").map((entry) => view(entry, person));
      // The soonest deadline first, then the oldest.
      waiting.sort((a, b) => (a.automaticAt ?? Infinity) - (b.automaticAt ?? Infinity) || a.request.createdAt - b.request.createdAt);
      const [state, fromVotum] = await Promise.all([askStops(), votum ? votum.list().then(
        (requests) => ({ requests: requests.filter(({ request }) => request.person === person).map(viewVotum) }),
        (error) => ({ requests: [], problem: error.message }),
      ) : { requests: [] }]);
      return { ...state, waiting, votum: fromVotum };
    } },
    { method: "GET", path: "/api/stops", who: "person", run: askStops },
    { method: "GET", path: "/api/requests/:", who: "person", run: ({ id, person }) => view(core.get(id), person) },
    { method: "POST", path: "/api/requests/:/challenge", who: "person", run: ({ id, person, body }) => challengeFor(core.checkAnswer(id, person, body), person) },
    { method: "POST", path: "/api/requests/:/answer", who: "person", run: async ({ id, person, body }) => {
      const { proof, rest } = split(body);
      await prove(core.checkAnswer(id, person, rest), person, proof);
      return view(core.answer(id, person, rest, proof), person);
    } },
    { method: "POST", path: "/api/requests/:/edit", who: "person", run: ({ id, person, body }) => {
      if (!view(core.get(id), person).canReject) throw new Refusal("not-yours", "Someone else has to answer this.", 403);
      return view(core.edit(id, person, body), person);
    } },
    { method: "GET", path: "/api/votum/:", who: "person", run: async ({ id, person }) => {
      const item = votum && await findPast(votum, id);
      if (!item || (person !== core.settings.owner && item.request.person !== person)) throw new Refusal("not-found", "Votum has no such request.", 404);
      return viewVotum(item);
    } },
    { method: "POST", path: "/api/votum/:/challenge", who: "person", run: async ({ id, person, body }) => challengeFor(await checkVotum(id, person, body), person) },
    { method: "POST", path: "/api/votum/:/answer", who: "person", run: async ({ id, person, body }) => {
      const { proof, rest } = split(body);
      const decision = await checkVotum(id, person, rest);
      await votum!.decide({ ...decision, proof });
      return { recorded: true };
    } },

    { method: "GET", path: "/api/history", who: "person", run: async ({ person, query }) => {
      const wanted: Wanted = { search: (query.get("search") ?? "").slice(0, 200), state: query.get("state") ?? "", before: query.get("before") };
      const appName = (id: string) => core.apps.get(id)?.name ?? "removed app";
      const { rows, problem, votumStoppedAt, next } = await historyPage(all(), votum, person, core.settings.owner, wanted, appName);
      return {
        rows: rows.map((row) => "own" in row ? ownRow(row.own, appName(row.own.request.app)) : votumRow(row.votum)),
        problem, votumStoppedAt, next, events: wanted.before ? [] : otherEvents(core),
      };
    } },
    { method: "POST", path: "/api/stop", who: "person", run: ({ person }) => stopAll(person) },
    { method: "POST", path: "/api/resume/challenge", who: "person", run: ({ person }) => challengeFor(resumePayload(core, person), person) },
    { method: "POST", path: "/api/resume", who: "person", run: async ({ person, body }) => {
      const payload = resumePayload(core, person);
      await prove(payload, person, body?.proof);
      // A second stop while the person was confirming must hold.
      if (core.stopped?.at !== payload.stoppedAt) throw new Refusal("stopped", "It was stopped again. Try once more.");
      core.resume(person, body.proof);
      return { stopped: null };
    } },

    { method: "GET", path: "/api/settings", who: "person", run: () => ({
      settings: core.settings, hash: hashOf(core.settings), apps: [...core.apps.values()].map(({ id, name, kinds }) => ({ id, name, kinds })),
    }) },
    { method: "POST", path: "/api/settings/challenge", who: "person", run: ({ person, body }) => challengeFor(settingsPayload(core, person, body), person) },
    { method: "POST", path: "/api/settings", who: "person", run: async ({ person, body }) => {
      const payload = settingsPayload(core, person, body);
      await prove(payload, person, body?.proof);
      settingsPayload(core, person, body);
      core.changeSettings(person, payload.settings, body.proof);
      return { settings: core.settings };
    } },
    { method: "POST", path: "/api/apps/challenge", who: "person", run: async ({ person, body }) => {
      const app = core.checkApp(person, body?.app);
      const nonce = newNonce(person, appNonces);
      return { nonce, ...await challengeFor(payloads.app(person, app.name, app.kinds, nonce), person) };
    } },
    { method: "POST", path: "/api/apps", who: "person", run: async ({ person, body }) => {
      const app = core.checkApp(person, body?.app);
      const nonce = takeNonce(String(body?.nonce), person, appNonces);
      await prove(payloads.app(person, app.name, app.kinds, nonce), person, body?.proof);
      return core.addApp(person, app, body.proof);
    } },
    { method: "POST", path: "/api/apps/:/remove/challenge", who: "person", run: ({ id, person }) => challengeFor(core.checkRemoveApp(person, id), person) },
    { method: "POST", path: "/api/apps/:/remove", who: "person", run: async ({ id, person, body }) => {
      await prove(core.checkRemoveApp(person, id), person, body?.proof);
      core.removeApp(person, id, body.proof);
      return {};
    } },

    { method: "POST", path: "/api/push", who: "person", run: ({ person, body }) => { push.subscribe(person, body?.endpoint); return {}; } },
    { method: "POST", path: "/api/push/test", who: "person", run: async ({ person }) => ({ delivered: await push.notify([person]) }) },
  ];

  const cookieOf = (request: IncomingMessage) =>
    request.headers.cookie?.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  const setCookie = (response: ServerResponse, value: string, seconds: number) =>
    response.setHeader("Set-Cookie", `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${secure ? "; Secure" : ""}`);
  const personOf = (request: IncomingMessage): string | null => {
    const session = sessions.get(sha256(cookieOf(request) ?? ""));
    return session && session.until > now() && core.settings.people.includes(session.person) ? session.person : null;
  };

  async function answer(request: IncomingMessage, response: ServerResponse) {
    const path = request.url ?? "/";
    if (!path.startsWith("/") || path.startsWith("//")) throw invalid("This address isn't valid.");
    const url = new URL(path, origin);
    const forApps = url.pathname.startsWith("/v1/") || url.pathname === "/health";
    // Another host name pointed at this machine gets nothing. Apps call it on this machine directly.
    const local = /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(request.headers.host ?? "");
    if (request.headers.host !== host && !(forApps && local)) throw new Refusal("bad-host", `Open ${origin} instead.`, 403);

    const name = PAGES.test(url.pathname) ? "/index.html" : url.pathname;
    const file = Object.hasOwn(FILES, name) ? FILES[name] : undefined;
    if (file && (request.method === "GET" || request.method === "HEAD")) {
      response.writeHead(200, { "Content-Type": `${file[1]}; charset=utf-8`, "Cache-Control": "no-cache" });
      response.end(request.method === "HEAD" ? undefined : readFileSync(file[0]));
      return;
    }

    const matches = routes.map((route) => ({ route, id: match(route.path, url.pathname) })).filter(({ id }) => id !== null);
    const found = matches.find(({ route }) => route.method === request.method);
    if (!found) throw new Refusal(matches.length ? "wrong-method" : "not-found", "There is nothing here.", matches.length ? 405 : 404);
    const { route } = found;
    const writes = request.method !== "GET";
    // Web pages may only call the page's own API, and only from the page itself.
    if (forApps && request.headers.origin) throw new Refusal("bad-origin", "Web pages can't call this.", 403);
    if (!forApps && writes && request.headers.origin !== origin) throw new Refusal("bad-origin", "This must come from the page itself.", 403);

    let app: App | undefined;
    let person: string | null = null;
    if (route.who === "app") {
      app = core.appByToken(/^Bearer (hr_[\w-]{43})$/.exec(request.headers.authorization ?? "")?.[1] ?? "");
      if (!app) throw new Refusal("unauthorized", "The token isn't valid.", 401);
    }
    if (route.who === "person") {
      person = personOf(request);
      if (!person) throw new Refusal("signed-out", "Sign in first.", 401);
    }
    const body = writes ? await readBody(request) : undefined;
    const result = await route.run({ id: found.id!, body, query: url.searchParams, person: person!, app: app!, request, response });
    send(response, route.path === "/v1/requests" ? 201 : 200, result);
  }

  const server = createServer((request, response) => {
    for (const [name, value] of Object.entries(HEADERS)) response.setHeader(name, value);
    answer(request, response).catch((error) => {
      if (response.headersSent) return response.destroy();
      if (error instanceof Refusal) return send(response, error.status, { error: { code: error.code, message: error.message } });
      console.error(error);
      send(response, 500, { error: { code: "internal", message: "Something went wrong here. Nothing was approved." } });
    });
  });
  server.headersTimeout = 5000;
  server.requestTimeout = 15_000;
  server.maxConnections = 200;
  const ticking = setInterval(() => {
    try {
      core.tick();
    } catch (error) {
      console.error(error);
    }
  }, 1000).unref();
  server.on("close", () => clearInterval(ticking));
  return server;
}

const resumePayload = (core: Engine, person: string) => {
  if (person !== core.settings.owner) throw new Refusal("owner-only", "Only the owner can do this.", 403);
  if (!core.stopped) throw new Refusal("not-stopped", "Nothing is stopped.");
  return payloads.resume(person, core.stopped.at);
};
/** `replaces` is the hash of the settings the page showed, so an old tab can't undo a newer change. */
const settingsPayload = (core: Engine, person: string, body: any) => {
  const settings = core.checkSettings(person, body?.settings);
  if (body.replaces !== hashOf(core.settings)) throw new Refusal("changed-meanwhile", "The settings changed meanwhile. Load the page again.");
  return payloads.settings(person, settings, body.replaces);
};

/** A line in the history. The text itself comes with the request's own page. A comment has no recipient, only the author of the post it goes under. */
const headOf = ({ type, channel, to, author, title }: any) => ({ type, channel, to, author, title });
const ownRow = ({ request, state, result, automatic, answers }: Entry, app: string) => ({
  href: `/r/${request.requestId}`, app, kind: request.kind, at: request.createdAt, content: headOf(request.content),
  state, result, automatic, people: answers.map(({ person }) => person),
});
const votumRow = ({ requestHash, request, state, result, decision, problem }: VotumPast) => ({
  href: `/votum/${requestHash}`, app: "Votum", votum: true, kind: request.subject?.action ?? "unknown", at: Date.parse(request.createdAt),
  content: problem ? headOf({ title: request.title || request.what || problem })
    : request.comment ? headOf({ type: "comment", channel: request.comment.channel, author: request.comment.post.author })
    : request.message ? headOf({ type: "message", ...request.message }) : headOf({ title: request.title || request.what }),
  state, asks: request.asks, result, people: decision ? [decision.person] : [],
});

/** What happened besides requests. Tokens and proofs stay out. */
const otherEvents = (core: Engine) =>
  core.history
    .filter(({ type }) => ["settings", "app-added", "app-removed", "stopped", "resumed"].includes(type))
    .slice(-200)
    .reverse()
    .map(({ seq, at, type, by, app }) => ({ seq, at, type, by, app: app?.name }));

function match(pattern: string, path: string): string | null {
  const [before, after] = pattern.split(":");
  if (after === undefined) return pattern === path ? "" : null;
  if (!path.startsWith(before) || !path.endsWith(after)) return null;
  const id = path.slice(before.length, path.length - after.length);
  return /^[\w-]{1,100}$/.test(id) ? id : null;
}

function send(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(value));
}

async function readBody(request: IncomingMessage): Promise<any> {
  if (!/^application\/json\s*(;|$)/.test(request.headers["content-type"] ?? "")) throw new Refusal("wrong-type", "Send application/json.", 415);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Refusal("too-large", "The request is too large.", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw invalid("This isn't JSON.");
  }
}
