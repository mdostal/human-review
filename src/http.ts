import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import { join } from "node:path";
import { hashOf, sha256 } from "./canonical.ts";
import { Challenges, channelRule, textOf } from "./channels.ts";
import { type App, type Channel, type Engine, type Entry, approvalsOf, approversOf, mustAccept, neededFor, payloads } from "./engine.ts";
import { Refusal, invalid } from "./errors.ts";
import { AUTOMATIC, type Change, type EventRow, PAGE_CHANNEL, PASSKEY, PRESS, type Wanted, findPast, historyPage, proofOf } from "./history.ts";
import { DAMAGED_LOG_ADVICE } from "./log.ts";
import { type Mailer, stillWaits } from "./mail.ts";
import { API_VERSION, openapi } from "./openapi.ts";
import type { Portunus, PortunusRequest } from "./portunus.ts";
import type { Push } from "./push.ts";
import { type ReachTools, reachOf } from "./reach.ts";
import { boolean, line, list, object, oneOf, optional, text } from "./validate.ts";
import type { ProofVerifier, Verifier } from "./verifier.ts";
import { SignedInPresses } from "./signedin.ts";
import { ALTERED, ALTERED_WORDS, type Votum, type VotumPast, type VotumRequest, votumMustAccept } from "./votum.ts";

export type Parts = { core: Engine; verifier: Verifier; push: Push; mailer?: Mailer; votum?: Votum; portunus?: Portunus; proofs?: ProofVerifier; origin: string; now?: () => number; proofCheckLasts?: number;
  /** Only for tests on http://localhost. Browsers send a localhost cookie to every port, so anything listening on another one could answer with it. */
  pressWithoutHttps?: boolean; presses?: SignedInPresses; reach?: ReachTools;
  /** A server that is listening already, such as the one setup ran on. The service takes over its requests. */
  server?: Server;
  /** The person who just finished setup with a passkey, so that the page is signed in already. */
  welcome?: Session & { token: string };
};
/** A signed-in browser. `provedAt` is when the person last proved who they are with a passkey. */
export type Session = { person: string; until: number; provedAt: number };

const DAY = 24 * 60 * 60 * 1000;
/** How long a sign-in with the passkey lasts. Within it, one press answers the kinds that allow that. */
export const SESSION_LASTS = 7 * DAY;
const NONCE_LASTS = 5 * 60 * 1000;
const MAX_BODY = 512 * 1024;
const MAX_WAIT_SECONDS = 60;
/** A proof check that takes longer is a failed proof, so a stuck verifier can't hold a channel. */
const PROOF_CHECK_LASTS = 30 * 1000;
const MAX_WAITS_PER_APP = 10;
const PAUSE_SECONDS = 10;
const MAX_NONCES_PER_PERSON = 20;
const MAX_STRANGERS_AT_ONCE = 6;
const WEB = join(import.meta.dirname, "../web");
const DOCS = join(import.meta.dirname, "../docs");

/** Addresses inside the page. The page itself decides what to show. */
export const PAGES = /^\/(history|settings|enrol|setup|reach|(r|votum|portunus)\/[\w-]{1,100})?$/;
export const FILES: Record<string, [string, string]> = {
  "/index.html": [join(WEB, "index.html"), "text/html"],
  "/app.js": [join(WEB, "app.js"), "text/javascript"],
  "/style.css": [join(WEB, "style.css"), "text/css"],
  "/tokens.css": [join(DOCS, "tokens.css"), "text/css"],
  "/motion.css": [join(DOCS, "motion.css"), "text/css"],
  "/sw.js": [join(WEB, "sw.js"), "text/javascript"],
  "/manifest.webmanifest": [join(WEB, "manifest.webmanifest"), "application/manifest+json"],
  "/icon.svg": [join(DOCS, "favicon.svg"), "image/svg+xml"],
  "/icon-192.png": [join(DOCS, "favicon-192x192.png"), "image/png"],
  "/apple-touch-icon.png": [join(DOCS, "apple-touch-icon.png"), "image/png"],
  ...Object.fromEntries(["next", "mono"].flatMap((name) => ["latin", "latin-ext"].map((letters) => {
    const file = `atkinson-hyperlegible-${name}-${letters}-wght-normal.woff2`;
    return [`/fonts/${file}`, [join(DOCS, "fonts", file), "font/woff2"]];
  }))),
};
export const HEADERS = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; " +
    "manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

type Call = { id: string; body: any; query: URLSearchParams; person: string; app: App; channel: Channel; response: ServerResponse; request: IncomingMessage };
type Route = { method: string; path: string; who: "anyone" | "person" | "app" | "channel"; run: (call: Call) => unknown };

