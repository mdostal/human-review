import { Refusal, invalid } from "./errors.ts";
import { boolean, integer, line, list, object, oneOf, optional, sha256Hex, text, webLink } from "./validate.ts";

export type Message = {
  type: "message";
  channel: string;
  account: string;
  to: string[];
  subject?: string;
  body: string;
  attachments?: { name: string; sha256: string; bytes: number }[];
};
export type Action = { type: "action"; title: string; target: string; revision?: string; text?: string };
/** An app's own kind of approval: its own fields, shown in this order. `code` shows a value exactly, in a fixed font. */
export type Fields = { type: "fields"; title: string; fields: { label: string; value: string; format?: "text" | "code" }[] };
export type Content = Message | Action | Fields;

export type Thread = {
  id: string;
  /** Changes whenever the conversation does, such as a hash over its message ids. */
  state: string;
  /** True when the owner wrote last and nobody has answered. */
  unanswered: boolean;
  messages: { from: string; at: string; text: string; mine: boolean }[];
};
export type Ask = {
  /** The app's own id for this action. Asking again with the same key gives the same request. */
  key?: string;
  kind: string;
  content: Content;
  why: string;
  ifRefused?: string;
  askedBy?: string;
  contactType?: "existing-client" | "lead" | "peer" | "vendor" | "personal" | "other";
  offer?: boolean;
  links?: { label: string; url: string }[];
  checks?: { name: string; passed: boolean; note?: string }[];
  thread?: Thread;
  /** The app looked and found no earlier conversation with this person. */
  newConversation?: boolean;
};
export type Warning = "unanswered" | "offer" | "placeholder" | "hidden-characters" | "failed-check";

const parseMessage = object<Message>({
  type: oneOf("message"),
  channel: line(60),
  account: line(200),
  to: list(line(320), 50, 1),
  subject: optional(line(500)),
  body: text(50_000),
  attachments: optional(list(object({ name: line(255), sha256: sha256Hex, bytes: integer(0, 2 ** 40) }), 20)),
});
const parseAction = object<Action>({
  type: oneOf("action"),
  title: line(300),
  target: line(500),
  revision: optional(line(200)),
  text: optional(text(50_000)),
});

const parseFieldList = object<Fields>({
  type: oneOf("fields"),
  title: line(300),
  fields: list(object({ label: line(100), value: text(20_000), format: optional(oneOf("text", "code")) }), 50, 1),
});
/** Cyrillic and Greek letters that look like a Latin one. */
const LOOKALIKES = Object.fromEntries([
  ["АΑаα", "a"], ["ВΒ", "b"], ["Ссϲ", "c"], ["ԁ", "d"], ["ЕΕе", "e"], ["ԌɡɢԍG", "g"], ["НΗ", "h"], ["һ", "h"], ["ІΙіιӀӏ", "i"], ["Јј", "j"], ["КΚкκ", "k"], ["МΜ", "m"],
  ["Ν", "n"], ["ОΟоο", "o"], ["РΡрρ", "p"], ["ԛ", "q"], ["Ѕѕ", "s"], ["ТΤ", "t"], ["υ", "u"], ["νѵ", "v"], ["Ԝԝ", "w"], ["ХΧхχ", "x"], ["УΥу", "y"], ["Ζ", "z"],
].flatMap(([same, latin]) => [...same].map((letter) => [letter, latin])));
/** The same text for two labels that a person could take for each other. */
const looksLike = (label: string) => [...label.normalize("NFKC").replace(new RegExp(HIDDEN.source, "gu"), "")].map((letter) => LOOKALIKES[letter] ?? letter).join("")
  .replace(/\s+/gu, " ").replace(/[\s:;.,]+$/u, "").trim().toLowerCase().replace(/[1i|]/g, "l").replace(/0/g, "o");
const parseFields = (value: unknown, name: string): Fields => {
  const content = parseFieldList(value, name);
  // Two fields with one label would let one hide behind the other.
  const labels = content.fields.map(({ label }) => looksLike(label));
  if (new Set(labels).size !== labels.length) throw invalid(`${name}.fields has a label twice, or two that look the same.`);
  return content;
};

export function parseContent(value: any, name = "content"): Content {
  if (value?.type === "message") return parseMessage(value, name);
  if (value?.type === "fields") return parseFields(value, name);
  return parseAction(value, name);
}

