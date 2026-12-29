import { randomBytes, randomUUID } from "node:crypto";
import { hashOf, sha256 } from "./canonical.ts";
import { type Ask, type Content, type Warning, mayHoldAmount, parseContent, parseRequest, refusePlaceholders, warningsFor } from "./content.ts";
import { Refusal, invalid } from "./errors.ts";
import type { Log, LogCheck, LogEvent } from "./log.ts";
import { DEFAULT_KIND, type Rule, type Settings, firstSettings, kindName, parseSettings, pressIsEnough, ruleFor } from "./settings.ts";
import { integer, line, list, object, oneOf, optional, text } from "./validate.ts";

/** What the person signs. It never changes after it is made. */
export type Request = Ask & {
  format: "human-review.request/1";
  requestId: string;
  app: string;
  /** The linked computer the app runs on, by the name it had then. */
  computer?: string;
  warnings: Warning[];
  rule: Rule;
  replaces?: string;
  editedBy?: string;
  createdAt: number;
};
/** How an answer came in. Missing: with a passkey on the page. */
export type Via = { channel: string; channelId: string; method: string; checkedBy: string; proofHash: string };
/**
 * `checkedBy` is the check that took a passkey on the page. Answers from before it was kept have neither.
 * `press`: one press in a browser signed in with the passkey, without a fresh touch. `email`: the email the person came from.
 */
export type Answer = { person: string; choice: "approve" | "reject"; reason?: string; acknowledged?: Warning[]; via?: Via; checkedBy?: string; press?: true; email?: string; at: number };
/** An email about waiting requests: Human Review's own, Votum's and Portunus's. */
export type Mail = { mailId: string; person: string; requests: string[]; votum?: string[]; portunus?: string[]; at: number };
export type State = "pending" | "approved" | "denied" | "expired" | "cancelled" | "replaced" | "used";
export type Entry = {
  request: Request;
  requestHash: string;
  state: State;
  answers: Answer[];
  /** Set when a setting decided, not a person. */
  automatic?: "approve" | "deny";
  /** Which setting decided, and after how long. Missing in logs from before it was kept. */
  automaticRule?: { setting: string; afterSeconds: number };
  decidedAt?: number;
  expiresAt?: number;
  replacedBy?: string;
  /** When it expired, was cancelled or was replaced. */
  endedAt?: number;
  cancelReason?: string;
  usedAt?: number;
  /** The app that used the approval, by the name it had then. */
  usedBy?: string;
  result?: { outcome: "sent" | "failed" | "unknown"; note?: string; app?: string; at: number };
};
/** `computer` is set for another computer linked to this Human Review. Its agents ask with this token. */
export type App = { id: string; name: string; kinds: string[]; tokenHash: string; computer?: string };
/** Carries requests to a person and their answers back. It can never approve by itself. */
export type Channel = { id: string; name: string; maxCharacters: number; tokenHash: string };

/** Payloads a person signs. Each purpose has its own shape, so a signature for one is worthless for another. */
export const payloads = {
  // Without accepted warnings this is exactly Votum's payload.
  answer: (p: { requestHash: string; choice: string; reason?: string; person: string; acknowledged?: string[] }) => ({
    requestHash: p.requestHash, choice: p.choice, reason: p.reason, person: p.person,
    acknowledged: p.acknowledged?.length ? [...p.acknowledged].sort() : undefined,
  }),
  signIn: (person: string, nonce: string) => ({ purpose: "human-review.sign-in/1", person, nonce }),
  /** The practice approval at the end of setup. Nothing is sent and nothing goes into the log. */
  sample: (person: string, nonce: string) => ({ purpose: "human-review.sample/1", person, nonce }),
  settings: (person: string, settings: Settings, replaces: string) => ({ purpose: "human-review.settings/1", person, settings, replaces }),
  app: (person: string, name: string, kinds: string[], nonce: string, computer?: string) => ({ purpose: "human-review.app/1", person, name, kinds, nonce, computer }),
  removeApp: (person: string, appId: string) => ({ purpose: "human-review.remove-app/1", person, appId }),
  resume: (person: string, stoppedAt: number) => ({ purpose: "human-review.resume/1", person, stoppedAt }),
  channel: (person: string, name: string, maxCharacters: number, nonce: string) => ({ purpose: "human-review.channel/1", person, name, maxCharacters, nonce }),
  removeChannel: (person: string, channelId: string) => ({ purpose: "human-review.remove-channel/1", person, channelId }),
  /** A one-time code for a new passkey of `forPerson` at `origin`. Only the built-in passkey check makes these. */
  invite: (person: string, forPerson: string, origin: string, nonce: string) => ({ purpose: "human-review.invite/1", person, forPerson, origin, nonce }),
  unblock: (person: string, channelId: string, blocked: string) => ({ purpose: "human-review.unblock/1", person, channelId, blocked }),
  /** What the verifier proves for an answer through a channel. Votum's answer, plus where and until when. */
  channelAnswer: (p: { requestHash: string; choice: string; reason?: string; person: string; acknowledged?: string[]; channel: string; nonce: string; expiresAt: number }) => ({
    purpose: "human-review.channel-answer/1", ...payloads.answer(p), channel: p.channel, nonce: p.nonce, expiresAt: p.expiresAt,
  }),
};

