import { randomBytes } from "node:crypto";
import { sha256 } from "./canonical.ts";
import { HIDDEN } from "./content.ts";
import type { Request } from "./engine.ts";
import { Refusal } from "./errors.ts";
import type { Rule } from "./settings.ts";

const WARNINGS: Record<string, string> = {
  unanswered: "Your last message in this conversation has no answer yet.",
  offer: "This looks like an offer or names an amount of money. The owner has to approve it too.",
  placeholder: "This may hold a placeholder that nobody filled in.",
  "hidden-characters": "This holds hidden characters. They are written out as <U+…>.",
  "failed-check": "The app's own check failed.",
};

/** Hidden characters are written out, so that a channel can't show something else than what is approved. */
const visible = (value: string) =>
  value.replace(new RegExp(HIDDEN.source, "gu"), (found) => [...found].map((c) => `<U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}>`).join(""));

const BREAK = /\r\n|\r|\n/;
/** On one line. A line break becomes " / ", so that it can't start a line of its own. */
const oneLine = (value: string) => value.split(BREAK).join(" / ");
/** Every line starts with "> ", so that none can pass for a line Human Review wrote. */
const quoted = (value: string) => value.split(BREAK).map((line) => (line ? `> ${line}` : ">"));

/** What stands at the end of a line of a diff and can't be seen, such as spaces or a carriage return, is written out. */
const lineOfDiff = (line: string) => {
  // From the back: a pattern with "$" takes seconds on a long run of spaces in the middle of a line.
  let end = line.length;
  while (end > 1 && /[\p{Zs}\t\r]/u.test(line[end - 1])) end -= 1;
  return line.slice(0, end) + line.slice(end).replace(/(.|\r)\1*/gu, (run, character: string) => `<U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}${run.length > 1 ? ` ×${run.length}` : ""}>`);
};

/**
 * The whole request as plain text, as a channel must show or read it. The same request always gives the same text,
 * so its hash says what the person got. What an app wrote over several lines is quoted, each line with "> ", and the
 * rest stays on one line, so an app can't make up a line that looks like Human Review's.
 */
export function textOf(request: Request, app: string): string {
  const { content, thread } = request;
  const lines: string[] = [];
  const add = (label: string, value?: string) => value !== undefined && lines.push(`${label}: ${oneLine(value)}`);
  lines.push(content.type === "message" ? `${app} asks to send this ${oneLine(content.channel)}.` : `${app} asks to do this.`);
  add("Kind", request.kind);
  add("Why", request.why);
  add("If you say no", request.ifRefused);
  add("Asked by (the app says so)", request.askedBy);
  add("Contact", request.contactType?.replace("-", " "));
  for (const warning of request.warnings) lines.push(`Warning: ${WARNINGS[warning] ?? warning}`);
  for (const check of request.checks ?? []) add(`Check ${check.passed ? "passed" : "FAILED"}`, `${check.name}${check.note ? ` (${check.note})` : ""}`);
  for (const link of request.links ?? []) add("Link", `${link.label} ${link.url}`);
  lines.push("");
  if (content.type === "message") {
    add("From", content.account);
    for (const to of content.to) add("To", to);
    add("Subject", content.subject);
    for (const file of content.attachments ?? []) add("Attachment", `${file.name}, ${file.bytes} bytes, SHA-256 ${file.sha256}`);
    lines.push("", "--- message ---", ...quoted(content.body), "--- end of message ---");
  } else if (content.type === "fields") {
    lines.push("The app chose the names of these fields itself. This is not a message.");
    add("What", content.title);
    for (const field of content.fields) {
      add("Field", `${field.label}${field.format === "code" ? " (exactly as written)" : ""}`);
      lines.push(...quoted(field.value));
    }
  } else {
    add("What", content.title);
    add("Target", content.target);
    add("Revision", content.revision);
    if (content.text !== undefined) lines.push("", "--- text ---", ...quoted(content.text), "--- end of text ---");
    if (content.changes) {
      lines.push("", `--- the changed lines, ${content.changes.length} ${content.changes.length === 1 ? "file" : "files"} ---`);
      for (const change of content.changes) {
        add("File", change.file);
        add("Renamed from", change.previousFile);
        lines.push(...quoted(change.patch.split("\n").map(lineOfDiff).join("\n")));
      }
      lines.push("--- end of the changed lines ---", "The app chose these files. The commit can hold more, such as pictures or files that only got a new name.");
    }
  }
  if (thread) {
    lines.push("", `--- the conversation so far, ${thread.messages.length} messages ---`);
    add("Conversation", thread.id);
    for (const message of thread.messages) {
      lines.push(`${message.mine ? "You" : `From ${oneLine(message.from)}`}, ${oneLine(message.at)}:`, ...quoted(message.text), "");
    }
    lines.push("--- end of the conversation ---");
  } else if (request.newConversation) {
    lines.push("", "There is no earlier conversation with this person.");
  }
  return visible(lines.join("\n"));
}