const parseAsk = object<Ask>({
  key: optional(line(150)),
  kind: (value) => value as string,
  content: parseContent,
  why: text(2000, 15),
  ifRefused: optional(text(1000)),
  askedBy: optional(line(200)),
  contactType: optional(oneOf("existing-client", "lead", "peer", "vendor", "personal", "other")),
  offer: optional(boolean),
  links: optional(list(object({ label: line(100), url: webLink }), 10)),
  checks: optional(list(object({ name: line(100), passed: boolean, note: optional(line(300)) }), 20)),
  thread: optional(object({
    id: line(500),
    state: line(200),
    unanswered: boolean,
    messages: list(object({ from: line(320), at: line(40), text: text(20_000), mine: boolean }), 50),
  })),
  newConversation: optional(boolean),
});

/** Checks what an app sends. A message nobody prepared properly is refused here, before the owner sees it. */
export function parseRequest(value: any): Ask {
  if (value?.content?.type === "message") {
    if (!value.why) throw new Refusal("missing-reason", "Say why this person gets this message now.", 422);
    if (!value.contactType) throw new Refusal("missing-contact-type", "Say what kind of contact this is.", 422);
    if (!value.thread === !value.newConversation) {
      throw new Refusal("missing-conversation", "Send the conversation so far as thread, or newConversation: true if there is none.", 422);
    }
  }
  const ask = parseAsk(value, "request");
  const forMessages = /^message(\.|$)/.test(String(ask.kind));
  if (forMessages !== (ask.content.type === "message")) {
    throw invalid(forMessages ? `${ask.kind} is for messages, so content.type must be "message".` : "A message needs a kind that starts with message, such as message.send.");
  }
  refusePlaceholders(ask.content);
  return ask;
}