/** The warnings a person has to accept separately before they can approve. */
export const mustAccept = (request: Request): Warning[] =>
  request.warnings.filter((warning) => warning !== "offer" && warning !== "hidden-characters");

const isOffer = ({ warnings }: Request) => warnings.includes("offer");

/** Who may approve. For an offer the setting's rule holds and the owner has to approve as well, so nobody gets around an approver by calling something an offer. */
export const approversOf = (request: Request, settings: Settings): string[] => {
  const approvers = request.rule.approvers.filter((p) => settings.people.includes(p));
  if (!isOffer(request)) return approvers;
  return neededFor(request, settings) === 1 ? [settings.owner] : [...new Set([settings.owner, ...approvers])];
};

const parseAppInput = object<{ name: string; kinds: string[]; computer?: string }>({
  name: line(60),
  kinds: list((value, name) => kindName(value, name), 50, 1),
  computer: optional(line(60)),
});
const parseChannelInput = object<{ name: string; maxCharacters: number }>({ name: line(60), maxCharacters: integer(100, 1_000_000) });
const parseResult = object({ outcome: oneOf("sent", "failed", "unknown"), note: optional(text(1000)) });

const MAX_PENDING_PER_APP = 200;
const MAX_PENDING_TEXT_PER_APP = 4 * 1024 * 1024;
const MAX_ASKS_PER_HOUR = 300;
/** The service looks every second. A longer gap means the machine slept. */
const LONGEST_GAP = 30_000;
const NO_CONVERSATION = "none";
/** Failed proofs in a row before a channel is blocked for a person. */
export const MAX_FAILED_PROOFS = 5;
const pair = (channelId: string, person: string) => `${channelId}\n${person}`;

/** Every rule about requests. It holds the state in memory; the log is the only thing it writes. */
export class Engine {
  settings: Settings;
  /** The settings before the owner first changed them. */
  readonly first: Settings;
  stopped: { at: number; by: string } | null = null;
  readonly entries = new Map<string, Entry>();
  readonly apps = new Map<string, App>();
  readonly channels = new Map<string, Channel>();
  /** Failed proofs in a row, per channel and person. */
  readonly failedProofs = new Map<string, number>();
  readonly blocked = new Set<string>();
  /** Names of removed channels. The settings may still allow one, and a new channel mustn't inherit that. */
  readonly removedChannels = new Set<string>();
  /** When everything was last stopped. A challenge from before that is worth nothing. */
  lastStoppedAt = 0;
  /** Emails that went out, by their id. */
  readonly mails = new Map<string, Mail>();
  /** What was emailed to whom: person, a newline, and the request, or "votum:" or "portunus:" and theirs. */
  readonly mailed = new Set<string>();
  /** The last email that couldn't be sent, per person. A sent one clears it. */
  readonly mailProblems = new Map<string, { problem: string; at: number; requests: string[] }>();
  onChange: (entry: Entry | null) => void = () => {};
  #log: Log;
  #now: () => number;
  #events: LogEvent[] = [];