/** What a channel may carry for a kind, by the request's own rule and by today's settings. Both must allow it. */
export const channelRule = (rule: Rule, today: Rule, channel: string): { allowed: boolean; proofs: string[] } => {
  const allowed = !!rule.channels?.allow.includes(channel) && !!today.channels?.allow.includes(channel);
  return { allowed, proofs: allowed ? rule.channels!.proofs.filter((method) => today.channels!.proofs.includes(method)) : [] };
};

export type Challenge = {
  requestId: string;
  channelId: string;
  person: string;
  madeAt: number;
  payload: { requestHash: string; choice: string; reason?: string; acknowledged?: string[]; person: string; channel: string; nonce: string; expiresAt: number };
};

const CHALLENGE_LASTS = 5 * 60 * 1000;
const MAX_CHALLENGES_PER_CHANNEL = 100;

/** Challenges for answers through channels. Each works once, for five minutes, and none survives a stop. */
export class Challenges {
  #open = new Map<string, Challenge>();
  #now: () => number;

  constructor(now: () => number) {
    this.#now = now;
  }

  get lasts() {
    return CHALLENGE_LASTS;
  }

  make(fields: Omit<Challenge, "madeAt" | "payload"> & { payload: Omit<Challenge["payload"], "nonce" | "expiresAt"> }): Challenge {
    const now = this.#now();
    for (const [nonce, made] of this.#open) if (made.payload.expiresAt < now) this.#open.delete(nonce);
    // The oldest makes room, so a channel can't fill the memory.
    const mine = [...this.#open].filter(([, made]) => made.channelId === fields.channelId);
    if (mine.length >= MAX_CHALLENGES_PER_CHANNEL) this.#open.delete(mine[0][0]);
    const nonce = randomBytes(16).toString("hex");
    const challenge = { ...fields, madeAt: now, payload: { ...fields.payload, nonce, expiresAt: now + CHALLENGE_LASTS } };
    this.#open.set(nonce, challenge);
    return challenge;
  }

  /** Whom an open challenge of this channel is for, without taking it. */
  personOf(nonce: string, channelId: string): string | undefined {
    const made = this.#open.get(nonce);
    return made?.channelId === channelId ? made.person : undefined;
  }

  /** Takes it out, so it can't be used again whatever happens next. Foreign, used, late or older than the last stop: too-late. */
  take(nonce: string, channelId: string, requestId: string, lastStoppedAt: number): Challenge {
    const made = this.#open.get(nonce);
    if (made?.channelId === channelId) this.#open.delete(nonce);
    if (!made || made.channelId !== channelId || made.requestId !== requestId || made.payload.expiresAt < this.#now() || (lastStoppedAt > 0 && made.madeAt <= lastStoppedAt)) {
      throw new Refusal("too-late", "This challenge is unknown, used or too old. Ask for a new one.", 422);
    }
    return made;
  }

  clear() {
    this.#open.clear();
  }
}

export const textHash = (text: string) => sha256(text);