export function createService({ core, verifier, push, mailer, votum, portunus, proofs, origin, now = Date.now, proofCheckLasts = PROOF_CHECK_LASTS, pressWithoutHttps = false, presses = new SignedInPresses(now), reach, server = createServer(), welcome }: Parts): Server {
  const host = new URL(origin).host;
  const secure = origin.startsWith("https:");
  // One press only where the cookie belongs to this page alone.
  const pressWorks = secure || pressWithoutHttps;
  const cookieName = cookieNameFor(origin);
  const sessions = new Map<string, Session>();
  if (welcome) sessions.set(sha256(welcome.token), { person: welcome.person, until: welcome.until, provedAt: welcome.provedAt });
  const nonces = new Map<string, { person: string; until: number }>();
  const appNonces: typeof nonces = new Map();
  const waiters = new Set<() => void>();
  const waitsOf = new Map<string, number>();
  const challenges = new Challenges(now);
  /** When each app last called, since the service started. */
  const seen = new Map<string, number>();
  const lastSeen = (app: App) => Math.max(seen.get(app.id) ?? 0, ...[...core.entries.values()].filter(({ request }) => request.app === app.id).map(({ request }) => request.createdAt)) || undefined;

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
    const { challengeId, publicKey } = await verifier.challenge({ payloadHash: hashOf(payload), person, origin });
    return { challengeId, publicKey, proofType: verifier.proofType };
  };
  const prove = async (payload: object, person: string, proof: unknown) => {
    if (typeof proof !== "object" || proof === null || Array.isArray(proof)) throw invalid("The proof is missing.");
    await verifier.verify({ payloadHash: hashOf(payload), person, proof: proof as Record<string, unknown> });
  };

  /** One press: the session proves who it is, and the Origin that it came from the page. A browser says where a call came from as well. */
  const samePage = (request: IncomingMessage) => {
    const site = request.headers["sec-fetch-site"];
    if (site !== undefined && site !== "same-origin") throw new Refusal("bad-origin", "This must come from the page itself.", 403);
    if (!pressWorks) throw new Refusal("passkey-needed", "One press works only on an https address. Use your passkey.", 422);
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
    if (entry && mailer && stillWaits(core, entry, now())) mailer.request(entry);
  };

  const view = (entry: Entry, person?: string) => {
    const { request, answers } = entry;
    const answered = answers.some((answer) => answer.person === person);
    return {
      ...entry, app: core.apps.get(request.app)?.name ?? "removed app", contentHash: hashOf(request.content),
      needed: neededFor(request, core.settings), given: approvalsOf(entry, core.settings), mustAccept: mustAccept(request), approvers: approversOf(request, core.settings),
      automaticAt: core.automaticAt(entry), needsPerson: core.needsPerson(request),
      // Someone was removed since, so the approvals it needs can't come together any more.
      stuck: entry.state === "pending" && approversOf(request, core.settings).length < neededFor(request, core.settings),
      canApprove: entry.state === "pending" && !answered && !!person && approversOf(request, core.settings).includes(person),
      canReject: entry.state === "pending" && !!person && [...request.rule.approvers, core.settings.owner].includes(person),
      // One press in this signed-in browser is enough. Otherwise the passkey is asked for.
      press: pressWorks && core.pressIsEnough(entry),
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
  /** The owner may invite anyone listed; everybody else only a new passkey of their own. */
  const inviteFor = (person: string, body: unknown) => {
    if (!verifier.invite) throw new Refusal("not-here", "The passkey check in use makes its own codes. See its guide.", 409);
    const { person: forPerson } = signIn({ person: (body as any)?.person }, "invitation");
    if (!core.settings.people.includes(forPerson)) throw new Refusal("not-listed", "The owner has to add this person first.", 403);
    if (forPerson !== person && person !== core.settings.owner) throw new Refusal("owner-only", "Only the owner can do this.", 403);
    return forPerson;
  };
  const votumAnswer = object({ choice: oneOf("approve", "reject", "abstain", "overrule"), reason: optional(text(2000)), acknowledged: optional(list(line(60), 20)) });
  const viewVotum = (item: VotumRequest) => ({ ...item, mustAccept: item.problem || item.altered ? [] : votumMustAccept(item.request), askersWords: votum!.askersWords });
  /** Why Votum couldn't be stopped, until it says itself whether it is. */
  let stopFailed: string | undefined;
  /** Votum is asked even if Human Review's own log fails. */
  const stopAll = async (by: string) => {
    stopFailed = undefined;
    let votumStop: { stopped: boolean; problem?: string } | undefined;
    challenges.clear();
    presses.clear();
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
  const checkVotum = async (requestHash: string, person: string, input: unknown, press = false) => {
    if (!votum) throw new Refusal("not-found", "Votum isn't connected.", 404);
    const answer = votumAnswer(input, "answer");
    const { request, problem, altered } = await votum.find(requestHash);
    if (problem) throw new Refusal("unknown-format", problem);
    if (request.person !== person) throw new Refusal("not-yours", "Votum asks someone else.", 403);
    // A no only keeps things as they are, so Votum takes it even here.
    if (altered && answer.choice !== "reject") throw new Refusal(ALTERED, ALTERED_WORDS);
    if (core.stopped && answer.choice !== "reject" && answer.choice !== "abstain") {
      throw new Refusal("stopped", "Everything is stopped. Resume first.");
    }
    const plainNo = request.asks === "overrule" && answer.choice === "reject";
    if (answer.choice !== "approve" && !plainNo && !answer.reason) throw new Refusal("missing-reason", "Say why.", 422);
    const missing = ["approve", "overrule"].includes(answer.choice) ? votumMustAccept(request).filter((warning) => !answer.acknowledged?.includes(warning)) : [];
    if (missing.length) throw new Refusal("warning-not-accepted", `Accept the warning first: ${missing.join(", ")}.`, 422);
    // As for Human Review's own requests: an offer, and letting through what Votum stopped, always take the passkey.
    if (press && (request.asks === "overrule" || (request.warnings ?? []).includes("offer"))) throw new Refusal("passkey-needed", "This request needs your passkey.", 422);
    return payloads.answer({ ...answer, requestHash, person });
  };
  /** Portunus checks the passkey itself, against its own list of who may answer. */
  const portunusAnswer = object({ choice: oneOf("approve", "reject"), reason: optional(text(2000)) });
  const isPortunusApprover = (item: PortunusRequest, person: string) => Array.isArray(item.request.approvers) && item.request.approvers.includes(person);
  const checkPortunus = async (requestHash: string, person: string, input: unknown) => {
    if (!portunus) throw new Refusal("not-found", "Portunus isn't connected.", 404);
    const answer = portunusAnswer(input, "answer");
    const item = await portunus.find(requestHash);
    if (!isPortunusApprover(item, person)) throw new Refusal("not-yours", "Portunus asks someone else.", 403);
    if (item.problem) throw new Refusal("unknown-format", item.problem);
    if (core.stopped && answer.choice !== "reject") throw new Refusal("stopped", "Everything is stopped. Resume first.");
    // The same payload as Votum's answers, so that Portunus checks the same hash.
    return payloads.answer({ ...answer, requestHash, person });
  };
  const split = ({ proof, ...rest }: any = {}) => ({ proof, rest });
  /** The page sends which email the person came from, if any. It isn't part of what is signed. */
  const fromEmail = ({ email, ...rest }: any = {}) => ({ email: email as string | undefined, rest });
  /** Waits until something changes, the time is up or the caller hangs up. */
  const waitWhile = async (waiter: string, until: number, response: ServerResponse, waiting: () => boolean) => {
    waitsOf.set(waiter, (waitsOf.get(waiter) ?? 0) + 1);
    response.once("close", () => waitsOf.set(waiter, waitsOf.get(waiter)! - 1));
    while (waiting() && now() < until && !response.destroyed) {
      await new Promise<void>((resolve) => {
        const wake = () => { clearTimeout(timer); waiters.delete(wake); response.off("close", wake); resolve(); };
        const timer = setTimeout(wake, Math.max(1, Math.min(until - now(), 1000)));
        waiters.add(wake);
        response.on("close", wake);
      });
    }
  };

  // ---- channels. See guide/channels.md.

  const appName = (id: string) => core.apps.get(id)?.name ?? "removed app";
  const pageUrl = (entry: Entry) => `${origin}/r/${entry.request.requestId}`;
  const notStopped = () => {
    if (core.stopped) throw new Refusal("stopped", "Everything is stopped. Only the owner can resume, on the page.");
  };
  /** Only a kind the settings name can go through a channel. The default covers kinds nobody has thought about. */
  const ruleOf = (entry: Entry, channel: Channel) => Object.hasOwn(core.settings.kinds, entry.request.kind)
    ? channelRule(entry.request.rule, core.settings.kinds[entry.request.kind], channel.name)
    : { allowed: false, proofs: [] };
  /** Those who may still answer, approve or reject, and aren't blocked on this channel. */
  const peopleFor = (entry: Entry, channel: Channel) => [...new Set([...approversOf(entry.request, core.settings), ...entry.request.rule.approvers, core.settings.owner])]
    .filter((person) => core.settings.people.includes(person) && !entry.answers.some((given) => given.person === person) && !core.isBlocked(channel.id, person));
  const carried = (channel: Channel) => core.stopped ? [] : all().filter((entry) => entry.state === "pending" && ruleOf(entry, channel).allowed);
  const forChannel = (entry: Entry, channel: Channel) => {
    const text = textOf(entry.request, appName(entry.request.app));
    return {
      requestId: entry.request.requestId, requestHash: entry.requestHash, kind: entry.request.kind, people: peopleFor(entry, channel),
      text, textHash: sha256(text), characters: text.length, fits: text.length <= channel.maxCharacters,
      mustAccept: mustAccept(entry.request), proofs: ruleOf(entry, channel).proofs, pageUrl: pageUrl(entry), automaticAt: core.automaticAt(entry),
    };
  };
  /** What a channel may carry now. `version` changes whenever anything in it does. */
  const listFor = (channel: Channel) => {
    const list = { stopped: !!core.stopped, requests: carried(channel).map((entry) => forChannel(entry, channel)) };
    return { ...list, version: sha256(JSON.stringify(list)) };
  };
  const pageOnly = (code: string, message: string, entry: Entry, status = 409) => new Refusal(code, message, status, { pageUrl: pageUrl(entry) });
  /** What has to hold for an answer through this channel, before and again after the proof. */
  const channelMay = (entry: Entry, channel: Channel, person: string) => {
    notStopped();
    const { allowed, proofs: enough } = ruleOf(entry, channel);
    if (!allowed) throw pageOnly("channel-not-allowed", `The settings don't allow ${channel.name} for ${entry.request.kind}. Answer on the page.`, entry, 403);
    if (!proofs) throw pageOnly("no-proof-check", "No check for proofs from channels is set up. Answer on the page.", entry);
    if (!enough.length) throw pageOnly("proof-not-enough", "No kind of proof is enough for this. Answer on the page.", entry, 403);
    if (core.isBlocked(channel.id, person)) throw pageOnly("blocked", "This channel is blocked for this person. Answer on the page.", entry, 403);
    return enough;
  };
  /** The first valid answer counts. Any later one is told so. */
  const firstWins = <T>(work: () => T): T => {
    try {
      return work();
    } catch (error) {
      if (error instanceof Refusal && ["not-pending", "already-answered"].includes(error.code)) {
        throw new Refusal("answered-elsewhere", `Someone answered first. This answer didn't count: ${error.message}`);
      }
      throw error;
    }
  };
  const channelAnswer = object({ requestHash: line(64), person: line(200), choice: oneOf("approve", "reject"), reason: optional(text(2000)), acknowledged: optional(list(line(60), 5)) });
  const failedProof = (channel: Channel, person: string, requestId: string, reason: string) => {
    // The owner learns of a block at once. The push itself says nothing; the page says what happened.
    if (core.proofRefused(channel.id, person, requestId, reason, true)) void push.notify([core.settings.owner]);
  };
  /** Channel and person pairs whose proof is being checked. One at a time, so many tries at once can't pass the block. */
  const checking = new Set<string>();
  /** Until when a pair waits after a check that couldn't run. Such tries aren't counted, so this keeps them from filling the log. */
  const pauses = new Map<string, number>();

  const routes: Route[] = [
    // The service is up only if it can still write its log.
    { method: "GET", path: "/health", who: "anyone", run: () => {
      if (!core.healthy) throw new Refusal("log-broken", "The log can't be trusted. Restart the service.", 503);
      return { status: "ok", stopped: !!core.stopped };
    } },

    { method: "GET", path: "/v1/openapi.json", who: "anyone", run: () => openapi },
    // So that a linked computer can check its token. The name of the owner and the settings stay out.
    { method: "GET", path: "/v1/me", who: "app", run: ({ app }) => ({ name: app.name, computer: app.computer, kinds: app.kinds }) },
    { method: "POST", path: "/v1/requests", who: "app", run: ({ app, body }) => forApp(core.ask(app, body)) },
    { method: "GET", path: "/v1/requests/:", who: "app", run: async ({ app, id, query, response }) => {
      const until = now() + Math.min(Number(query.get("wait")) || 0, MAX_WAIT_SECONDS) * 1000;
      const waits = waitsOf.get(app.id) ?? 0;
      if (until > now() && core.get(id, app).state === "pending" && waits >= MAX_WAITS_PER_APP) {
        throw new Refusal("too-many-waits", `An app can wait for ${MAX_WAITS_PER_APP} answers at once. Ask without wait instead.`, 429);
      }
      await waitWhile(app.id, until, response, () => core.get(id, app).state === "pending");
      return forApp(core.get(id, app));
    } },
    { method: "POST", path: "/v1/requests/:/use", who: "app", run: ({ app, id, body }) => core.use(app, id, body) },
    { method: "POST", path: "/v1/requests/:/result", who: "app", run: ({ app, id, body }) => forApp(core.result(app, id, body)) },
    { method: "POST", path: "/v1/stop", who: "app", run: async ({ app }) => {
      const { votumStop } = await stopAll(`app ${app.name}`);
      return { stopped: true, votum: votumStop };
    } },

    { method: "GET", path: "/v1/channel/requests", who: "channel", run: async ({ channel, query, response }) => {
      const until = now() + Math.min(Number(query.get("wait")) || 0, MAX_WAIT_SECONDS) * 1000;
      const waiter = `channel ${channel.id}`;
      // With `after`, it waits until the list differs from the one with that version. Without, while the list is empty.
      const after = query.get("after");
      const waiting = () => after ? listFor(channel).version === after : !core.stopped && !carried(channel).length;
      if (until > now() && waiting() && (waitsOf.get(waiter) ?? 0) >= MAX_WAITS_PER_APP) {
        throw new Refusal("too-many-waits", `A channel can wait ${MAX_WAITS_PER_APP} times at once.`, 429);
      }
      await waitWhile(waiter, until, response, waiting);
      return listFor(channel);
    } },
    { method: "GET", path: "/v1/channel/requests/:", who: "channel", run: ({ id, channel }) => {
      const entry = core.get(id);
      if (!ruleOf(entry, channel).allowed) throw new Refusal("not-found", "There is no such request.", 404);
      return { ...forApp(entry), stopped: !!core.stopped };
    } },
    { method: "POST", path: "/v1/channel/requests/:/challenge", who: "channel", run: ({ id, channel, body }) => {
      const { shown, ...rest } = body ?? {};
      const input = channelAnswer(rest, "challenge");
      const entry = core.get(id);
      const enough = channelMay(entry, channel, input.person);
      const { text, textHash } = forChannel(entry, channel);
      if (text.length > channel.maxCharacters) throw pageOnly("too-long", `The text is too long for ${channel.name}. Answer on the page.`, entry, 422);
      const report = optional(object({ textHash: line(64), full: boolean }))(shown, "shown");
      if (report?.full !== true || report.textHash !== textHash) throw new Refusal("not-shown", "Show the person the full, current text first.", 422);
      const { person, ...given } = input;
      const answer = firstWins(() => core.checkAnswer(id, person, given));
      const { payload } = challenges.make({ requestId: id, channelId: channel.id, person: input.person, payload: { ...answer, channel: channel.name } });
      const signed = payloads.channelAnswer(payload);
      return { nonce: payload.nonce, expiresAt: payload.expiresAt, payload: signed, payloadHash: hashOf(signed), proofs: enough };
    } },
    { method: "POST", path: "/v1/channel/requests/:/answer", who: "channel", run: async ({ id, channel, body }) => {
      const { proof, rest } = split(body);
      const input = object({ nonce: line(64), requestHash: line(64), choice: oneOf("approve", "reject") })(rest, "answer");
      notStopped();
      // Before the challenge is used up, so the channel can send the same answer again once the check ends.
      const busy = challenges.personOf(input.nonce, channel.id);
      if (busy !== undefined && checking.has(`${channel.id}\n${busy}`)) throw new Refusal("busy", "A proof for this person is being checked on this channel. Wait for its answer, then send this again.", 429);
      if (busy !== undefined && (pauses.get(`${channel.id}\n${busy}`) ?? 0) > now()) {
        throw new Refusal("verifier-unavailable", `The check can't run right now. Send this again in ${PAUSE_SECONDS} seconds, or answer on the page.`, 503, { retryAfterSeconds: PAUSE_SECONDS });
      }
      const made = challenges.take(input.nonce, channel.id, id, core.lastStoppedAt);
      if (input.requestHash !== made.payload.requestHash || input.choice !== made.payload.choice) {
        throw new Refusal("changed", "This isn't the answer the challenge was for. Ask for a new one.", 422);
      }
      const { person } = made;
      const entry = core.get(id);
      channelMay(entry, channel, person);
      const answer = { requestHash: made.payload.requestHash, choice: made.payload.choice, reason: made.payload.reason, acknowledged: made.payload.acknowledged };
      firstWins(() => core.checkAnswer(id, person, answer));
      if (typeof proof !== "object" || proof === null || Array.isArray(proof)) throw invalid("The proof is missing.");
      const signed = payloads.channelAnswer(made.payload);
      const key = `${channel.id}\n${person}`;
      checking.add(key);
      try {
        // The try counts before the check. Whatever the check says, nothing else runs for this pair meanwhile.
        core.proofTried(channel.id, person, id);
        let checked: { method: string; checkedBy: string };
        try {
          let timer: NodeJS.Timeout | undefined;
          const late = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Refusal("proof-refused", "The proof check took too long.", 422)), proofCheckLasts);
            timer.unref();
          });
          try {
            checked = await Promise.race([proofs!.verify({ payloadHash: hashOf(signed), person, channel: channel.name, proof }), late]);
          } finally {
            clearTimeout(timer);
          }
        } catch (error) {
          if (error instanceof Refusal && error.extra?.checked === false) {
            pauses.set(key, now() + PAUSE_SECONDS * 1000);
            core.proofNotChecked(channel.id, person, id);
          } else failedProof(channel, person, id, error instanceof Refusal ? error.message : "The proof check failed.");
          throw error;
        }
        try {
          // Everything is checked again: the settings, a stop or another answer may have come meanwhile.
          const enough = channelMay(core.get(id), channel, person);
          if (core.lastStoppedAt >= made.madeAt) throw new Refusal("stopped", "Everything was stopped meanwhile. Nothing was recorded.");
          if (!enough.includes(checked.method)) throw pageOnly("proof-not-enough", `A ${checked.method} proof isn't enough for this. Answer on the page.`, entry, 403);
          const via = { channel: channel.name, channelId: channel.id, ...checked, proofHash: sha256(JSON.stringify(proof)) };
          const after = firstWins(() => core.answer(id, person, answer, undefined, via));
          return { recorded: true, state: after.state };
        } catch (error) {
          // A proof the settings don't accept here proves nothing, so it doesn't reset the count.
          if (core.healthy && !(error instanceof Refusal && error.code === "proof-not-enough")) core.proofPassed(channel.id, person, id);
          throw error;
        }
      } finally {
        checking.delete(key);
      }
    } },
    { method: "POST", path: "/v1/channel/stop", who: "channel", run: async ({ channel }) => {
      const { votumStop } = await stopAll(`channel ${channel.name}`);
      return { stopped: true, votum: votumStop };
    } },

    { method: "GET", path: "/api/me", who: "anyone", run: ({ request }) => {
      const person = personOf(request);
      return person
        ? { person, owner: person === core.settings.owner, logBroken: !core.healthy, ...stops(unknownStop()), pushKey: push.publicKey, push: push.has(person), votum: !!votum, portunus: !!portunus, mail: mailer?.statusOf(person) ?? null }
        : { person: null, passkeys: verifier.invite ? "built-in" : "other" };
    } },
    { method: "POST", path: "/api/enrol/begin", who: "anyone", run: ({ body }) => {
      const input = object({ person: line(200), code: line(100) })(body, "enrolment");
      if (!core.settings.people.includes(input.person)) throw new Refusal("not-listed", "The owner has to add this person first.", 403);
      return asStranger(() => verifier.registerBegin({ ...input, origin }));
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
      sessions.set(sha256(token), { person, until: now() + SESSION_LASTS, provedAt: now() });
      setCookie(response, token, SESSION_LASTS / 1000);
      return { person };
    } },
    { method: "POST", path: "/api/sample/challenge", who: "person", run: async ({ person }) => {
      const nonce = newNonce(person, appNonces);
      return { nonce, ...await challengeFor(payloads.sample(person, nonce), person) };
    } },
    { method: "POST", path: "/api/sample", who: "person", run: async ({ person, body }) => {
      await prove(payloads.sample(person, takeNonce(String(body?.nonce), person, appNonces)), person, body?.proof);
      return { approved: true };
    } },
    { method: "POST", path: "/api/sign-out", who: "anyone", run: ({ request, response }) => {
      sessions.delete(sha256(cookieOf(request) ?? ""));
      setCookie(response, "", 0);
      return {};
    } },
    { method: "POST", path: "/api/sign-out/everywhere", who: "person", run: ({ person, response }) => {
      for (const [hash, session] of sessions) if (session.person === person) sessions.delete(hash);
      setCookie(response, "", 0);
      core.signedOutEverywhere(person);
      return {};
    } },

    { method: "GET", path: "/api/queue", who: "person", run: async ({ person }) => {
      const waiting = all().filter((entry) => entry.state === "pending").map((entry) => view(entry, person));
      // The soonest deadline first, then the oldest.
      waiting.sort((a, b) => (a.automaticAt ?? Infinity) - (b.automaticAt ?? Infinity) || a.request.createdAt - b.request.createdAt);
      const [state, fromVotum, fromPortunus] = await Promise.all([askStops(), votum ? votum.list().then(
        (requests) => ({ requests: requests.filter(({ request }) => request.person === person).map(viewVotum) }),
        (error) => ({ requests: [], problem: error.message }),
      ) : { requests: [] }, portunus ? portunus.list().then(
        (requests) => ({ requests: requests.filter((item) => isPortunusApprover(item, person)) }),
        (error) => ({ requests: [], problem: error.message }),
      ) : { requests: [] }]);
      // For the first steps on the empty page. Votum holds its own requests, so they don't count here.
      const setup = { push: push.has(person), apps: core.apps.size > 0, asked: person === core.settings.owner ? core.entries.size > 0 : [...core.entries.values()].some(({ request }) => approversOf(request, core.settings).includes(person)) };
      return { ...state, waiting, votum: fromVotum, portunus: fromPortunus, setup };
    } },
    { method: "GET", path: "/api/stops", who: "person", run: askStops },
    { method: "GET", path: "/api/requests/:", who: "person", run: ({ id, person }) => view(core.get(id), person) },
    { method: "POST", path: "/api/requests/:/challenge", who: "person", run: ({ id, person, body }) => challengeFor(core.checkAnswer(id, person, fromEmail(body).rest), person) },
    { method: "POST", path: "/api/requests/:/answer", who: "person", run: async ({ id, person, body, request }) => {
      const { email, rest: answer } = fromEmail(body);
      const { proof, rest } = split(answer);
      if (proof === undefined) {
        samePage(request);
        return view(core.pressAnswer(id, person, rest, email), person);
      }
      await prove(core.checkAnswer(id, person, rest), person, proof);
      return view(core.answer(id, person, rest, proof, undefined, verifier.proofType, email), person);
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
    { method: "POST", path: "/api/votum/:/answer", who: "person", run: async ({ id, person, body, request }) => {
      const { proof, rest } = split(body);
      // One press: Votum checks it once with human-review verify, and accepts it only for the kinds its policy allows.
      if (proof === undefined) samePage(request);
      const decision = await checkVotum(id, person, rest, proof === undefined);
      await votum!.decide({ ...decision, proof: proof ?? presses.issue(hashOf(decision), person) });
      return { recorded: true };
    } },

    { method: "GET", path: "/api/portunus/:", who: "person", run: async ({ id, person }) => {
      const item = portunus && await portunus.find(id);
      if (!item || !isPortunusApprover(item, person)) throw new Refusal("not-found", "Portunus no longer waits for this answer.", 404);
      return item;
    } },
    { method: "POST", path: "/api/portunus/:/challenge", who: "person", run: async ({ id, person, body }) => portunus!.challenge(hashOf(await checkPortunus(id, person, body)), person) },
    { method: "POST", path: "/api/portunus/:/answer", who: "person", run: async ({ id, person, body }) => {
      const { proof, rest } = split(body);
      if (typeof proof !== "object" || proof === null || Array.isArray(proof)) throw invalid("The proof is missing.");
      const { choice, reason } = await checkPortunus(id, person, rest);
      await portunus!.decide({ requestHash: id, choice, reason, person, proof });
      return { recorded: true };
    } },

    { method: "GET", path: "/api/history", who: "person", run: async ({ person, query }) => {
      const word = (name: string) => (query.get(name) ?? "").slice(0, 200) || undefined;
      const time = (name: string) => {
        const value = query.get(name);
        if (!value) return undefined;
        if (!/^\d{1,15}$/.test(value)) throw invalid(`${name} must be a time in milliseconds.`);
        return Number(value);
      };
      const wanted: Wanted = {
        search: word("search") ?? "", state: word("state") ?? "", before: query.get("before"),
        person: word("person"), channel: word("channel"), proof: word("proof"), app: word("app"), kind: word("kind"),
        from: time("from"), to: time("to"), neverUsed: query.get("neverUsed") === "1", events: query.get("events") === "1",
      };
      const appName = (id: string) => core.apps.get(id)?.name ?? "removed app";
      const timeline = eventRows(core);
      const { rows, problem, votumStoppedAt, next } = await historyPage(all(), votum, person, core.settings.owner, wanted, appName, timeline);
      return {
        rows: rows.map((row) => "own" in row ? ownRow(row.own, appName(row.own.request.app)) : "votum" in row ? votumRow(row.votum) : { event: row.event }),
        problem, votumStoppedAt, next,
        ...!wanted.before && { events: timeline.slice(-200).reverse(), options: filterOptions(core, !!votum, timeline) },
      };
    } },
    // Anyone who signs in may see whether the log is intact. Only the owner may take a copy: it holds every text.
    { method: "GET", path: "/api/log", who: "person", run: () => {
      const check = core.checkLog();
      return { ...check, healthy: core.healthy, ...check.broken && { advice: DAMAGED_LOG_ADVICE } };
    } },
    { method: "GET", path: "/api/log/export", who: "person", run: ({ person, response }) => {
      if (person !== core.settings.owner) throw new Refusal("owner-only", "Only the owner can do this.", 403);
      const data = readFileSync(core.logFile);
      const day = new Date(now()).toISOString().slice(0, 10);
      response.writeHead(200, {
        "Content-Type": "application/jsonl; charset=utf-8", "Cache-Control": "no-store",
        "Content-Disposition": `attachment; filename="human-review-log-${day}.jsonl"`,
      });
      response.end(data);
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
      settings: core.settings, hash: hashOf(core.settings), apps: [...core.apps.values()].filter((app) => app.computer === undefined).map(({ id, name, kinds }) => ({ id, name, kinds })),
      channels: [...core.channels.values()].map(({ id, name, maxCharacters }) => ({
        id, name, maxCharacters, blocked: core.settings.people.filter((person) => core.isBlocked(id, person)),
      })),
      proofCheck: !!proofs,
    }) },
    // The address in use, who can open it, and the other computers whose agents ask here.
    { method: "GET", path: "/api/devices", who: "person", run: async () => ({
      origin, reach: await reachOf(origin, reach),
      computers: [...core.apps.values()].filter((app) => app.computer !== undefined)
        .map((app) => ({ id: app.id, name: app.name, computer: app.computer, kinds: app.kinds, lastSeenAt: lastSeen(app) })),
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
      return { nonce, ...await challengeFor(payloads.app(person, app.name, app.kinds, nonce, app.computer), person) };
    } },
    { method: "POST", path: "/api/apps", who: "person", run: async ({ person, body }) => {
      const app = core.checkApp(person, body?.app);
      const nonce = takeNonce(String(body?.nonce), person, appNonces);
      await prove(payloads.app(person, app.name, app.kinds, nonce, app.computer), person, body?.proof);
      return core.addApp(person, app, body.proof);
    } },
    { method: "POST", path: "/api/apps/:/remove/challenge", who: "person", run: ({ id, person }) => challengeFor(core.checkRemoveApp(person, id), person) },
    { method: "POST", path: "/api/apps/:/remove", who: "person", run: async ({ id, person, body }) => {
      await prove(core.checkRemoveApp(person, id), person, body?.proof);
      core.removeApp(person, id, body.proof);
      return {};
    } },

    { method: "GET", path: "/api/passkeys", who: "person", run: ({ person }) => ({
      passkeys: verifier.list?.(person === core.settings.owner ? undefined : person) ?? null,
    }) },
    { method: "POST", path: "/api/passkeys/invite/challenge", who: "person", run: async ({ person, body }) => {
      const forPerson = inviteFor(person, body);
      const nonce = newNonce(person, appNonces);
      return { nonce, ...await challengeFor(payloads.invite(person, forPerson, origin, nonce), person) };
    } },
    { method: "POST", path: "/api/passkeys/invite", who: "person", run: async ({ person, body }) => {
      const forPerson = inviteFor(person, body);
      const nonce = takeNonce(String(body?.nonce), person, appNonces);
      await prove(payloads.invite(person, forPerson, origin, nonce), person, body?.proof);
      // The code goes back only in this answer, in the part after # that the browser never sends on.
      const code = verifier.invite!(forPerson, origin);
      return { link: `${origin}/enrol#${new URLSearchParams({ person: forPerson, code })}`, forPerson, minutes: 10 };
    } },

    { method: "POST", path: "/api/channels/challenge", who: "person", run: async ({ person, body }) => {
      const channel = core.checkChannel(person, body?.channel);
      const nonce = newNonce(person, appNonces);
      return { nonce, ...await challengeFor(payloads.channel(person, channel.name, channel.maxCharacters, nonce), person) };
    } },
    { method: "POST", path: "/api/channels", who: "person", run: async ({ person, body }) => {
      const channel = core.checkChannel(person, body?.channel);
      const nonce = takeNonce(String(body?.nonce), person, appNonces);
      await prove(payloads.channel(person, channel.name, channel.maxCharacters, nonce), person, body?.proof);
      return core.addChannel(person, channel, body.proof);
    } },
    { method: "POST", path: "/api/channels/:/remove/challenge", who: "person", run: ({ id, person }) => challengeFor(core.checkRemoveChannel(person, id), person) },
    { method: "POST", path: "/api/channels/:/remove", who: "person", run: async ({ id, person, body }) => {
      await prove(core.checkRemoveChannel(person, id), person, body?.proof);
      core.removeChannel(person, id, body.proof);
      return {};
    } },
    { method: "POST", path: "/api/channels/:/unblock/challenge", who: "person", run: ({ id, person, body }) => challengeFor(core.checkUnblock(person, id, String(body?.person)), person) },
    { method: "POST", path: "/api/channels/:/unblock", who: "person", run: async ({ id, person, body }) => {
      await prove(core.checkUnblock(person, id, String(body?.person)), person, body?.proof);
      core.unblock(person, id, String(body.person), body.proof);
      return {};
    } },

    { method: "POST", path: "/api/push", who: "person", run: ({ person, body }) => { push.subscribe(person, body?.endpoint); return {}; } },
    { method: "POST", path: "/api/push/test", who: "person", run: async ({ person }) => ({ delivered: await push.notify([person]) }) },
    { method: "POST", path: "/api/mail/test", who: "person", run: ({ person }) => {
      if (!mailer) throw new Refusal("no-mail", "No mail sender is set up. See the guide.", 409);
      return mailer.test(person);
    } },
  ];

  const cookieOf = (request: IncomingMessage) =>
    request.headers.cookie?.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${cookieName}=`))?.slice(cookieName.length + 1);
  const setCookie = (response: ServerResponse, value: string, seconds: number) => setSessionCookie(response, origin, value, seconds);
  const personOf = (request: IncomingMessage): string | null => {
    const session = sessions.get(sha256(cookieOf(request) ?? ""));
    return session && session.until > now() && core.settings.people.includes(session.person) ? session.person : null;
  };

  async function answer(request: IncomingMessage, response: ServerResponse) {
    const path = request.url ?? "/";
    if (!path.startsWith("/") || path.startsWith("//")) throw invalid("This address isn't valid.");
    const url = new URL(path, origin);
    const forApps = url.pathname.startsWith("/v1/") || url.pathname === "/health";
    if (forApps) response.setHeader("Human-Review-API", API_VERSION);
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
    let channel: Channel | undefined;
    let person: string | null = null;
    if (route.who === "app") {
      app = core.appByToken(/^Bearer (hr_[\w-]{43})$/.exec(request.headers.authorization ?? "")?.[1] ?? "");
      if (!app) throw new Refusal("unauthorized", "The token isn't valid.", 401);
      seen.set(app.id, now());
    }
    // A channel's token works only for a channel, and an app's only for an app.
    if (route.who === "channel") {
      channel = core.channelByToken(/^Bearer (hrc_[\w-]{43})$/.exec(request.headers.authorization ?? "")?.[1] ?? "");
      if (!channel) throw new Refusal("unauthorized", "The token isn't valid.", 401);
    }
    if (route.who === "person") {
      person = personOf(request);
      if (!person) throw new Refusal("signed-out", "Sign in first.", 401);
    }
    const body = writes ? await readBody(request) : undefined;
    const result = await route.run({ id: found.id!, body, query: url.searchParams, person: person!, app: app!, channel: channel!, request, response });
    // A route that sends a file has answered already.
    if (!response.headersSent) send(response, route.path === "/v1/requests" ? 201 : 200, result);
  }

  server.on("request", (request, response) => {
    for (const [name, value] of Object.entries(HEADERS)) response.setHeader(name, value);
    answer(request, response).catch((error) => {
      if (response.headersSent) return response.destroy();
      if (error instanceof Refusal) return send(response, error.status, { error: { ...error.extra, code: error.code, message: error.message } });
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
const ownRow = ({ request, state, result, automatic, automaticRule, answers, usedBy, usedAt, cancelReason }: Entry, app: string) => ({
  href: `/r/${request.requestId}`, app, kind: request.kind, at: request.createdAt, content: headOf(request.content),
  state, result, automatic, automaticRule, usedBy, usedAt, cancelReason, people: answers.map(({ person }) => person),
  answers: answers.map(howAnswered),
});
/** How an answer came in, in words the page writes out. An answer from before this was kept came on the page, with a passkey. */
export const howAnswered = ({ person, choice, via, checkedBy, press, email, at }: Entry["answers"][number]) => ({
  person, choice, at, channel: via?.channel ?? PAGE_CHANNEL, proof: proofOf({ via, press }), checkedBy: via?.checkedBy ?? checkedBy, ...email && { email: true },
});
const votumRow = ({ requestHash, request, state, result, decision, problem, altered }: VotumPast) => ({
  href: `/votum/${requestHash}`, app: "Votum", votum: true, kind: request.subject?.action ?? "unknown", at: Date.parse(request.createdAt),
  content: problem ? headOf({ title: request.title || request.what || problem })
    : request.comment ? headOf({ type: "comment", channel: request.comment.channel, author: request.comment.post.author })
    : request.message ? headOf({ type: "message", ...request.message }) : headOf({ title: request.title || request.what }),
  state, asks: request.asks, result, people: decision ? [decision.person] : [], ...altered && { altered },
  answers: decision ? [{ person: decision.person, choice: decision.choice, at: decision.at, channel: PAGE_CHANNEL, proof: PASSKEY }] : [],
});

const EVENTS = ["settings", "address", "app-added", "app-removed", "stopped", "resumed", "channel-added", "channel-removed", "channel-blocked", "channel-unblocked", "signed-out-everywhere", "mail-sent", "mail-failed"];
/** What happened besides requests, oldest first. A settings change says what changed. Tokens and proofs stay out. */
const eventRows = (core: Engine): EventRow[] => {
  const channels = new Map<string, string>();
  const apps = new Map<string, string>();
  const computers = new Set<string>();
  let settings: unknown = core.first;
  const rows: EventRow[] = [];
  for (const event of core.history) {
    if (event.type === "channel-added") channels.set(event.channel.id, event.channel.name);
    if (event.type === "app-added") apps.set(event.app.id, event.app.name);
    if (event.type === "app-added" && event.app.computer !== undefined) computers.add(event.app.id);
    if (!EVENTS.includes(event.type)) continue;
    const { seq, at, type, by, app, appId, channel, channelId, person } = event;
    // A linked computer is an app underneath, but the history calls it what the page does.
    const computer = computers.has(app?.id ?? appId);
    const row: EventRow = { seq, at, type: computer ? type.replace("app-", "computer-") : type, by, app: app?.name ?? apps.get(appId), channel: channel?.name ?? channels.get(channelId), person };
    if (type === "address") row.changes = [{ what: "address", before: event.before, after: event.origin }];
    if (type === "settings") {
      row.changes = changesOf(settings, event.settings);
      settings = event.settings;
    }
    // Which requests an email held, and why it wasn't sent. The address and the sender's key are never in the log.
    if (type === "mail-sent" || type === "mail-failed") {
      row.requests = event.requests.length + (event.votum?.length ?? 0) + (event.portunus?.length ?? 0);
      if (event.problem) row.problem = event.problem;
    }
    rows.push(row);
  }
  return rows;
};

/** Each value that differs, by its path. A list is written out as one value. */
export function changesOf(before: unknown, after: unknown, path: string[] = []): Change[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
  if ((isObject(before) || before === undefined) && (isObject(after) || after === undefined) && (isObject(before) || isObject(after))) {
    const a = (before ?? {}) as Record<string, unknown>;
    const b = (after ?? {}) as Record<string, unknown>;
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().flatMap((key) => changesOf(a[key], b[key], [...path, key]));
  }
  const show = (value: unknown) => value === undefined ? undefined
    : Array.isArray(value) && value.every((part) => typeof part === "string") ? value.join(", ") || "none"
    : typeof value === "string" ? value : JSON.stringify(value);
  return [{ what: path.join(" › "), before: show(before), after: show(after) }];
}

/** The values each filter can take, from what the log holds. */
const filterOptions = (core: Engine, votum: boolean, timeline: EventRow[]) => {
  const entries = [...core.entries.values()];
  const answers = entries.flatMap(({ answers }) => answers);
  const sorted = (values: Iterable<string | undefined>) => [...new Set(values)].filter((value): value is string => !!value).sort();
  return {
    people: sorted([...core.settings.people, ...answers.map(({ person }) => person)]),
    channels: [PAGE_CHANNEL, ...sorted([...timeline.map(({ channel }) => channel), ...answers.map(({ via }) => via?.channel)]).filter((name) => name !== PAGE_CHANNEL)],
    proofs: [PASSKEY, PRESS, ...sorted(answers.map(({ via }) => via?.method)).filter((name) => name !== PASSKEY && name !== PRESS), AUTOMATIC],
    apps: sorted([...timeline.map(({ app }) => app), ...entries.map(({ usedBy }) => usedBy), ...core.apps.values().map(({ name }) => name), votum ? "Votum" : undefined]),
    kinds: sorted(entries.map(({ request }) => request.kind)),
  };
};

function match(pattern: string, path: string): string | null {
  const [before, after] = pattern.split(":");
  if (after === undefined) return pattern === path ? "" : null;
  if (!path.startsWith(before) || !path.endsWith(after)) return null;
  const id = path.slice(before.length, path.length - after.length);
  return /^[\w-]{1,100}$/.test(id) ? id : null;
}

const cookieNameFor = (origin: string) => origin.startsWith("https:") ? "__Host-human-review" : "human-review";
export const setSessionCookie = (response: ServerResponse, origin: string, value: string, seconds: number) =>
  response.setHeader("Set-Cookie", `${cookieNameFor(origin)}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${origin.startsWith("https:") ? "; Secure" : ""}`);

export function send(response: ServerResponse, status: number, value: unknown) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(value));
}

export async function readBody(request: IncomingMessage): Promise<any> {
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