  constructor(log: Log, owner: string, now: () => number = Date.now) {
    this.#log = log;
    this.#now = now;
    // A new log says so in its first entry. An older one started when every answer took a passkey, and keeps that until the owner changes it.
    const fresh = !log.events.length || !!log.events[0].pressDefaults;
    this.first = firstSettings(owner, fresh);
    this.settings = this.first;
    for (const event of log.events) this.#apply(event);
    if (this.settings.owner !== owner) {
      throw new Error(`The log belongs to ${this.settings.owner}, but the config names ${owner} as the owner.`);
    }
    this.#look();
    this.#write("started", fresh && !log.events.length ? { pressDefaults: true } : {});
  }

  get healthy() {
    return this.#log.isHealthy(this.#now());
  }

  /** Reads the log file again if it was touched or not read for a day. Damage stops all writing, so nothing more is approved or used. */
  checkLog(): LogCheck {
    return this.#log.status(this.#now());
  }

  get logFile(): string {
    return this.#log.path;
  }

  get history(): readonly LogEvent[] {
    return this.#events;
  }

  // ---- for apps

  appByToken(token: string): App | undefined {
    const hash = sha256(token);
    return [...this.apps.values()].find((app) => app.tokenHash === hash);
  }

  ask(app: App, input: unknown): Entry {
    const ask = parseRequest(input);
    ask.kind = kindName(ask.kind);
    if (!app.kinds.includes(ask.kind)) throw new Refusal("kind-not-allowed", `${app.name} may not ask for ${ask.kind}.`, 403);
    if (ask.key !== undefined) {
      const asked = [...this.entries.values()].find((e) => e.request.app === app.id && e.request.key === ask.key);
      if (asked) {
        if (hashOf(asked.request.content) !== hashOf(ask.content)) throw new Refusal("key-reused", "This key was used for other content.");
        return this.current(asked);
      }
    }
    const waiting = [...this.entries.values()].filter((e) => e.request.app === app.id && this.current(e).state === "pending");
    if (waiting.length >= MAX_PENDING_PER_APP) throw new Refusal("too-many-waiting", "Too many requests are already waiting.", 429);
    const size = (value: unknown) => JSON.stringify(value).length;
    if (waiting.reduce((sum, e) => sum + size(e.request), size(ask)) > MAX_PENDING_TEXT_PER_APP) throw new Refusal("too-many-waiting", "The waiting requests hold too much text.", 429);
    const since = this.#now() - 60 * 60 * 1000;
    if ([...this.entries.values()].filter((e) => e.request.app === app.id && e.request.createdAt > since).length >= MAX_ASKS_PER_HOUR) {
      throw new Refusal("too-many", `An app can ask ${MAX_ASKS_PER_HOUR} times an hour.`, 429);
    }
    return this.#open({ ...ask, app: app.id, computer: app.computer });
  }

  get(id: string, app?: App): Entry {
    const entry = this.entries.get(id);
    if (!entry || (app && entry.request.app !== app.id)) throw new Refusal("not-found", "There is no such request.", 404);
    return this.current(entry);
  }

  /** Gives permission for one send. The app must send exactly the returned content. */
  use(app: App, id: string, input: unknown): { content: Content; requestHash: string } {
    const { requestHash, threadState } = object({ requestHash: line(64), threadState: optional(line(200)) })(input, "use");
    const entry = this.get(id, app);
    if (this.stopped) throw new Refusal("stopped", "Everything is stopped.");
    if (entry.state !== "approved") throw new Refusal(`not-approved`, `The request is ${entry.state}.`);
    if (requestHash !== entry.requestHash) throw new Refusal("hash-mismatch", "This is not what was approved.");
    const { content, thread } = entry.request;
    const before = content.type === "message" ? thread?.state ?? NO_CONVERSATION : undefined;
    if (before !== undefined && threadState === undefined) {
      throw invalid(`Read the conversation again and send its threadState, or "${NO_CONVERSATION}" if there still is none.`);
    }
    if (before === undefined && threadState !== undefined) throw invalid("Only a message has a threadState.");
    if (threadState !== before) {
      this.#write("cancelled", { requestId: id, reason: "thread-changed", app: app.name });
      throw new Refusal("thread-changed", "The conversation changed after the request was made.");
    }
    this.#write("used", { requestId: id, app: app.name });
    return { content, requestHash };
  }

