import { invalid } from "./errors.ts";
import { boolean, integer, line, list, object, oneOf, optional } from "./validate.ts";

export type Rule = {
  approvals: number;
  approvers: string[];
  noAnswer: "wait" | "deny" | "approve";
  /** When `noAnswer` applies. Missing for "wait". */
  afterSeconds?: number;
  /** Approve by itself even a request with an app's own fields or with a digit, which may be an amount nobody recognised. */
  approveNumbers?: boolean;
  approvalLastsSeconds: number;
  ask: ("push" | "queue")[];
  /** Which channels may carry this kind, and which kinds of proof are enough there. Missing: only the passkey on the page. */
  channels?: { allow: string[]; proofs: string[] };
  /** What an answer on the page needs. "signed-in": one press in a browser signed in with the passkey. Missing: a fresh passkey touch. */
  answer?: "signed-in" | "passkey";
};
export type Settings = { owner: string; people: string[]; kinds: Record<string, Rule> };

const DAY = 24 * 60 * 60;
const YEAR = 365 * DAY;
export const DEFAULT_KIND = "default";

const KIND = /^[a-z0-9]+([.-][a-z0-9]+)*$/;
const METHOD = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export function kindName(value: unknown, name = "kind"): string {
  const kind = line(80)(value, name);
  if (!KIND.test(kind)) throw invalid(`${name} must be lowercase words joined by dots or dashes, such as message.send.`);
  return kind;
}

const parseRule = object<Rule>({
  approvals: integer(1, 20),
  approvers: list(line(200), 50, 1),
  noAnswer: oneOf("wait", "deny", "approve"),
  afterSeconds: optional(integer(0, YEAR)),
  approveNumbers: optional(boolean),
  approvalLastsSeconds: integer(60, 30 * DAY),
  ask: list(oneOf("push", "queue"), 2, 1),
  channels: optional(object({
    allow: list(line(60), 20, 1),
    proofs: list((value, name) => {
      const method = line(40)(value, name);
      if (!METHOD.test(method)) throw invalid(`${name} must be lowercase words joined by dashes, such as hardware-code.`);
      if (method === "signed-in") throw invalid(`${name}: "signed-in" is the name of one press on the page.`);
      return method;
    }, 10, 1),
  })),
  answer: optional(oneOf("signed-in", "passkey")),
});

export function parseSettings(value: unknown): Settings {
  const input = object({
    owner: line(200),
    people: list(line(200), 50, 1),
    kinds: (kinds) => kinds,
  })(value, "settings");
  if (typeof input.kinds !== "object" || input.kinds === null || Array.isArray(input.kinds)) {
    throw invalid("settings.kinds must be an object.");
  }
  if (new Set(input.people).size !== input.people.length) throw invalid("A person is listed twice.");
  if (!input.people.includes(input.owner)) throw invalid("The owner must be one of the people.");
  if (!Object.hasOwn(input.kinds, DEFAULT_KIND)) throw invalid('Settings for the kind "default" are missing.');

  const kinds: Record<string, Rule> = {};
  for (const [kind, raw] of Object.entries(input.kinds)) {
    const name = `settings for ${kindName(kind)}`;
    const rule = parseRule(raw, name);
    const approvers = new Set(rule.approvers);
    if (approvers.size !== rule.approvers.length) throw invalid(`${name}: an approver is listed twice.`);
    for (const person of approvers) {
      if (!input.people.includes(person)) throw invalid(`${name}: ${person} is not one of the people.`);
    }
    if (rule.approvals > approvers.size) throw invalid(`${name}: ${rule.approvals} approvals need as many approvers.`);
    if (rule.noAnswer === "wait") {
      if (rule.afterSeconds !== undefined) throw invalid(`${name}: "wait" takes no time.`);
    } else if (rule.afterSeconds === undefined) {
      throw invalid(`${name}: say after how long to ${rule.noAnswer}.`);
    }
    if (rule.noAnswer === "deny" && rule.afterSeconds! < 60) throw invalid(`${name}: allow at least a minute to answer.`);
    for (const [what, names] of Object.entries(rule.channels ?? {})) {
      if (new Set(names).size !== names.length) throw invalid(`${name}: channels.${what} lists something twice.`);
    }
    if (rule.approveNumbers !== undefined && rule.noAnswer !== "approve") throw invalid(`${name}: approveNumbers is only for a kind that approves by itself.`);
    if (kind === DEFAULT_KIND && rule.noAnswer === "approve") {
      throw invalid("The default kind can't approve by itself, because it also covers kinds nobody has thought about.");
    }
    if (kind === DEFAULT_KIND && rule.channels) {
      throw invalid("The default kind can't allow channels, because it also covers kinds nobody has thought about. Name the kind instead.");
    }
    if (kind === DEFAULT_KIND && rule.answer === "signed-in") {
      throw invalid("The default kind needs a passkey for each answer, because it also covers kinds nobody has thought about. Name the kind instead.");
    }
    kinds[kind] = rule;
  }
  return { owner: input.owner, people: input.people, kinds };
}

/** `press`: the settings of a new install, where everyday things take one press. A log from before that choice existed keeps a passkey everywhere. */
export function firstSettings(owner: string, press = true): Settings {
  const rule: Rule = { approvals: 1, approvers: [owner], noAnswer: "wait", approvalLastsSeconds: DAY, ask: ["push", "queue"] };
  // Everyday things take one press in a signed-in browser. Secrets, money and every kind nobody named take a passkey.
  const everyday: Rule = press ? { ...rule, answer: "signed-in" } : rule;
  return parseSettings({
    owner,
    people: [owner],
    kinds: {
      default: rule,
      "message.send": everyday,
      "pull-request.merge": everyday,
      "portunus.password": { ...rule, noAnswer: "deny", afterSeconds: 30 * 60 },
      "portunus.password.dev": { ...rule, noAnswer: "approve", afterSeconds: 0, approveNumbers: true },
    },
  });
}

export const ruleFor = (settings: Settings, kind: string): Rule =>
  Object.hasOwn(settings.kinds, kind) ? settings.kinds[kind] : settings.kinds[DEFAULT_KIND];

/** One press is enough only when the request was made under a named kind that allows it, and that kind still allows it. */
export const pressIsEnough = (settings: Settings, kind: string, rule: Rule): boolean =>
  rule.answer === "signed-in" && Object.hasOwn(settings.kinds, kind) && kind !== DEFAULT_KIND && settings.kinds[kind].answer === "signed-in";