const FIELD = String.raw`(?:(?:your|their|the|insert|first|last|full|company|recipient|recipient's|client|contact|customer|project|job|business|event)[\s_-]{1,3}){0,3}(?:name|firstname|lastname|company|title|date|time|email|phone|address|amount|price|link|url|topic|role|position|city|todo|tbd|first|last)`;
/** Certain signs of an unfilled template. */
const PLACEHOLDER = new RegExp([
  String.raw`\{\{[^{}\n]{0,80}\}\}|\$\{[^{}\n]{0,80}\}|<%[^%\n]{0,80}%>|\*\|\w{1,40}\|\*|%[A-Z]+(?:_[A-Z]+){1,4}%`,
  String.raw`\[\s{0,3}${FIELD}\s{0,3}\](?!\()|(?<!\w)<\s{0,3}${FIELD}\s{0,3}>|\{\s{0,3}${FIELD}\s{0,3}\}`,
  String.raw`\b(?:hi|hello|hey|dear)\s{1,3}(?:undefined|null|nan)\b`,
].join("|"), "iu");
/** May be a template, may be meant. The person decides. */
const MAYBE_PLACEHOLDER = /\[[A-Za-z][^\]\n]{0,40}\](?!\()|\b(?:TODO|TBD|FIXME)\b/u;

const wordsOf = (content: Message) => `${content.subject ?? ""}\n${content.body}`;
/** The words in an app's own fields. A value shown as code is meant exactly as it is. */
const fieldWords = (content: Fields) => [content.title, ...content.fields.filter(({ format }) => format !== "code").map(({ value }) => value)].join("\n");

/** Everything that is approved, in the compatibility form, so that a full-width 5 is a 5. */
const everythingIn = (content: Content) => (content.type === "message" ? wordsOf(content)
  : content.type === "action" ? [content.title, content.target, content.revision, content.text].join("\n")
  : [content.title, ...content.fields.flatMap(({ label, value }) => [label, value])].join("\n")).normalize("NFKC");

export function refusePlaceholders(content: Content) {
  if (content.type === "action") return;
  const found = PLACEHOLDER.exec(content.type === "fields" ? fieldWords(content) : [wordsOf(content), content.account, ...content.to].join("\n"));
  if (found) throw new Refusal("unfilled-placeholder", `The message still has a placeholder: ${found[0].slice(0, 60)}`, 422);
}

/** Broad on purpose. A false alarm only means that the owner has to approve, and that's the usual case anyway. */
const AMOUNT = String.raw`[$€£¥₹]\s?\d|\b(?:usd|eur|gbp|cad|aud|chf|sek|nok|dkk|inr|jpy)\s?\d|\d\s?(?:[€£¥₹]|(?:usd|eur|gbp|cad|aud|chf|sek|nok|dkk|inr|jpy|(?:\p{L}{2,12}\s)?(?:dollars?|euros?|pounds?|francs?)|bucks)\b)`;
const CODES = [...Intl.supportedValuesOf("currency"), "BTC", "ETH", "USDT", "USDC"].join("|");
/** A currency code in capitals next to a number. */
const CODE_AMOUNT = new RegExp(String.raw`(?<!\p{L})(?:${CODES})\s?\p{N}|\p{N}\s?(?:${CODES})(?!\p{L})`, "u");
const CURRENCY = new RegExp(String.raw`(?!\$)\p{Sc}|\$(?![\w{(])|(?<!\p{L})(?:${CODES})(?!\p{L})`, "u");
const CURRENCY_WORD = /(?<!\p{L})(?:usd|eur|gbp|chf|dollars?|euros?|pounds?|bucks|cents?|francs?|yen|yuan|rupees?|pesos?|kron(?:or|er|a|e)|z[lł]oty(?:ch)?|zł|kr)(?!\p{L})/iu;
const NUMBER = /\p{N}/u;
const MONEY = new RegExp(AMOUNT, "iu");
/**
 * In an action or an app's own fields a currency and a number anywhere count, because they can stand in two fields.
 * Words such as "refund" don't. There are always amounts this misses, so see `mayHoldAmount`.
 */
const namesMoney = (text: string) => MONEY.test(text) || NUMBER.test(text) && (CURRENCY.test(text) || CURRENCY_WORD.test(text));
/** Whether an amount could be in it that no pattern finds. Nothing like that is approved without a person, unless the owner allowed it. */
export const mayHoldAmount = (content: Content) => content.type === "fields" || NUMBER.test(everythingIn(content));
const OFFER = new RegExp([
  AMOUNT,
  String.raw`\b\d[\d.,]{0,12}\s?k\b|\b(?:it|this|that|all|everything|job|work|project)\s(?:for|at)\s\d{2,}|\b(?:would be|costs?|charge|price[ds]?(?:\sat)?|total(?:\sis)?|budget(?:\sof)?)\s(?:is\s|around\s|about\s)?\d{2,}`,
  String.raw`\b\d[\d.,]{0,12}\s?(?:\/|per|an?)\s?(?:hr|hour|day|week|mo|month|year)\b|\d\s?(?:%|percent)\s?(?:off|discount)`,
  String.raw`\b(?:discount|quote|quotation|proposal|flat fee|fixed price|half price|hourly rate|day rate|my rate|our rate|retainer|free of charge|no charge|at no cost|for free|free trial|pro bono|money.back|refund|guarantee|per hour|per month)\b`,
].join("|"), "iu");

/**
 * Characters that show nothing or turn text around. Not line breaks, visible signs of other scripts or the parts of a normal emoji.
 * Votum and web/app.js use the same pattern; test/hidden-characters.json has the cases.
 */
export const HIDDEN = /(?![\n\r\t\u0600-\u0605\u06DD\u070F\u0890\u0891\u08E2\u{110BD}\u{110CD}]|(?<=\p{Extended_Pictographic})[\uFE0E\uFE0F]|(?<=[0-9#*])\uFE0F\u20E3|(?<=\p{Extended_Pictographic}\uFE0F?|\p{Emoji_Modifier})\u200D\p{Extended_Pictographic})[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\u{16FE4}\u{1D159}]/u;

export function warningsFor(ask: Ask): Warning[] {
  const warnings: Warning[] = [];
  const { content, thread } = ask;
  const words = content.type === "message" ? wordsOf(content) : "";
  // The messages themselves count too, in case the app got the flag wrong.
  if (thread?.unanswered || thread?.messages.at(-1)?.mine) warnings.push("unanswered");
  if (ask.offer || (content.type === "message" ? OFFER.test(words) || CODE_AMOUNT.test(words) : namesMoney(everythingIn(content)))) warnings.push("offer");
  if (MAYBE_PLACEHOLDER.test(content.type === "fields" ? fieldWords(content) : words)) warnings.push("placeholder");
  if (HIDDEN.test(everyText(ask).join(" "))) warnings.push("hidden-characters");
  if (ask.checks?.some((check) => !check.passed)) warnings.push("failed-check");
  return warnings;
}

export function everyText(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return value && typeof value === "object" ? Object.values(value).flatMap(everyText) : [];
}