  result(app: App, id: string, input: unknown): Entry {
    const result = parseResult(input, "result");
    const entry = this.get(id, app);
    if (entry.state !== "used") throw new Refusal("not-used", "Only a used approval has a result.");
    // "unknown" may be settled later. Anything else is final.
    if (entry.result && entry.result.outcome !== "unknown") throw new Refusal("has-result", "The result is already recorded.");
    this.#write("result", { requestId: id, ...result, app: app.name });
    return this.get(id, app);
  }

  // ---- for people. The caller has checked the proof.

  /** Everything that would refuse an answer, checked before the proof so that a passkey isn't used up for nothing. */
  checkAnswer(id: string, person: string, input: unknown): ReturnType<typeof payloads.answer> {
    const answer = object({
      requestHash: line(64), choice: oneOf("approve", "reject"), reason: optional(text(2000)),
      acknowledged: optional(list(oneOf<Warning>("unanswered", "placeholder", "failed-check"), 5)),
    })(input, "answer");
    const entry = this.get(id);
    if (entry.state !== "pending") throw new Refusal("not-pending", `The request is ${entry.state}.`);
    if (answer.requestHash !== entry.requestHash) throw new Refusal("hash-mismatch", "This is not the request you saw. Load it again.");
    // Whoever approved can still say no while others are asked.
    if (answer.choice === "approve" && entry.answers.some((given) => given.person === person)) throw new Refusal("already-answered", "You already approved this.");
    if (answer.choice === "reject") {
      const mayReject = [...entry.request.rule.approvers, this.settings.owner];
      if (!this.settings.people.includes(person) || !mayReject.includes(person)) throw notYours();
      if (!answer.reason) throw new Refusal("missing-reason", "Say why, so that the app can do better.", 422);
    } else {
      if (this.stopped) throw new Refusal("stopped", "Everything is stopped. Resume first.");
      if (!approversOf(entry.request, this.settings).includes(person)) throw notYours();
      const missing = mustAccept(entry.request).filter((warning) => !answer.acknowledged?.includes(warning));
      if (missing.length) throw new Refusal("warning-not-accepted", `Accept the warning first: ${missing.join(", ")}.`, 422);
    }
    return payloads.answer({ ...answer, person });
  }

  /** Through a channel, only a hash of the proof is kept. On the page, `checkedBy` names the check that took the passkey. */
  answer(id: string, person: string, input: unknown, proof: unknown, via?: Via, checkedBy?: string, email?: string): Entry {
    const answer = this.checkAnswer(id, person, input);
    email = this.#fromEmail(email, person, id);
    if (via) {
      const channel = this.channels.get(via.channelId);
      if (!channel || channel.name !== via.channel) throw new Refusal("unauthorized", "The channel was removed.", 401);
      if (this.isBlocked(via.channelId, person)) throw new Refusal("blocked", "This channel is blocked for this person.", 403);
      this.#write("answer", { requestId: id, ...answer, via });
    } else {
      this.#write("answer", { requestId: id, ...answer, proof, ...checkedBy && { checkedBy }, ...email && { email } });
    }
    return this.get(id);
  }

  /** Whether one press in a signed-in browser is enough. An offer, which may cost money, always takes a passkey. */
  pressIsEnough({ request }: Entry): boolean {
    return pressIsEnough(this.settings, request.kind, request.rule) && !isOffer(request);
  }

  /** One press in a browser signed in with the passkey. The caller has checked the session, and that the press came from the page. */
  pressAnswer(id: string, person: string, input: unknown, email?: string): Entry {
    const answer = this.checkAnswer(id, person, input);
    if (!this.pressIsEnough(this.get(id))) throw new Refusal("passkey-needed", "This kind of request needs your passkey.", 422);
    email = this.#fromEmail(email, person, id);
    this.#write("answer", { requestId: id, ...answer, press: true, ...email && { email } });
    return this.get(id);
  }

  /**
   * An answer says it came from an email only if that email went to this person and held this request.
   * The email is only a label, so another one (a forwarded email, one whose sending seemed to fail) still answers, without it.
   */
  #fromEmail(email: string | undefined, person: string, id: string) {
    if (email === undefined) return;
    const mail = this.mails.get(line(64)(email, "email"));
    return mail && mail.person === person && mail.requests.includes(id) ? email : undefined;
  }

  /** An email went out. It changes no request. */
  mailSent(mail: Omit<Mail, "at">) {
    this.#write("mail-sent", mail);
  }

  /** An email couldn't be sent. Nothing about the requests changes, and the page says so. */
  mailFailed(mail: Omit<Mail, "at">, problem: string) {
    this.#write("mail-failed", { ...mail, problem: problem.slice(0, 500) });
  }

  /** Ends every sign-in of this person, on every device. The service keeps the sign-ins themselves. */
  signedOutEverywhere(person: string) {
    this.#write("signed-out-everywhere", { by: person });
  }

  /** Makes a new version. It starts without approvals, and the old version is over. */
  edit(id: string, person: string, input: unknown): Entry {
    const edit = object({ requestHash: line(64), subject: optional(text(500)), body: text(50_000) })(input, "edit");
    const { state, requestHash, request } = this.get(id);
    if (state !== "pending") throw new Refusal("not-pending", `The request is ${state}.`);
    if (edit.requestHash !== requestHash) throw new Refusal("hash-mismatch", "This is not the request you saw. Load it again.");
    if (request.content.type !== "message") throw invalid("Only a message can be edited.");
    const content = parseContent({ ...request.content, subject: edit.subject, body: edit.body });
    refusePlaceholders(content);
    const { requestId, format, warnings, rule, createdAt, replaces, editedBy, key, ...ask } = request;
    return this.#open({ ...ask, content }, { replaces: requestId, editedBy: person });
  }

  stop(by: string) {
    if (!this.stopped) this.#write("stopped", { by });
  }

  resume(by: string, proof: unknown) {
    this.#owner(by);
    if (this.stopped) this.#write("resumed", { by, proof });
  }

  checkSettings(by: string, value: unknown): Settings {
    this.#owner(by);
    const settings = parseSettings(value);
    if (settings.owner !== this.settings.owner) throw invalid("The owner is set in the config file.");
    return settings;
  }

  changeSettings(by: string, value: unknown, proof: unknown) {
    this.#write("settings", { by, settings: this.checkSettings(by, value), proof });
  }

  checkApp(by: string, value: unknown): { name: string; kinds: string[]; computer?: string } {
    this.#owner(by);
    const app = parseAppInput(value, "app");
    if ([...this.apps.values()].some((other) => other.name === app.name)) throw new Refusal("name-taken", "An app has this name.");
    if (app.computer !== undefined && [...this.apps.values()].some((other) => other.computer === app.computer)) throw new Refusal("name-taken", "A computer has this name.");
    return app;
  }

  /** Returns the app's token. Only its hash is kept. */
  addApp(by: string, value: unknown, proof: unknown): { id: string; token: string } {
    const app = this.checkApp(by, value);
    const token = `hr_${randomBytes(32).toString("base64url")}`;
    const id = randomUUID();
    this.#write("app-added", { by, app: { id, ...app, tokenHash: sha256(token) }, proof });
    return { id, token };
  }

  checkRemoveApp(by: string, id: string) {
    this.#owner(by);
    if (!this.apps.has(id)) throw new Refusal("not-found", "There is no such app.", 404);
    return payloads.removeApp(by, id);
  }

  removeApp(by: string, id: string, proof: unknown) {
    this.checkRemoveApp(by, id);
    this.#write("app-removed", { by, appId: id, proof });
  }

  /** The address the page was opened at when the service last started. */
  address?: string;

  /** Records a new address, so the log says from when passkeys belong to it. */
  noteAddress(origin: string) {
    if (this.address !== origin) this.#write("address", { origin, before: this.address });
  }

  // ---- channels

  channelByToken(token: string): Channel | undefined {
    const hash = sha256(token);
    return [...this.channels.values()].find((channel) => channel.tokenHash === hash);
  }

  checkChannel(by: string, value: unknown): { name: string; maxCharacters: number } {
    this.#owner(by);
    const channel = parseChannelInput(value, "channel");
    if ([...this.channels.values()].some((other) => other.name === channel.name)) throw new Refusal("name-taken", "A channel has this name.");
    if (this.removedChannels.has(channel.name) && Object.values(this.settings.kinds).some((rule) => rule.channels?.allow.includes(channel.name))) {
      throw new Refusal("name-taken", "A removed channel had this name, and the settings still allow it. Take it out of the settings first, or choose another name.");
    }
    return channel;
  }

  /** Returns the channel's token. Only its hash is kept. */
  addChannel(by: string, value: unknown, proof: unknown): { id: string; token: string } {
    const channel = this.checkChannel(by, value);
    const token = `hrc_${randomBytes(32).toString("base64url")}`;
    const id = randomUUID();
    this.#write("channel-added", { by, channel: { id, ...channel, tokenHash: sha256(token) }, proof });
    return { id, token };
  }

  checkRemoveChannel(by: string, id: string) {
    this.#owner(by);
    if (!this.channels.has(id)) throw new Refusal("not-found", "There is no such channel.", 404);
    return payloads.removeChannel(by, id);
  }

  removeChannel(by: string, id: string, proof: unknown) {
    this.checkRemoveChannel(by, id);
    this.#write("channel-removed", { by, channelId: id, proof });
  }

  isBlocked(channelId: string, person: string): boolean {
    return this.blocked.has(pair(channelId, person));
  }

  /** Counts a try before its proof is checked, so a check that never ends, or a restart meanwhile, still counts. */
  proofTried(channelId: string, person: string, requestId: string) {
    // Not `requestId`: a proof doesn't change the request, and mustn't wake anyone about it.
    this.#write("channel-proof-tried", { channelId, person, forRequest: requestId });
  }

  /** The check couldn't run, so this try says nothing about the proof and doesn't count. */
  proofNotChecked(channelId: string, person: string, requestId: string) {
    if (this.failedProofs.has(pair(channelId, person))) this.#write("channel-proof-not-checked", { channelId, person, forRequest: requestId });
  }

  /** A good proof that recorded nothing, such as when someone answered first, still resets the count. */
  proofPassed(channelId: string, person: string, requestId: string) {
    if (this.failedProofs.has(pair(channelId, person))) this.#write("channel-proof-passed", { channelId, person, forRequest: requestId });
  }

  /** Counts a failed proof, unless `proofTried` counted it already. Returns true when this one blocked the channel for the person. */
  proofRefused(channelId: string, person: string, requestId: string, reason: string, counted = false): boolean {
    if (!this.channels.has(channelId) || this.isBlocked(channelId, person)) return false;
    this.#write("channel-proof-refused", { channelId, person, forRequest: requestId, reason, ...counted && { counted } });
    if ((this.failedProofs.get(pair(channelId, person)) ?? 0) < MAX_FAILED_PROOFS) return false;
    this.#write("channel-blocked", { channelId, person });
    return true;
  }

  checkUnblock(by: string, channelId: string, person: string) {
    this.#owner(by);
    if (!this.isBlocked(channelId, person)) throw new Refusal("not-blocked", "This channel isn't blocked for this person.");
    return payloads.unblock(by, channelId, person);
  }

  unblock(by: string, channelId: string, person: string, proof: unknown) {
    this.checkUnblock(by, channelId, person);
    this.#write("channel-unblocked", { by, channelId, person, proof });
  }

  #owner(person: string) {
    if (person !== this.settings.owner) throw new Refusal("owner-only", "Only the owner can do this.", 403);
  }

  // ---- time

  /** Applies what no answer means. Call it often; it also runs before a request is read. */
  tick() {
    this.#look();
    for (const entry of this.entries.values()) this.current(entry);
  }

  /** The time a waiting request will be denied or approved by itself, if it will. */
  automaticAt({ request, state }: Entry): number | null {
    const { rule } = request;
    if (state !== "pending" || rule.noAnswer === "wait") return null;
    if (rule.noAnswer === "deny") return request.createdAt + rule.afterSeconds! * 1000;
    const today = ruleFor(this.settings, request.kind);
    // Time in which nobody could say no doesn't count, nor does time before the owner allowed this.
    const after = Math.max(rule.afterSeconds!, today.afterSeconds ?? 0) * 1000;
    return this.needsPerson(request).length ? null : Math.max(request.createdAt, this.#countsFrom) + after;
  }

  /** Why a request of a kind that approves by itself waits for a person all the same. */
  needsPerson(request: Request): string[] {
    const { rule } = request;
    if (rule.noAnswer !== "approve") return [];
    const today = ruleFor(this.settings, request.kind);
    const why = {
      stopped: !!this.stopped,
      // Anyone at the page can edit without a passkey.
      edited: !!request.editedBy,
      warning: request.warnings.length > 0,
      setting: today.noAnswer !== "approve",
      app: !this.apps.has(request.app),
      amount: !(rule.approveNumbers && today.approveNumbers) && mayHoldAmount(request.content),
    };
    return Object.entries(why).filter(([, holds]) => holds).map(([reason]) => reason);
  }

  current(entry: Entry): Entry {
    const now = this.#look();
    const due = this.automaticAt(entry);
    if (due !== null && due <= now) {
      const { kind, rule } = entry.request;
      // An approval also needs today's setting to allow it, so that is the one that decided.
      const setting = kindOf(rule.noAnswer === "approve" ? this.settings : this.#settingsAt(entry.request.createdAt), kind);
      const afterSeconds = rule.noAnswer === "approve" ? Math.max(rule.afterSeconds!, ruleFor(this.settings, kind).afterSeconds ?? 0) : rule.afterSeconds!;
      this.#write("automatic", { requestId: entry.request.requestId, choice: rule.noAnswer, rule: { setting, afterSeconds } });
    }
    if (entry.state === "approved" && now >= entry.expiresAt!) this.#write("expired", { requestId: entry.request.requestId });
    return entry;
  }

  // ---- state

  #countsFrom = 0;
  #lastLook = 0;

  #look(): number {
    const now = this.#now();
    if (now - this.#lastLook > LONGEST_GAP) this.#countsFrom = Math.max(this.#countsFrom, now);
    this.#lastLook = now;
    return now;
  }

  #open(ask: Ask & { app: string; computer?: string }, version: { replaces?: string; editedBy?: string } = {}): Entry {
    const request: Request = {
      ...ask, ...version,
      format: "human-review.request/1",
      requestId: randomUUID(),
      warnings: warningsFor(ask),
      rule: ruleFor(this.settings, ask.kind),
      createdAt: this.#now(),
    };
    this.#write("request", { request });
    return this.get(request.requestId);
  }

  /** The settings a request was made under. */
  #settingsAt(at: number): Pick<Settings, "kinds"> {
    const event = this.#events.findLast((event) => event.type === "settings" && event.at <= at);
    return event?.settings ?? this.first;
  }

  #write(type: string, fields: object) {
    const event = this.#log.append(type, this.#now(), fields);
    this.#apply(event);
    this.onChange(event.requestId || event.request ? this.entries.get(event.requestId ?? event.request.requestId) ?? null : null);
  }

  /** The only place that changes state. It runs the same for a new event and for one read at the start. */
  #apply(event: LogEvent) {
    this.#events.push(event);
    const entry = this.entries.get(event.requestId);
    const decide = (state: State) => Object.assign(entry!, { state, decidedAt: event.at });
    const approve = () => {
      decide("approved");
      entry!.expiresAt = event.at + entry!.request.rule.approvalLastsSeconds * 1000;
    };
    switch (event.type) {
      case "started": break;
      case "settings": this.settings = event.settings; this.#countsFrom = event.at; break;
      case "app-added": this.apps.set(event.app.id, event.app); break;
      case "app-removed": this.apps.delete(event.appId); break;
      case "address": this.address = event.origin; break;
      case "channel-added": this.channels.set(event.channel.id, event.channel); break;
      case "channel-removed": {
        const removed = this.channels.get(event.channelId);
        if (removed) this.removedChannels.add(removed.name);
        this.channels.delete(event.channelId);
        for (const key of [...this.blocked, ...this.failedProofs.keys()]) {
          if (key.startsWith(`${event.channelId}\n`)) { this.blocked.delete(key); this.failedProofs.delete(key); }
        }
        break;
      }
      case "channel-proof-tried": {
        const key = pair(event.channelId, event.person);
        this.failedProofs.set(key, (this.failedProofs.get(key) ?? 0) + 1);
        break;
      }
      case "channel-proof-refused": {
        const key = pair(event.channelId, event.person);
        if (!event.counted) this.failedProofs.set(key, (this.failedProofs.get(key) ?? 0) + 1);
        break;
      }
      case "channel-proof-not-checked": {
        const key = pair(event.channelId, event.person);
        const left = (this.failedProofs.get(key) ?? 0) - 1;
        if (left > 0) this.failedProofs.set(key, left); else this.failedProofs.delete(key);
        break;
      }
      case "channel-proof-passed": this.failedProofs.delete(pair(event.channelId, event.person)); break;
      case "channel-blocked": this.blocked.add(pair(event.channelId, event.person)); break;
      case "channel-unblocked": {
        const key = pair(event.channelId, event.person);
        this.blocked.delete(key);
        this.failedProofs.delete(key);
        break;
      }
      case "stopped": this.stopped = { at: event.at, by: event.by }; this.lastStoppedAt = event.at; break;
      case "resumed": this.stopped = null; this.#countsFrom = event.at; break;
      case "request": {
        const { request } = event;
        this.entries.set(request.requestId, { request, requestHash: hashOf(request), state: "pending", answers: [] });
        const old = this.entries.get(request.replaces);
        if (old) Object.assign(old, { state: "replaced", replacedBy: request.requestId, endedAt: event.at });
        break;
      }
      case "answer": {
        const { person, choice, reason, acknowledged, via, checkedBy, press, email, at } = event;
        entry!.answers.push({ person, choice, reason, acknowledged, via, checkedBy, ...press && { press }, ...email && { email }, at });
        if (via) this.failedProofs.delete(pair(via.channelId, person));
        if (choice === "reject") decide("denied");
        else if (approvalsOf(entry!, this.settings) >= neededFor(entry!.request, this.settings)) approve();
        break;
      }
      case "automatic":
        entry!.automatic = event.choice;
        if (event.rule) entry!.automaticRule = event.rule;
        if (event.choice === "approve") approve(); else decide("denied");
        break;
      case "expired": Object.assign(entry!, { state: "expired", endedAt: event.at }); break;
      case "cancelled": Object.assign(entry!, { state: "cancelled", endedAt: event.at, cancelReason: event.reason }); break;
      case "used": Object.assign(entry!, { state: "used", usedAt: event.at, usedBy: event.app }); break;
      case "mail-sent": {
        const { mailId, person, requests, votum, portunus, at } = event;
        this.mails.set(mailId, { mailId, person, requests, votum, portunus, at });
        for (const id of [...requests, ...(votum ?? []).map((id: string) => `votum:${id}`), ...(portunus ?? []).map((id: string) => `portunus:${id}`)]) this.mailed.add(`${person}\n${id}`);
        this.mailProblems.delete(person);
        break;
      }
      case "mail-failed": this.mailProblems.set(event.person, { problem: event.problem, at: event.at, requests: event.requests }); break;
      case "signed-out-everywhere": break;
      case "result": entry!.result = { outcome: event.outcome, note: event.note, app: event.app, at: event.at }; break;
      default: throw new Error(`The log has an unknown event "${event.type}". It may be from a newer version.`);
    }
  }
}

/** The name of the setting that holds the rule for a kind. */
const kindOf = (settings: Pick<Settings, "kinds">, kind: string) => Object.hasOwn(settings.kinds, kind) ? kind : DEFAULT_KIND;

/** The owner comes on top for an offer, if the setting doesn't name them. */
export const neededFor = (request: Request, { owner }: Settings): number =>
  request.rule.approvals + (isOffer(request) && !request.rule.approvers.includes(owner) ? 1 : 0);

/** Someone who was removed since no longer counts. */
export const approvalsOf = ({ request, answers }: Entry, settings: Settings): number => {
  const from = answers.filter(({ choice, person }) => choice === "approve" && approversOf(request, settings).includes(person)).map(({ person }) => person);
  if (!isOffer(request) || from.includes(settings.owner)) return from.length;
  // One place stays free for the owner.
  return Math.min(from.length, neededFor(request, settings) - 1);
};

const notYours = () => new Refusal("not-yours", "Someone else has to answer this.", 403);
