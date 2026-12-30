const $ = (id) => document.getElementById(id);

/** Builds an element. Text always goes in as text, because every request can hold words an agent wrote. */
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node && key !== "list" && key !== "form") node[key] = value;
    else node.setAttribute(key, value === true ? "" : value);
  }
  node.append(...children.flat(Infinity).filter((child) => child !== undefined && child !== null && child !== false));
  return node;
}

/** The same pattern as in src/content.ts. */
const HIDDEN = /(?![\n\r\t\u0600-\u0605\u06DD\u070F\u0890\u0891\u08E2\u{110BD}\u{110CD}]|(?<=\p{Extended_Pictographic})[\uFE0E\uFE0F]|(?<=[0-9#*])\uFE0F\u20E3|(?<=\p{Extended_Pictographic}\uFE0F?|\p{Emoji_Modifier})\u200D\p{Extended_Pictographic})[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800\u{16FE4}\u{1D159}]/gu;

/** Text as it is, with characters that would show nothing or turn the text around written out. */
function plain(text) {
  const parts = [];
  let end = 0;
  for (const { 0: character, index } of String(text).matchAll(HIDDEN)) {
    const code = character.codePointAt(0).toString(16).toUpperCase().padStart(4, "0");
    parts.push(text.slice(end, index), h("mark", { title: "A hidden character" }, `U+${code}`));
    end = index + character.length;
  }
  return [...parts, String(text).slice(end)];
}

async function api(method, path, body) {
  let response;
  let answer;
  try {
    response = await fetch(path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body && JSON.stringify(body) });
    answer = await response.json();
  } catch {
    throw Object.assign(new Error(lost(method, path)), { code: "offline" });
  }
  if (!response.ok) throw Object.assign(new Error(answer.error?.message ?? lost(method, path)), { code: answer.error?.code });
  return answer;
}
/** What to say without an answer: a change may have been made all the same. */
function lost(method, path) {
  if (method === "GET" || /\/(challenge|begin)$/.test(path)) return "Human Review can't be reached. Nothing was approved.";
  const next = path.endsWith("/answer") ? "Look in History before you answer again." : "Load the page again to see.";
  return `Human Review didn't confirm this, so it isn't known whether it was done. ${next}`;
}
const post = (path, body = {}) => api("POST", path, body);

// ---- passkeys

const bytes = (text) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const base64url = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function sign({ challengeId, publicKey, proofType }) {
  let credential;
  try {
    credential = await navigator.credentials.get({ publicKey: {
      ...publicKey, challenge: bytes(publicKey.challenge),
      allowCredentials: publicKey.allowCredentials?.map((item) => ({ ...item, id: bytes(item.id) })),
    } });
  } catch (error) {
    throw passkeyProblem(error);
  }
  const { clientDataJSON, authenticatorData, signature, userHandle } = credential.response;
  return {
    type: proofType, challengeId, credentialId: base64url(credential.rawId), clientDataJSON: base64url(clientDataJSON),
    authenticatorData: base64url(authenticatorData), signature: base64url(signature), userHandle: userHandle ? base64url(userHandle) : null,
  };
}

async function createPasskey(publicKey) {
  try {
    const credential = await navigator.credentials.create({ publicKey: {
      ...publicKey, challenge: bytes(publicKey.challenge), user: { ...publicKey.user, id: bytes(publicKey.user.id) },
      excludeCredentials: publicKey.excludeCredentials?.map((item) => ({ ...item, id: bytes(item.id) })),
    } });
    const { clientDataJSON, attestationObject } = credential.response;
    return {
      id: credential.id, rawId: base64url(credential.rawId), type: credential.type,
      response: { clientDataJSON: base64url(clientDataJSON), attestationObject: base64url(attestationObject), transports: credential.response.getTransports?.() ?? [] },
    };
  } catch (error) {
    throw passkeyProblem(error);
  }
}

function passkeyProblem(error) {
  if (error.name === "NotAllowedError") return Object.assign(new Error("The passkey was cancelled or took too long. Nothing was approved."), { code: "cancelled" });
  if (error.name === "InvalidStateError") return new Error("This device already has a passkey here.");
  return new Error(`The passkey didn't work: ${error.message}`);
}

// ---- small pieces

let me = null;
let render = 0;

/** It stays until the next press or page: one that goes away by itself would move the text under the reader. */
function notice(message, kind = "") {
  const line = message ? h("p", { className: `notice ${kind}` }, message) : "";
  $("notice").replaceChildren(line);
  // Only for a screen reader, which has said it by then.
  if (kind === "hide") setTimeout(() => line.remove(), 5000);
}

let wrongs = 0;
/** Says what went wrong in a form right under the field it is about, or above its buttons. */
function wrongIn(form, { message, field }) {
  const input = field && form.elements[field];
  const line = h("p", { className: "wrong", id: `wrong-${wrongs += 1}`, role: "alert" }, message);
  if (input instanceof HTMLInputElement) {
    input.closest("label").after(line);
    input.setAttribute("aria-invalid", "true");
    input.setAttribute("aria-describedby", line.id);
    input.focus();
  } else [...form.querySelectorAll("button:not([type=button])")].at(-1).before(line);
}
/** Names the field that a refusal is about. */
const about = (field) => (error) => { throw error.code === "proof-refused" ? Object.assign(error, { field }) : error; };
function rightAgain(form) {
  form.querySelector(".wrong")?.remove();
  for (const input of form.querySelectorAll("[aria-invalid]")) for (const name of ["aria-invalid", "aria-describedby"]) input.removeAttribute(name);
}

/** Runs an action once per press, and shows what went wrong next to nothing else. */
const press = (work) => async (event) => {
  event.preventDefault?.();
  const button = event.submitter ?? event.currentTarget;
  if (button.getAttribute("aria-busy") === "true") return;
  button.setAttribute("aria-busy", "true");
  // "Read on" only moves the page. Without the message, the text would jump first.
  if (!button.matches(".actions .primary:not(.ready)")) notice("");
  if (event.type === "submit") rightAgain(event.target);
  try {
    await work(event);
  } catch (error) {
    if (error.code === "signed-out") { me = null; go("/"); }
    const form = event.type === "submit" && !event.target.closest(".actions") && event.target;
    if (!form?.isConnected || error.code === "signed-out") return notice(error.message, "bad");
    notice("");
    wrongIn(form, error);
  } finally {
    button.removeAttribute("aria-busy");
  }
};

const when = (time) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(time));
const time = (at) => h("time", { dateTime: new Date(at).toISOString(), title: when(at) }, ago(at));
/** The exact time as well, for a record. */
const moment = (at) => [time(at), ` (${when(at)})`];
setInterval(() => document.querySelectorAll("time").forEach((node) => { node.textContent = ago(Date.parse(node.dateTime)); }), 10_000);
function ago(at) {
  const seconds = Math.round((at - Date.now()) / 1000);
  const [size, unit] = Math.abs(seconds) < 60 ? [1, "second"] : Math.abs(seconds) < 3600 ? [60, "minute"] : Math.abs(seconds) < 86400 ? [3600, "hour"] : [86400, "day"];
  return new Intl.RelativeTimeFormat(undefined, { numeric: "auto", style: "short" }).format(Math.trunc(seconds / size), unit);
}
const duration = (seconds) => {
  if (seconds === 0) return "at once";
  const [size, unit] = seconds % 86400 === 0 ? [86400, "day"] : seconds % 3600 === 0 ? [3600, "hour"] : seconds % 60 === 0 ? [60, "minute"] : [1, "second"];
  return `${seconds / size} ${unit}${seconds === size ? "" : "s"}`;
};
const STATES = {
  pending: "Waiting", approved: "Approved", denied: "Refused", expired: "Expired", cancelled: "Cancelled", replaced: "Edited", used: "Used",
};
const VOTUM_STATES = { ...STATES, abstained: "Abstained", overruled: "Let through", replaced: "Replaced", altered: "Altered" };
/** The other answer to "let it go ahead anyway?". */
const saidNo = (person) => `${person === me.person ? "You" : person} kept it blocked`;
const pill = (entry) => {
  const no = entry.state === "denied" && (entry.asks ?? entry.request?.asks) === "overrule";
  const text = no ? saidNo(entry.decision?.person ?? entry.people[0]) : entry.result ? { sent: "Sent", failed: "Failed", unknown: "Result unknown" }[entry.result.outcome] : (entry.votum ? VOTUM_STATES : STATES)[entry.state] ?? entry.state;
  const tone = entry.result?.outcome === "sent" || ["approved", "used", "overruled"].includes(entry.state) && !entry.result ? "good" : entry.state === "pending" ? "wait" : ["replaced", "abstained"].includes(entry.state) ? "" : "bad";
  return h("span", { className: `pill ${tone}` }, h("span", { className: tone === "wait" && "clock", ariaHidden: "true" }, { good: "✓", wait: "", bad: "✕" }[tone] ?? "→"), ` ${text}`);
};
const CHANNELS = { email: "Email", linkedin: "LinkedIn message" };
/** Where a public comment appears. */
const PLACES = { linkedin: "LinkedIn" };
/** The key comes from outside, so it can be `constructor`. */
const nameOf = (names, key) => Object.hasOwn(names, key) ? names[key] : key;
const titleOf = ({ content }) => content.type === "message"
  ? `${nameOf(CHANNELS, content.channel)} to ${content.to[0]}${content.to.length > 1 ? ` and ${content.to.length - 1} more` : ""}`
  : content.type === "comment" ? `Public comment on ${nameOf(PLACES, content.channel)} under a post by ${content.author}` : content.title;
/** Marks what everyone can read, so it never passes for a private message. */
const publicTag = () => h("span", { className: "tag public" }, "Public");
const field = (label, ...value) => h("div", { className: "field" }, h("dt", {}, label), h("dd", {}, value));

// ---- frame

function frame() {
  const page = shown.split("/")[1];
  const route = !["r", "votum", "portunus"].includes(page) ? page : $("main").querySelector(".single") ? "history" : "";
  if (!me?.person) return $("top").replaceChildren(h("a", { className: "brand", href: "/" }, h("img", { src: "/icon.svg", alt: "", width: 28, height: 28 }), "Human Review"));
  const link = (href, text) => h("a", { href, ...(route === href.slice(1) && { "aria-current": "page" }) }, text);
  $("top").replaceChildren(
    h("a", { className: "brand", href: "/" }, h("img", { src: "/icon.svg", alt: "", width: 28, height: 28 }), h("span", {}, "Human Review")),
    h("nav", { "aria-label": "Main" }, link("/", "Waiting"), link("/history", "History"), link("/settings", "Settings")),
    me.stopped ? "" : h("button", { className: "stop", type: "button", onclick: press(stopAll), title: "Blocks every send at once, even what you approved" }, "Stop all"),
  );
}

async function stopAll() {
  notice("Stopping…");
  setStops(await post("/api/stop"));
  await show();
  // The banner says it to the eye.
  notice(stopText(), "hide");
}

const setStops = ({ stopped, votumStop }) => Object.assign(me, { stopped, votumStop });
/** Not from a page that has been left: what it says may be from before a stop. */
const stopsFrom = async (answer, turn = render) => {
  const state = await answer;
  if (turn === render) setStops(state);
  return state;
};
/** Also if nobody knows. */
const votumRuns = () => me.votumStop && !me.votumStop.stopped;

const stopText = () => !votumRuns() ? "Everything is stopped." : me.votumStop.stopped === false ? "Votum is NOT stopped." : "Votum may not be stopped.";
const stoppedBanner = () => me.stopped && h("section", { className: "banner bad", "aria-label": "Stopped" },
  votumRuns()
    ? h("p", {}, h("strong", {}, `${stopText()} `),
      `Messages and comments approved through Votum may still be sent. ${me.votumStop.problem ? `${me.votumStop.problem} ` : ""}Human Review itself is stopped: by ${me.stopped.by}, `, time(me.stopped.at), ".")
    : h("p", {}, h("strong", {}, `${stopText()} `), `By ${me.stopped.by}, `, time(me.stopped.at), ". Nothing can be sent, not even what you approved.",
      me.votumStop && " Votum is stopped too. It stays stopped until you run votum resume on its computer."),
  votumRuns() && h("button", { className: "danger", type: "button", onclick: press(stopAll) }, "Stop Votum again"),
  me.owner ? h("button", { type: "button", onclick: press(async () => {
    const proof = await sign(await post("/api/resume/challenge"));
    await post("/api/resume", { proof });
    notice(!me.votumStop ? "Resumed." : votumRuns() ? "Resumed." : "Human Review is resumed. Votum stays stopped until you run votum resume on its computer.");
    me.stopped = null;
    await show();
  }) }, "Resume with passkey") : h("p", {}, "Only the owner can resume."));

// ---- sign in and enrol

function signInPage() {
  const saved = localStorage.getItem("person") ?? "";
  return h("section", { className: "narrow" },
    h("h1", {}, "Sign in"),
    h("p", { className: "lead" }, "Here you read what your agents want to send, and approve or refuse it. Your passkey proves that it's you."),
    h("form", { onsubmit: press(async (event) => {
      const person = new FormData(event.target).get("person").trim();
      const { nonce, ...challenge } = await post("/api/sign-in/begin", { person }).catch(about("person"));
      await post("/api/sign-in/finish", { person, nonce, proof: await sign(challenge) });
      localStorage.setItem("person", person);
      await start();
    }) },
      h("label", {}, "Email or name", h("input", { name: "person", value: saved, required: true, autocomplete: "username webauthn", autocapitalize: "none", spellcheck: false, placeholder: "you@example.com" })),
      h("button", { className: "primary" }, "Sign in with passkey")),
    h("p", {}, h("a", { href: "/enrol" }, "Set up a passkey on this device")));
}

/**
 * A link from `human-review start` or an invitation brings its code after #, which the browser never sends. The page takes
 * it once and removes it from the address, so it isn't in the history or a bookmark.
 */
const fromLink = new URLSearchParams(location.hash.slice(1));
if (fromLink.has("code")) history.replaceState(null, "", location.pathname);
const OLD_LINK = "This link was good for one setup, within 10 minutes. In your Terminal, run human-review start again.";

function enrolPage() {
  const person = fromLink.get("person") ?? localStorage.getItem("person") ?? "";
  const code = fromLink.get("code");
  const builtIn = me?.passkeys === "built-in";
  return h("section", { className: "narrow" },
    h("h1", {}, "Set up a passkey"),
    code
      ? h("p", { className: "lead" }, `A passkey for ${person} on this device. The link works once, within 10 minutes.`)
      : builtIn
        ? h("p", { className: "lead" }, "You need a link for this. Signed in on a device that has a passkey, open Settings and add a passkey; or ask the owner for a link.")
        : h("ol", {},
          h("li", {}, "On the computer that runs Portunus, run ", h("code", {}, "portunus passkey enroll-code --person <name>"), "."),
          h("li", {}, "Type the code here within 10 minutes.")),
    (code || !builtIn) && h("form", { onsubmit: press(async (event) => {
      const typed = Object.fromEntries([...new FormData(event.target)].map(([key, value]) => [key, value.trim()]));
      const input = code ? { person, code } : typed;
      const { registrationId, publicKey } = await post("/api/enrol/begin", input).catch(about(code ? undefined : "code"));
      await post("/api/enrol/finish", { ...input, registrationId, credential: await createPasskey(publicKey) });
      fromLink.delete("code");
      localStorage.setItem("person", input.person);
      go("/");
      notice("This device has a passkey now. Sign in with it.");
    }) },
      !code && h("label", {}, "Name, exactly as in the command", h("input", { name: "person", value: person, required: true, autocomplete: "username", autocapitalize: "none", spellcheck: false })),
      !code && h("label", {}, "Code", h("input", { name: "code", required: true, autocomplete: "one-time-code", autocapitalize: "characters", spellcheck: false, className: "mono" })),
      h("button", { className: "primary" }, "Create passkey")),
    h("p", {}, h("a", { href: "/" }, "Back to sign in")));
}

// ---- setup

/** Where setup is. The name is kept until the passkey is made; after that the service knows the owner. */
const setup = { step: "name", name: "" };
const SAMPLE = {
  type: "message", channel: "email", account: "you@example.com", to: ["ben@example.com"], subject: "Your table for six on Friday",
  body: "Hi Ben,\n\nYour table for six is booked for Friday at 7 pm. We look forward to seeing you.\n\nBest wishes",
};
const stepOf = (number, title) => [h("p", { className: "meta step" }, `Step ${number} of 4`), h("h1", {}, title)];

function setupPage() {
  const code = fromLink.get("code");
  if (setup.step === "name" || setup.step === "passkey") {
    if (!code) {
      return h("section", { className: "narrow" }, h("h1", {}, "Set up Human Review"),
        h("p", { className: "lead" }, "Open this page with the link from your Terminal. Run this yourself, not in an agent's app:"),
        h("pre", {}, h("code", {}, "human-review start")));
    }
  }
  if (setup.step === "name") {
    return h("section", { className: "narrow" }, stepOf(1, "Your name"),
      h("p", { className: "lead" }, "How should Human Review call you? Agents never see it. You become the owner: the one who approves."),
      h("form", { onsubmit: press(async (event) => {
        setup.name = new FormData(event.target).get("name").trim();
        setup.step = "passkey";
        await show();
      }) },
        h("label", {}, "Your name", h("input", { name: "name", value: setup.name, required: true, autocomplete: "name", maxLength: 200 })),
        h("button", { className: "primary" }, "Next")));
  }
  if (setup.step === "passkey") {
    const can = "PublicKeyCredential" in window;
    return h("section", { className: "narrow" }, stepOf(2, "Your passkey"),
      h("p", { className: "lead" }, "A passkey proves it's you, with Touch ID, Windows Hello, your PIN or a security key. Every approval asks for it."),
      can
        ? h("form", { onsubmit: press(async () => {
          const begun = await post("/api/setup/begin", { name: setup.name, code }).catch(setupProblem);
          await post("/api/setup/finish", { name: setup.name, code, registrationId: begun.registrationId, credential: await createPasskey(begun.publicKey).catch(cancelled) })
            .catch(setupProblem);
          fromLink.delete("code");
          localStorage.setItem("person", setup.name);
          me = await signedIn();
          setup.step = "sample";
          await show();
        }) },
          h("button", { className: "primary" }, "Make my passkey"))
        : h("p", { className: "wrong" }, "This browser can't make a passkey here. Use Chrome, Edge or Safari, or a security key."),
      h("p", { className: "meta" }, "This passkey works only on this computer, at localhost. You add your phone later."),
      h("p", {}, h("button", { type: "button", className: "small", onclick: press(async () => { setup.step = "name"; await show(); }) }, "Back")));
  }
  if (setup.step === "sample") {
    return h("section", { className: "narrow wide" }, stepOf(3, "A sample request"),
      h("p", { className: "lead" }, "This is what you'll see when an agent wants to send something. Read it, then approve it with your passkey."),
      h("article", { className: "request" }, h("p", {}, h("span", { className: "tag public" }, "Sample, nothing is sent")),
        h("h2", {}, "Reply to Ben: your table for six on Friday"), contentOf(SAMPLE)),
      h("form", { onsubmit: press(async () => {
        const { nonce, ...challenge } = await post("/api/sample/challenge");
        await post("/api/sample", { nonce, proof: await sign(challenge).catch(cancelled) });
        setup.step = "done";
        await show();
      }) },
        h("button", { className: "primary" }, "Approve with passkey")),
      h("p", {}, h("button", { type: "button", className: "small", onclick: press(async () => { setup.step = "done"; await show(); }) }, "Skip")));
  }
  return h("section", { className: "narrow" }, stepOf(4, "Done"),
    h("p", { className: "lead" }, "Human Review is ready. It starts when you log in, and agents wait here for your approval."),
    h("ul", { className: "next" },
      h("li", {}, h("a", { href: "https://mdostal.github.io/human-review/devices.html", target: "_blank", rel: "noopener noreferrer" }, "Add my phone"), h("small", {}, " For now Human Review works on this computer only. This shows how to reach it from your phone and other computers, when you want.")),
      h("li", {}, h("a", { href: "/settings" }, "Connect an app"), h("small", {}, " Give an agent a token, in Settings.")),
      h("li", {}, h("a", { href: "/settings" }, "Settings"), h("small", {}, " More people, a second passkey, Portunus. All off until you switch them on."))),
    h("p", {}, h("button", { className: "primary", type: "button", onclick: press(async () => { setup.step = "name"; go("/"); }) }, "Go to Waiting")));
}

/** What a refusal during setup means for the person. */
const setupProblem = (error) => {
  if (error.code === "proof-refused" && /code/.test(error.message)) error.message = OLD_LINK;
  if (error.code === "set-up-already") error.message = "Human Review is set up. Sign in with your passkey.";
  throw error;
};
const cancelled = (error) => {
  if (error.code === "cancelled") error.message = "Nothing was saved. Try again when you're ready.";
  throw error;
};
/** The service takes over from the setup page a moment after the passkey is stored. */
async function signedIn() {
  for (let tries = 0; tries < 30; tries += 1) {
    const now = await api("GET", "/api/me").catch(() => null);
    if (now?.person) return now;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Your passkey is saved, but the page didn't sign in. Load the page again and sign in with it.");
}

// ---- queue

const SHORT_WARNINGS = { unanswered: "No answer yet", offer: "Offer or money", placeholder: "Placeholder", "hidden-characters": "Hidden characters", "failed-check": "Check failed", altered: "Altered" };
const shortWarnings = (warnings = []) => warnings.map((warning) => SHORT_WARNINGS[warning] ?? "Warning").filter((word, index, all) => all.indexOf(word) === index).join(", ");

const itemsOf = ({ waiting, votum, portunus = { requests: [] } }) => [
  ...waiting.map((entry) => ({ href: `/r/${entry.request.requestId}`, id: entry.request.requestId, title: titleOf(entry.request), kind: entry.request.content.subject || nameOf(KINDS, entry.request.kind), at: entry.request.createdAt, warned: shortWarnings(entry.request.warnings),
    app: entry.app, kindOf: entry.request.kind, warnings: entry.request.warnings ?? [], entry })),
  ...votum.requests.map((item) => ({ href: `/votum/${item.requestHash}`, id: item.requestHash, title: votumTitle(item), kind: `Votum · ${item.altered ? "changed in the log" : item.request.message?.subject || nameOf(KINDS, item.request.subject?.action ?? "Unknown format")}`, at: Date.parse(item.request.createdAt), warned: item.altered ? "Altered" : item.problem ? "Can't be shown" : shortWarnings(item.request.warnings), isPublic: !item.problem && !!item.request.comment,
    app: "Votum", kindOf: item.request.subject?.action ?? "", warnings: item.altered ? ["altered"] : item.problem ? ["cant-show"] : item.request.warnings ?? [], votum: item })),
  ...portunus.requests.map((item) => ({ href: `/portunus/${item.requestHash}`, id: item.requestHash, title: portunusTitle(item), kind: `Portunus · ${item.problem ? "Unknown format" : item.request.item.reference}`, at: item.request.createdAt * 1000, warned: item.problem && "Can't be shown",
    app: "Portunus", kindOf: item.request.kind, warnings: item.problem ? ["cant-show"] : [], portunus: item })),
];

/** Which waiting requests the list shows. It holds while the page is open, and the list says how many it leaves out. */
const only = { app: "", kind: "", warning: "" };
const ANY_WARNING = "*";
const NO_WARNING = "-";
const warningName = (warning) => warning === "cant-show" ? "Can't be shown" : SHORT_WARNINGS[warning] ?? plainText(warning);
const matches = (item) => (!only.app || item.app === only.app) && (!only.kind || item.kindOf === only.kind)
  && (!only.warning || (only.warning === ANY_WARNING ? item.warnings.length > 0 : only.warning === NO_WARNING ? !item.warnings.length : item.warnings.includes(only.warning)));
/** For an option, which can only hold text: hidden characters written out, as on the rest of the page. */
const plainText = (text) => String(text).replace(HIDDEN, (character) => `U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`);

/** The requests that came after the one just answered, then those before it. The next one shown is the first of them still waiting. */
let upNext = null;
let listed = [];
const answered = (id) => {
  const index = listed.indexOf(id);
  upNext = index < 0 ? null : [...listed.slice(index + 1), ...listed.slice(0, index).reverse()];
};

function filtersOf(items, shownCount) {
  const options = (name, values, text) => {
    const all = [...new Set([...values, only[name]].filter(Boolean))].sort((a, b) => text(a).localeCompare(text(b)));
    return h("select", { name, onchange: (event) => filterBy(name, event.target.value) },
      h("option", { value: "", selected: !only[name] }, "All"),
      name === "warning" && [h("option", { value: ANY_WARNING, selected: only.warning === ANY_WARNING }, "Any warning"), h("option", { value: NO_WARNING, selected: only.warning === NO_WARNING }, "No warning")],
      all.filter((value) => value !== ANY_WARNING && value !== NO_WARNING).map((value) => h("option", { value, selected: only[name] === value }, text(value))));
  };
  const on = Object.values(only).some(Boolean);
  // Folded while nothing is filtered, so a phone shows the request first.
  return h("details", { className: "add waiting", open: on },
    h("summary", {}, on ? `Filter: ${shownCount} of ${items.length} shown` : "Filter"),
    h("div", { className: "filters", role: "group", "aria-label": "Filter the waiting requests" },
      h("label", {}, "App", options("app", items.map((item) => item.app), plainText)),
      h("label", {}, "Kind", options("kind", items.map((item) => item.kindOf), (kind) => kind ? plainText(nameOf(KINDS, kind)) : "Unknown format")),
      h("label", {}, "Warning", options("warning", items.flatMap((item) => item.warnings), warningName)),
      on && h("button", { type: "button", onclick: () => filterBy() }, "Show all")));
}

/** A new filter starts the list from its top, and the focus stays where it was. */
async function filterBy(name, value) {
  if (name) only[name] = value; else Object.assign(only, { app: "", kind: "", warning: "" });
  upNext = null;
  if (location.pathname !== "/") history.pushState(null, "", "/");
  await show();
  document.querySelector(`.waiting [name="${name ?? "app"}"]`)?.focus();
}

async function queuePage(id) {
  const turn = render;
  const queue = await stopsFrom(api("GET", "/api/queue"));
  // Another page was opened meanwhile. This one must not change its address.
  if (turn !== render) return;
  news = JSON.stringify([queue, me]);
  const all = itemsOf(queue);
  const items = all.filter(matches);
  const problem = [queue.votum.problem && h("p", { className: "banner wait" }, `Requests from Votum are missing here. ${queue.votum.problem}`),
    queue.portunus?.problem && h("p", { className: "banner wait" }, `Requests from Portunus are missing here. ${queue.portunus.problem}`),
    me.mail?.problem && h("p", { className: "banner bad", role: "alert" }, "An email to you couldn't be sent, ", time(me.mail.problemAt), `: ${me.mail.problem} Nothing was answered. Requests still wait here.`)];
  const filters = all.length > 1 && filtersOf(all, items.length);
  listed = items.map((item) => item.id);
  const after = !id && upNext?.map((next) => items.find((item) => item.id === next)).find(Boolean);
  upNext = null;
  // Its own address, so that news can't put another request under the reader.
  if (after) { history.replaceState(null, "", after.href); shown = location.pathname; }
  // One that the filter leaves out is still shown when it is asked for by its address.
  const current = after || (id ? all.find((item) => item.id === id) : items[0]);
  const index = items.indexOf(current);
  if (!current) {
    if (id && location.pathname.startsWith("/portunus/")) return portunusGone();
    if (id) return location.pathname.startsWith("/votum/") ? votumPage(id) : requestPage(id);
    if (all.length) return [problem, filters, h("section", { className: "empty" },
      h("h1", {}, "Nothing waiting matches"),
      h("p", {}, `${all.length} waiting ${all.length === 1 ? "request doesn't" : "requests don't"} match the filter.`),
      h("button", { type: "button", onclick: () => filterBy() }, "Show all"))];
    return [problem, h("section", { className: "empty" },
      h("img", { src: "/icon.svg", alt: "", width: 56, height: 56 }),
      h("h1", {}, "Nothing is waiting"),
      firstSteps(queue.setup) ?? h("p", {}, "When an agent wants to send something, it shows up here."))];
  }
  const filtered = items.length < all.length;
  // Outside the filter, "Next" goes to its first request and "Previous" to its last.
  const next = items[(index + 1) % items.length];
  const previous = index < 0 ? items.at(-1) : items.at(index - 1);
  const moves = items.length > 1 || (index < 0 && items.length > 0);
  return [problem, filters, h("div", { className: "queue" },
    h("nav", { className: "rail", "aria-label": "Waiting requests" },
      h("h2", {}, filtered ? `${items.length} of ${all.length} waiting` : `${items.length} waiting`),
      h("ol", {}, items.map((item) => h("li", {}, h("a", { href: item.href, ...(item === current && { "aria-current": "true" }) },
        h("span", { className: "what" }, plain(item.title)), h("span", { className: "meta" }, item.isPublic && publicTag(), plain(item.kind), " · ", time(item.at)),
        item.warned && h("span", { className: "meta flag" }, h("span", { ariaHidden: "true" }, "⚠\uFE0E "), item.warned))))),
      index < 0 && h("p", { className: "meta" }, "The one shown isn't in the filter."),
      moves && !keysOff() && h("p", { className: "keys" }, h("kbd", {}, "j"), " next ", h("kbd", {}, "k"), " previous ", h("kbd", {}, "g"), " first", all.length > 1 && [" ", h("kbd", {}, "/"), " filter"])),
    h("div", {},
      moves && h("nav", { className: "step", "aria-label": "Requests one by one" },
        h("a", { href: items[0].href, rel: "first", hidden: true }, "First"), h("a", { href: previous.href, rel: "prev" }, "Previous"), h("span", {}, index < 0 ? "Not in the filter" : `${index + 1} of ${items.length}`),
        h("a", { href: next.href, rel: "next" }, "Next")),
      current.portunus ? portunusRequest(current.portunus) : current.votum ? (current.votum.altered ? votumAltered(current.votum) : votumRequest(current.votum)) : request(current.entry)))];
}

/** Until everything is set up. Each step that isn't done says how to do it, here if it can. With Votum, Votum files the requests. */
function firstSteps({ push, apps, asked }) {
  const steps = [
    ["A passkey on this device", true],
    ["Notifications on this device", push, "PushManager" in window
      ? h("button", { className: "small", type: "button", onclick: press(async () => { await turnOnPush(); await show(); }) }, "Turn on")
      : h("small", {}, "This browser can't show them here. On an iPhone, add this page to the Home Screen first and open it from there.")],
    !me.votum && ["An app that wants to send", apps, me.owner ? h("a", { href: "/settings" }, "Add it in Settings") : h("small", {}, "The owner adds it.")],
    !me.votum && ["A first request", asked, h("a", { href: "https://github.com/mdostal/human-review/blob/main/guide/api.md", target: "_blank", rel: "noopener noreferrer" }, "How an app asks")],
  ].filter(Boolean);
  if (steps.every(([, done]) => done)) return null;
  return h("section", { className: "card", "aria-labelledby": "first-steps" }, h("h2", { id: "first-steps" }, "First steps"),
    h("ol", { className: "setup" }, steps.map(([what, done, how]) => h("li", { className: done ? "done" : "" }, what, !done && how))));
}

async function requestPage(id) {
  return h("div", { className: "single" }, h("p", {}, h("a", { href: "/history" }, "Back to history")), request(await api("GET", `/api/requests/${id}`)));
}

// ---- one request

const WARNINGS = {
  unanswered: "Your last message in this conversation has no answer yet.",
  offer: "This looks like an offer or names an amount of money. The owner has to approve it too.",
  placeholder: "This may hold a placeholder that nobody filled in.",
  "hidden-characters": "This holds hidden characters. They are written out below.",
  "failed-check": "The app's own check failed. See below.",
};

/** The person's own messages that nobody has answered come first on the page, whole, right in the warning about them. */
const unansweredOf = (thread) => { const messages = thread?.messages ?? []; return messages.slice(messages.findLastIndex((message) => !message.mine) + 1); };
/** What is new comes before the conversation. Only if something is unanswered and the warning can't show it, the conversation comes first. */
const inOrder = ({ warnings = [], thread }, content, conversation) => {
  const warned = warnings.includes("unanswered");
  return (warned || thread?.unanswered) && !(warned && unansweredOf(thread).length) ? [conversation, content] : [content, conversation];
};

const warningsOf = (warnings = [], words, thread) => warnings.length > 0
  && h("ul", { className: "warnings", "aria-label": "Warnings" }, warnings.map((warning) => h("li", {}, words[warning] ?? plain(warning),
    warning === "unanswered" && unansweredOf(thread).map((message) => h("blockquote", {}, plain(message.text), h("span", { className: "meta" }, " · ", plain(message.at)))))));

/** Votum's own policy says who may approve an offer. */
const VOTUM_WARNINGS = { ...WARNINGS, offer: "This looks like an offer or names a price." };

const ACCEPT = {
  unanswered: "Your last message is still unanswered.",
  placeholder: "The words in brackets stay as they are.",
  "failed-check": "A check failed.",
};

/** After "Back", the focus is on the button that was pressed before. */
const focusOn = (bar, text) => [...bar.querySelectorAll("button")].find((button) => button.textContent === text)?.focus({ preventScroll: true });

/** Some warnings need a second press. "Back" comes first, and a quick second tap does nothing, so nobody gets here and through by accident. */
function askAgain(bar, warnings, back, approve) {
  const text = h("p", { className: "accept", tabIndex: -1 }, warnings.map((warning) => [ACCEPT[warning] ?? ["Votum warns: ", plain(warning)], " "]));
  const from = performance.now() + 500;
  const stay = h("button", { type: "button", onclick: () => { back(); bar.querySelector("button").focus(); } }, "Back");
  bar.replaceChildren(text, h("div", { className: "buttons" }, stay,
    h("button", { className: "primary ready", type: "button", onclick: press(async (event) => {
      if (event.timeStamp <= from) return;
      // The passkey is asked now, and going back wouldn't stop that.
      stay.disabled = true;
      // It didn't work, so refusing has to be possible again at once.
      try { await approve(); } catch (error) { back(); bar.querySelector("button").focus(); throw error; }
    }) }, "Approve anyway")));
  text.focus();
}

/** Each on its own line, because one odd entry could look like two. */
const people = (list) => list.map((person) => h("span", { className: "one" }, plain(person)));

/** One of an app's own fields. Every value is plain text; a long one keeps its lines. */
const ownField = ({ label, value, format }) => field(plain(label), format === "code"
  ? h("code", { className: "exact" }, plain(value))
  : /\n/.test(value) || value.length > 120 ? h("div", { className: "body" }, plain(value)) : plain(value));

function contentOf(content) {
  if (content.type === "fields") return h("section", { className: "card" }, h("h2", {}, "The app's own fields"),
    h("p", { className: "meta" }, "The app chose these names itself. This is not a message."), h("dl", {}, content.fields.map(ownField)));
  if (content.type === "action") {
    return h("section", { className: "card" }, h("dl", {}, field("Target", plain(content.target)), content.revision && field("Exact version", h("code", {}, plain(content.revision)))),
      content.text && h("div", { className: "body" }, plain(content.text)), content.changes && changesOf(content));
  }
  return h("section", { className: "card", "aria-label": "Message" },
    h("dl", {}, field("From", plain(content.account)), field("To", people(content.to)), content.cc?.length > 0 && field("Copy to", people(content.cc)), content.subject !== undefined && field("Subject", h("strong", {}, plain(content.subject)))),
    h("div", { className: "body" }, plain(content.body)),
    content.attachments?.length > 0 && h("ul", { className: "files" }, content.attachments.map((file) => h("li", {}, plain(file.name), ` (${Math.max(1, Math.round((file.bytes ?? file.size) / 1024))} KB) `, h("code", { className: "address" }, file.sha256)))));
}

const DIFF_LINES = { "@": "hunk", "+": "added", "-": "removed", "\\": "note" };
const LINE_ENDS = { " ": ["SP", "A space"], "\t": ["TAB", "A tab"], "\r": ["CR", "A carriage return"] };
/** One line of a diff. What stands at its end and can't be seen is written out, so that a change of it shows. */
const diffLine = (text) => {
  // From the back: a pattern with "$" can take seconds on a long run of spaces in the middle of a line.
  let end = text.length;
  while (end > 1 && /[\p{Zs}\t\r]/u.test(text[end - 1])) end -= 1;
  return h("div", { className: DIFF_LINES[text[0]] ?? "same" }, plain(text.slice(0, end)), [...text.slice(end).matchAll(/(.|\r)\1*/gu)].map(([run, character]) => {
    const [short, title] = LINE_ENDS[character] ?? [`U+${character.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}`, "A kind of space"];
    return h("mark", { title: `${title} at the end of the line` }, run.length > 1 ? `${short} ×${run.length}` : short);
  }));
};

/** Every changed line, file by file. They are what is approved, together with the commit. */
function changesOf({ changes, revision }) {
  const lines = changes.flatMap(({ patch }) => patch.split("\n"));
  const count = (sign) => lines.filter((text) => text[0] === sign).length;
  return h("section", { className: "patches", "aria-label": "The changed lines" }, h("h2", {}, "The changed lines"),
    h("p", { className: "meta" }, `${changes.length} ${changes.length === 1 ? "file" : "files"}, ${count("+")} added and ${count("-")} removed lines, in `, h("code", {}, plain(revision)),
      ". You approve exactly these lines and this commit. The app chose the files: the commit can hold more, such as pictures or files that only got a new name."),
    changes.map(({ file, previousFile, patch }) => h("section", { className: "file" },
      h("h3", {}, h("code", {}, plain(file))), previousFile && h("p", { className: "meta" }, "Renamed from ", h("code", {}, plain(previousFile))),
      h("div", { className: "diff" }, patch.split("\n").map(diffLine)))));
}

const threadOf = (thread) => thread && h("section", { className: "thread" }, h("h2", {}, "Conversation so far"), h("p", { className: "meta" }, "The message goes into ", h("code", {}, plain(thread.id))),
  thread.messages.length ? h("ol", {}, thread.messages.map((message) => h("li", { className: message.mine ? "mine" : "" },
    h("p", { className: "meta" }, h("strong", {}, message.mine ? "You" : plain(message.from)), " · ", plain(message.at)), h("div", {}, plain(message.text)))))
    : h("p", {}, "The app sent no earlier messages."));

/** A public comment. That everyone can read it comes before its text. */
const commentOf = (comment) => h("section", { className: "card comment", "aria-label": "Public comment" },
  h("p", { className: "public" }, h("strong", {}, "Public:"), " everyone can read this"),
  h("dl", {}, field("From", plain(comment.account)), field("Where", plain(nameOf(PLACES, comment.channel)), ", as a comment under the post above")),
  h("div", { className: "body" }, plain(comment.body)));

/** A link only to a plain https address. Anything else stays text, written out whole. */
function safeLink(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" && !parsed.username && !parsed.password && parsed.href === url) return parsed;
  } catch { /* stays text */ }
  return null;
}

const postOf = (post) => {
  const link = safeLink(post.url);
  return h("section", { className: "post", "aria-label": "The post" }, h("h2", {}, "The post it goes under"),
    h("dl", {}, field("By", plain(post.author)), field("Address", link ? [h("a", { href: link.href, target: "_blank", rel: "noopener noreferrer" }, h("span", { className: "host" }, link.host)), h("span", { className: "address" }, plain(post.url))]
      : [h("span", { className: "address" }, plain(post.url)), h("span", { className: "meta" }, "Not a link, because it isn't a plain https address.")])),
    h("div", { className: "body" }, plain(post.text)));
};

const linksOf = (links, heading = "Where to check") => links?.length > 0
  && h("section", {}, h("h2", {}, heading), h("ul", { className: "links" }, links.map(({ label, url }) => h("li", {}, h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, plain(label)), " ", h("span", { className: "host" }, new URL(url).host), h("span", { className: "address" }, url)))));
const noLinks = (links) => !links?.length && field("Source", "None linked");

/** Runs `work` now and whenever something may have moved, for as long as the node is on the page. */
function whileShown(node, work) {
  let shown = false;
  const run = () => {
    if (node.isConnected) {
      shown = true;
      work();
    } else if (shown) {
      sizes.disconnect();
      for (const target of [window, window.visualViewport]) for (const type of ["scroll", "resize"]) target.removeEventListener(type, run);
    }
  };
  const sizes = new ResizeObserver(run);
  sizes.observe(node);
  sizes.observe(document.body);
  for (const target of [window, window.visualViewport]) for (const type of ["scroll", "resize"]) target.addEventListener(type, run, { passive: true });
}

/** The answers. They stay on the screen, unless that would leave less than half of it for the text. */
function actionBar() {
  const bar = h("div", { className: "actions" });
  whileShown(bar, () => bar.classList.toggle("after-text", bar.offsetHeight > innerHeight / 2));
  return bar;
}

/** The fade to a new page, while it runs. */
let fading = null;

/**
 * An "Approve" button that says "Read on to approve", and goes to what is still unread, until every line of the request has been on the screen.
 * Everything on it counts, because an app writes most of it. Each part counts by itself, so opening a fold makes nobody read the others again.
 * The second part of the answer says the same to a screen reader.
 * A line counts only once the browser drew a frame with it. A press before that does nothing, so nobody can get ahead of what is shown.
 */
function approveButton(article, bar, approve, label = "Approve") {
  const parts = [...article.children];
  const more = label === "Approve" ? "Read on to approve" : "Read on";
  const unread = new Map();
  let frame = 0;
  let before, counted;
  // A press that came before the lines on the screen counted, for example while the page fades in. It reads on once they do.
  let early = false;
  const place = () => {
    const { offsetTop, height, scale } = window.visualViewport;
    return { scale, top: Math.max(offsetTop, $("notice").getBoundingClientRect().bottom), bottom: Math.min(offsetTop + height, bar.getBoundingClientRect().top),
      boxes: parts.map((part) => part.getBoundingClientRect()) };
  };
  const look = () => { frame ||= requestAnimationFrame(check); };
  const check = () => {
    frame = 0;
    if (button.readyAt || !parts.every((part) => part.isConnected)) return;
    const now = place();
    // Lines can stick out at the sides then.
    button.textContent = now.scale > 1.01 ? "Zoom out to approve" : more;
    if (now.scale > 1.01) { early = false; return; }
    const drawn = !fading && JSON.stringify(now) === before;
    before = fading ? undefined : JSON.stringify(now);
    // Everything was in this place one frame ago already, so that frame showed it.
    if (!drawn) return look();
    parts.forEach((part, index) => {
      const box = now.boxes[index];
      const seen = unread.get(part);
      // Its lines are elsewhere now, for example because the phone was turned.
      const gaps = seen && Math.abs(seen.height - box.height) < 1 ? seen.gaps : [[0, box.height]];
      unread.set(part, { height: box.height, gaps: gaps
        .flatMap(([from, to]) => [[from, Math.min(to, now.top - box.top)], [Math.max(from, now.bottom - box.top), to]])
        .filter(([from, to]) => to - from > 2) });
    });
    counted = before;
    if (parts.some((part) => unread.get(part).gaps.length)) {
      if (early) readOn();
      return;
    }
    button.textContent = label;
    button.readyAt = performance.now();
    button.classList.add("ready");
    status.textContent = "You have seen every line.";
  };
  const readOn = () => {
    early = false;
    const part = parts.find((part) => unread.get(part).gaps.length);
    const line = part.getBoundingClientRect().top + unread.get(part).gaps[0][0];
    window.scrollBy(0, line - $("notice").offsetHeight - 40);
  };
  const status = h("p", { className: "hide", role: "status" }, "There is more to read.");
  const button = h("button", { className: "primary", type: "button",
    onclick: press((event) => {
      // A press from before the button said "Approve", or right after, was meant for "Read on".
      if (button.readyAt) return event.timeStamp >= button.readyAt + 300 ? approve(event) : undefined;
      if (JSON.stringify(place()) !== counted) { early = true; return look(); }
      readOn();
    }) }, more);
  whileShown(bar, look);
  return [button, status];
}

const NEEDS_PERSON = {
  stopped: "everything is stopped", edited: "it was edited", warning: "it has a warning", setting: "the settings no longer allow it", app: "the app was removed",
  amount: "it has a digit or an app's own fields, which could be an amount of money",
};

function noAnswerText({ request: { rule }, automaticAt, needsPerson }) {
  if (rule.noAnswer === "wait") return "";
  if (!automaticAt) return `It isn't approved by itself, because ${needsPerson.map((why) => NEEDS_PERSON[why]).join(", and ")}. It waits for a person.`;
  return [`Without an answer it is ${rule.noAnswer === "deny" ? "refused" : "approved"} by itself `, time(automaticAt), "."];
}

/** The request and the email it was opened from, when the page was opened from an email's button. */
const emailed = (() => {
  const id = location.pathname.match(/^\/r\/([\w-]+)$/)?.[1];
  const mail = new URLSearchParams(location.search).get("email");
  return id && mail && /^[0-9a-f]{32}$/.test(mail) ? { id, mail } : null;
})();

function request(entry) {
  const { request: r } = entry;
  const path = `/api/requests/${r.requestId}`;
  const email = emailed?.id === r.requestId ? { email: emailed.mail } : {};
  const answer = async (choice, extra = {}) => {
    const body = { requestHash: entry.requestHash, choice, ...extra, ...email };
    // One press: this browser's sign-in is the proof. The service checks again that the kind allows it.
    const proof = entry.press ? undefined : await sign(await post(`${path}/challenge`, body));
    const after = await post(`${path}/answer`, proof ? { ...body, proof } : body);
    answered(r.requestId);
    go("/");
    notice(choice === "reject" ? `Refused. ${entry.app} gets your reason.` : after.state === "approved" ? `Approved. ${entry.app} can use it once, until ${when(after.expiresAt)}.` : `Approved by you. ${after.needed - after.given} more needed.`, choice === "reject" ? "" : "good");
  };
  const thread = threadOf(r.thread);
  // The app writes the title too, and the approval covers it.
  const title = h("h1", {}, plain(titleOf(r)));
  const parts = inOrder(r, contentOf(r.content), thread);
  const warnings = warningsOf(r.warnings, me.owner ? { ...WARNINGS, offer: "This looks like an offer or names an amount of money." } : WARNINGS, r.thread);
  const checks = r.checks?.length > 0 && h("section", {}, h("h2", {}, r.editedBy ? "The app's checks, from before the edit" : "The app's checks"), h("ul", { className: "checks" }, r.checks.map((check) =>
    h("li", { className: check.passed ? "good" : "bad" }, h("strong", {}, check.passed ? "Passed: " : "Failed: "), plain(check.name), check.note && [" · ", plain(check.note)]))));
  const main = h("article", { className: "request" },
    h("header", {},
      h("p", { className: "meta" }, `${entry.app}${r.computer && r.computer !== entry.app ? ` on ${r.computer}` : ""} · ${nameOf(KINDS, r.kind)} · `, time(r.createdAt)),
      title,
      entry.state !== "pending" && h("p", {}, pill(entry), entry.replacedBy && [" ", h("a", { href: `/r/${entry.replacedBy}` }, "See the edited version")])),
    email.email && entry.state !== "pending" && h("p", { className: "banner wait", role: "status" }, entry.replacedBy
      ? "The email you came from is out of date: this request was changed. Nothing was answered from it. Read the new version."
      : "The email you came from is out of date: this request isn't waiting any more. Nothing was answered from it."),
    warnings,
    parts,
    h("section", {}, h("h2", {}, "Why"), h("p", { className: "lines" }, plain(r.why)),
      h("dl", {}, r.askedBy && field("Asked by", plain(r.askedBy), h("span", { className: "meta" }, " (the app says so)")), r.contactType && field("Contact", r.contactType.replace("-", " ")),
        r.newConversation && field("Conversation", "The app says there is none yet"), r.ifRefused && field("If you refuse", plain(r.ifRefused)),
        r.editedBy && field("Edited by", r.editedBy),
        entry.needed > 1 && field("Approvals", `${entry.given} of ${entry.needed}`), noLinks(r.links))),
    linksOf(r.links),
    checks,
    decisions(entry));
  if (!entry.canApprove && !entry.canReject) {
    return h("div", {}, main, entry.state === "pending" && h("p", { className: "banner wait" }, h("span", {}, `Waiting for ${entry.approvers.join(", ")}. `, noAnswerText(entry))));
  }

  const actions = actionBar();
  const others = entry.approvers.filter((person) => !entry.answers.some((given) => given.person === person));
  const mine = entry.answers.some(({ person }) => person === me.person);
  const [yes, seen] = entry.canApprove && !me.stopped
    ? approveButton(main, actions,
      () => entry.mustAccept.length ? askAgain(actions, entry.mustAccept, buttons, () => answer("approve", { acknowledged: entry.mustAccept })) : answer("approve")) : [];
  const buttons = () => actions.replaceChildren(
    h("div", { className: "buttons" },
      yes,
      r.content.type === "message" && !me.stopped && h("button", { type: "button", onclick: edit }, "Edit"),
      h("button", { className: "danger", type: "button", onclick: refuse }, "Refuse")),
    ...(seen ? [seen] : []),
    h("p", { className: "meta" }, me.stopped ? "Everything is stopped, so you can only refuse. " : entry.stuck ? "This can't be approved any more, because someone who has to approve it was removed. Refuse it, and the app can ask again. "
      : mine ? `You approved this and can still refuse it. Waiting for ${others.join(", ")}. ` : "", !entry.stuck && noAnswerText(entry),
      " ", entry.press ? "One press answers this, because you are signed in here." : "Your passkey is needed for this answer."));
  const refuse = () => {
    const box = h("textarea", { name: "reason", rows: 2, required: true, maxLength: 2000 });
    actions.replaceChildren(h("form", { onsubmit: press(() => answer("reject", { reason: box.value.trim() })) },
      h("label", {}, "Why not? The app gets this answer.", box),
      h("div", { className: "buttons" }, h("button", { className: "danger" }, "Refuse"), h("button", { type: "button", onclick: () => { buttons(); focusOn(actions, "Refuse"); } }, "Back"))));
    box.focus();
  };
  const edit = () => {
    const card = main.querySelector(".card");
    const subject = r.content.subject !== undefined && h("input", { value: r.content.subject, maxLength: 500 });
    const body = h("textarea", { rows: 12, value: r.content.body, required: true, maxLength: 50000 });
    const back = () => { form.replaceWith(card); buttons(); focusOn(actions, "Edit"); };
    const form = h("form", { className: "card edit", onsubmit: press(async () => {
      const after = await post(`${path}/edit`, { requestHash: entry.requestHash, body: body.value, ...(subject && { subject: subject.value }) });
      go(`/r/${after.request.requestId}`);
      notice("Saved as a new version. Check it, then approve.");
    }) },
      subject && h("label", {}, "Subject", subject), h("label", {}, "Message", body),
      h("div", { className: "buttons" }, h("button", { className: "primary" }, "Save and review"), h("button", { type: "button", onclick: back }, "Back")));
    card.replaceWith(form);
    actions.replaceChildren();
    body.focus();
  };
  buttons();
  return h("div", { className: "answering" }, main, actions);
}

/** How an answer came in, in words. An answer from before this was kept came on the page, with a passkey. */
const howOf = (answer) => ({ channel: answer.via?.channel ?? answer.channel ?? "page", proof: answer.via?.method ?? answer.proof ?? (answer.press ? "signed-in" : "passkey"), checkedBy: answer.via?.checkedBy ?? answer.checkedBy });
const channelText = (channel) => channel === "page" ? "on the page" : `through ${channel}`;
const PROOFS = { passkey: "Passkey", "signed-in": "One press, signed in", automatic: "Automatic, by a setting" };
const proofText = (proof) => nameOf(PROOFS, proof);
const howText = (answer) => { const { channel, proof } = howOf(answer); return `${proofText(proof)}, ${channelText(channel)}${answer.email ? ", from an email" : ""}`; };
const ruleText = ({ setting, afterSeconds }) => `the setting for ${setting === "default" ? "anything else" : Object.hasOwn(KINDS, setting) ? KINDS[setting].toLowerCase() : setting}, after ${duration(afterSeconds)}`;
const OUTCOMES = { sent: "Sent", failed: "Failed", unknown: "Result unknown" };
const CANCELLED = { "thread-changed": "the conversation moved on" };

/** One request from start to end: asked, answered, used, and what came after. */
function decisions(entry) {
  const { request: r, answers, automatic } = entry;
  const hash = (value) => h("code", { className: "hash" }, value);
  const asked = h("dl", {}, field("App", entry.app), r.computer && field("Computer", plain(r.computer)), r.askedBy && field("Agent", plain(r.askedBy), h("span", { className: "meta" }, " (the app says so)")),
    field("Kind", kindText(r.kind)), field("Asked", moment(r.createdAt)),
    field("Content hash", hash(entry.contentHash)), field("Request hash", hash(entry.requestHash)));
  if (entry.state === "pending" && !answers.length) return fold("Details", asked);
  const answered = [
    ...answers.map((answer) => {
      const { checkedBy } = howOf(answer);
      return h("li", {}, h("strong", {}, `${answer.choice === "approve" ? "Approved" : "Refused"} by ${answer.person}`), ` · ${howText(answer)}`,
        checkedBy && ` · checked by ${checkedBy}`, " · ", moment(answer.at),
        answer.acknowledged?.length > 0 && ` (accepted: ${answer.acknowledged.join(", ")})`, answer.reason && [": ", plain(answer.reason)]);
    }),
    automatic && h("li", {}, h("strong", {}, `${automatic === "approve" ? "Approved" : "Refused"} automatically`), ", not by a person",
      entry.automaticRule ? ` · by ${ruleText(entry.automaticRule)}` : " · by your settings", " · ", moment(entry.decidedAt)),
  ].filter(Boolean);
  const approved = entry.expiresAt !== undefined;
  const used = entry.usedAt
    ? [h("li", {}, h("strong", {}, `Used by ${entry.usedBy ?? entry.app}`), " · ", moment(entry.usedAt)),
      h("li", {}, entry.result
        ? [h("strong", {}, OUTCOMES[entry.result.outcome] ?? entry.result.outcome), entry.result.app && ` · reported by ${entry.result.app}`, " · ", moment(entry.result.at), entry.result.note && [": ", plain(entry.result.note)]]
        : "No result reported yet")]
    : [h("li", {}, entry.state === "pending" ? "Not used: it waits for another answer." : entry.state === "approved" ? `Not used yet. ${entry.app} can use it once, until ${when(entry.expiresAt)}.` : approved ? h("strong", {}, "Never used") : "Never used: it was not approved.")];
  const ended = entry.endedAt && [
    entry.state === "replaced" && h("li", {}, h("strong", {}, "Replaced by an edit"), " · ", moment(entry.endedAt), entry.replacedBy && [" · ", h("a", { href: `/r/${entry.replacedBy}` }, "See the edited version")]),
    entry.state === "expired" && h("li", {}, h("strong", {}, "Expired"), approved ? ": the approval was not used in time" : ": nobody answered in time", " · ", moment(entry.endedAt)),
    entry.state === "cancelled" && h("li", {}, h("strong", {}, "Cancelled"), `, because ${CANCELLED[entry.cancelReason] ?? entry.cancelReason ?? "the app cancelled it"}`, " · ", moment(entry.endedAt)),
  ].filter(Boolean);
  return h("section", { className: "record" }, h("h2", {}, "What happened"),
    h("h3", {}, "Asked"), asked,
    h("h3", {}, "Answered"), answered.length ? h("ul", {}, answered) : h("p", {}, "Nobody answered."),
    h("h3", {}, "Used"), h("ul", {}, used),
    ended?.length > 0 && [h("h3", {}, "After that"), h("ul", {}, ended)]);
}

const votumTitle = ({ request: r, problem, altered }) => altered && !r.subject ? "A request that was changed in the log"
  : problem ? r.title || r.what || "A request that can't be shown"
  : r.comment ? titleOf({ content: { type: "comment", channel: r.comment.channel, author: r.comment.post.author } })
  : r.message ? titleOf({ content: { type: "message", ...r.message } }) : r.title || r.what || "A request that can't be shown";

/** Votum's own request, with its text shown whole. */
function votumArticle(item, about, ...more) {
  const { request: r } = item;
  const title = h("h1", {}, plain(votumTitle(item)));
  const head = h("header", {}, h("p", { className: "meta" }, about, " · ", time(Date.parse(r.createdAt) || Date.now())), title, item.state && item.state !== "pending" && h("p", {}, pill({ ...item, votum: true })));
  if (item.problem) return h("article", { className: "request" }, head, h("p", { className: "banner bad" }, `${item.problem} It can't be answered here.`), more);
  // What it says about its rule and its time may be what was changed, so it isn't repeated as a fact.
  const altered = item.altered?.length > 0;
  const asker = askersWordsOf(item);

  const overrule = r.asks === "overrule";
  // A message or a comment shows its text; what Votum records about it comes further down.
  const text = r.message || r.comment;
  const record = [text && field("Title", plain(r.title)), field(asker("What", "what"), plain(r.what ?? "")), field("Action", h("code", {}, plain(r.subject.action))), field("Target", h("code", {}, plain(r.subject.id))),
    field("Exact version", h("code", {}, plain(r.subject.revision))), Object.keys(r.subject.attributes ?? {}).length > 0 && field("Details", h("code", {}, plain(JSON.stringify(r.subject.attributes))))];
  const content = r.comment ? commentOf(r.comment) : r.message ? contentOf({ type: "message", ...r.message })
    : h("section", { className: "card" }, h("dl", {}, record), !overrule && r.body && h("div", { className: "body" }, plain(r.body)));
  const warnings = warningsOf(r.warnings, VOTUM_WARNINGS, r.thread);
  const says = (text || overrule) && r.body && h("section", { className: "says" }, h("h2", {}, item.altered?.includes("body") ? "What this request says for Votum" : "What Votum says"), h("p", { className: "lines" }, plain(r.body)));
  const thread = threadOf(r.thread);
  const order = inOrder(r, content, thread);
  // The post comes before the comment under it.
  const post = r.comment && postOf(r.comment.post);
  const findings = r.findings.length > 0 && h("section", {}, h("h2", {}, "Findings"), h("ul", {}, r.findings.map((f) => h("li", {}, h("strong", {}, plain(f.title)), " · ", plain(`${f.seat} (${f.voter})`), `, score ${f.score}`, f.location && [" · ", h("code", {}, plain(f.location))], f.detail && h("p", {}, plain(f.detail))))));
  const where = linksOf(r.links, asker("Where to check", "links"));
  const article = h("article", { className: "request" }, head,
    altered && alteredNotice(item.altered),
    overrule && h("p", { className: "banner wait" }, "The vote didn't let this through. The last word is yours: let it through anyway, or keep it blocked. Then this version can't go ahead without a person's approval, even if reviewers vote again."),
    r.comment && h("p", { className: "banner public" }, h("span", {}, h("strong", {}, "Public comment."), " It goes under somebody's post, where everyone can read it.")),
    !altered && r.rules?.mode === "shadow" && h("p", { className: "banner wait" }, "This is a trial run in Votum. Nothing acts on the result."),
    warnings,
    // Before the message, because it can say that this may have been sent already.
    says,
    overrule && [findings, where],
    post,
    order,
    !overrule && findings,
    h("section", {}, h("h2", {}, asker("Why", "why")), h("p", { className: "lines" }, plain(r.why ?? "Not explained")), h("dl", {},
      r.askedBy && field("Asked by", plain(r.askedBy.name), h("span", { className: "meta" }, askedByNote(item))),
      r.contactType && field("Contact", plain(r.contactType.replace("-", " "))),
      r.newConversation && field("Conversation", "The app says there is none yet"),
      r.ifRefused && field(asker("If you refuse", "ifRefused"), plain(r.ifRefused)), !altered && field("Answer until", when(r.expiresAt)),
      !altered && r.rules.deadlineAt !== undefined && field("The vote ends", r.rules.deadlineAt === null ? "No deadline" : when(r.rules.deadlineAt)), noLinks(r.links))),
    !overrule && where,
    text && h("section", { className: "record" }, h("h2", {}, "What Votum records"), h("dl", {}, record)),
    more);
  return article;
}

/** What only whoever asks says. Nothing in Votum's log can confirm it. An older Votum doesn't name these fields. */
const ASKERS_WORDS = ["why", "what", "ifRefused", "links", "askedBy"];
const askersWordsOf = (item) => (label, name) => (item.askersWords ?? ASKERS_WORDS).includes(name) ? `${label}, says who asks` : label;
/** Votum names the token that asked. If the request was changed, that may have been changed too. */
const askedByNote = ({ request: { askedBy }, altered = [], askersWords = ASKERS_WORDS }) =>
  askedBy.verified && !altered.includes("askedBy") ? " (the token that asked)" : askersWords.includes("askedBy") ? " (says who asks, not checked)" : " (not checked)";

const ALTERED_WORDS = "This request was changed in the log. A yes to it doesn't count. Ask again, and check who can write the log.";
const alteredNotice = (fields) => h("p", { className: "banner bad", role: "alert" },
  h("span", {}, h("strong", {}, "Altered. "), `${ALTERED_WORDS} Changed: ${fields.join(", ")}.`));

/** A request that says otherwise than its ballot. Votum sends only whom it asks, and takes only a no. */
function votumAltered(item) {
  const { requestHash, request: r, altered } = item;
  const overrule = r.asks === "overrule";
  const article = h("article", { className: "request" },
    h("header", {}, h("p", { className: "meta" }, "Votum · changed in the log", " · ", time(Date.parse(r.createdAt) || Date.now())), h("h1", {}, votumTitle(item))),
    alteredNotice(altered),
    h("section", { className: "record" }, h("dl", {},
      field("Asks", plain(r.person ?? "")), field("For", overrule ? "The last word: let it through or keep it blocked" : `A vote for the seat ${plain(r.seat ?? "")}`),
      field("Ballot", h("code", {}, plain(r.ballotId ?? ""))), field("Changed", plain(altered.join(", "))), field("Request", h("code", {}, requestHash)))),
    h("p", {}, "What it says isn't shown, because it can't be trusted. You can't approve it. You can refuse it."));
  const reason = h("textarea", { name: "reason", rows: 2, maxLength: 2000, required: !overrule });
  const refuse = press(async () => {
    const body = { choice: "reject", ...(reason.value.trim() && { reason: reason.value.trim() }) };
    const proof = await sign(await post(`/api/votum/${requestHash}/challenge`, body));
    await post(`/api/votum/${requestHash}/answer`, { ...body, proof });
    answered(requestHash);
    go("/");
    notice("Votum has your no.");
  });
  const actions = actionBar();
  actions.append(h("form", { onsubmit: refuse },
    h("label", {}, overrule ? "Why? Votum gets this answer. You may leave it empty." : "Why? Votum gets this answer.", reason),
    h("div", { className: "buttons" }, h("button", { className: "danger" }, overrule ? "Keep it blocked" : "Refuse")),
    h("p", { className: "meta" }, "Votum checks the answer itself, so your passkey is needed.")));
  return h("div", { className: "answering" }, article, actions);
}

/** A request that waits for this person. The answer goes back to Votum. */
function votumRequest(item) {
  const { requestHash, request: r, mustAccept } = item;
  const overrule = r.asks === "overrule";
  if (item.problem) return h("div", {}, votumArticle(item, "Votum"));
  const reason = h("textarea", { name: "reason", rows: 2, maxLength: 2000, required: true });
  const send = async (choice) => {
    const acknowledged = ["approve", "overrule"].includes(choice) ? mustAccept : [];
    const body = { choice, ...(reason.value.trim() && { reason: reason.value.trim() }), ...(acknowledged.length && { acknowledged }) };
    const proof = await sign(await post(`/api/votum/${requestHash}/challenge`, body));
    await post(`/api/votum/${requestHash}/answer`, { ...body, proof });
    answered(requestHash);
    go("/");
    notice("Votum has your answer.");
  };
  const answer = (choice) => press(() => send(choice));
  const actions = actionBar();
  const article = votumArticle(item, `Votum · ${overrule ? "your last word" : "your vote"}`);
  const approve = overrule ? () => explain("overrule", "Let it through") : () => mustAccept.length ? askAgain(actions, mustAccept, buttons, () => send("approve")) : send("approve");
  const [yes, seen] = me.stopped ? ["", ""] : approveButton(article, actions, approve, overrule ? "Let it through" : "Approve");
  const buttons = () => actions.replaceChildren(
    h("div", { className: "buttons" }, yes, !overrule && h("button", { type: "button", onclick: () => explain("abstain", "Abstain") }, "Abstain"),
      h("button", { className: "danger", type: "button", onclick: overrule ? answer("reject") : () => explain("reject", "Refuse") }, overrule ? "Keep it blocked" : "Refuse")),
    seen, h("p", { className: "meta" }, "Votum checks the answer itself, so your passkey is needed."));
  const explain = (choice, word) => {
    actions.replaceChildren(h("form", { onsubmit: answer(choice) },
      choice === "overrule" && mustAccept.length > 0 && h("p", { className: "accept" }, mustAccept.map((warning) => [ACCEPT[warning] ?? ["Votum warns: ", plain(warning)], " "])),
      h("label", {}, `Why? Votum gets this answer.${choice === "reject" && (r.message || r.comment) ? " To change the text, say what to change." : ""}`, reason),
      h("div", { className: "buttons" }, h("button", { className: choice === "reject" ? "danger" : choice === "overrule" ? "primary ready" : "" }, word), h("button", { type: "button", onclick: () => { reason.value = ""; buttons(); focusOn(actions, choice === "abstain" ? "Abstain" : choice === "reject" ? "Refuse" : word); } }, "Back"))));
    reason.focus();
  };
  buttons();
  return h("div", { className: "answering" }, article, actions);
}

/** Why Votum refused to let the app send. */
const REFUSED_USES = {
  "shadow-mode": "it was only a trial run", "not-approved": "it was not approved", "already-used": "it was used already", "thread-changed": "the conversation had changed", "post-changed": "the post had changed",
  "approval-expired": "the approval was too old", stopped: "Votum was stopped", "check-failed": "a check failed that nobody accepted",
};
const LAPSED = { expired: "it was not used in time", cancelled: "the conversation changed, or Votum decided otherwise", replaced: "there is a newer request" };
const LAPSED_COMMENT = { ...LAPSED, cancelled: "the post changed, or Votum decided otherwise" };
const VOTED = { approve: "Approved", reject: "Refused", abstain: "Abstained", overrule: "Let through" };

/** Everything Votum knows about one request, also after it was answered. */
async function votumPage(hash) {
  const item = await api("GET", `/api/votum/${hash}`);
  const { request: r, decision, usedAt, result, refusedUses } = item;
  const yes = decision && decision.choice !== "reject";
  const lines = [
    decision ? h("li", {}, r.asks === "overrule" && decision.choice === "reject" ? saidNo(decision.person) : `${VOTED[decision.choice] ?? decision.choice} by ${decision.person}`, ", ", moment(decision.at), decision.acknowledged?.length > 0 && ` (accepted: ${decision.acknowledged.join(", ")})`, decision.reason && [": ", plain(decision.reason)])
      : h("li", {}, item.state === "pending" ? `Waiting for ${r.person}` : `${r.person} was asked and did not answer`),
    yes && item.altered ? h("li", {}, "This answer doesn't count, because the request was altered.")
      : decision?.choice === "approve" && (r.comment ? LAPSED_COMMENT : LAPSED)[item.state] && h("li", {}, `The approval no longer counts: ${(r.comment ? LAPSED_COMMENT : LAPSED)[item.state]}.`),
    usedAt && h("li", {}, "Used by the app, ", moment(usedAt)),
    result && h("li", {}, `Result: ${result.outcome}, `, moment(result.at), result.note && [": ", plain(result.note)], result.reference && [" · ", h("code", {}, plain(result.reference))]),
    refusedUses.map((refused) => h("li", {}, "The app tried to use it, ", moment(refused.at), `. Refused, because ${REFUSED_USES[refused.code] ?? refused.code}.`)),
  ];
  const { policy, mode, round } = r.rules ?? {};
  return h("div", { className: "single" }, h("p", {}, h("a", { href: "/history" }, "Back to history")), votumArticle(item, "Votum",
    h("section", { className: "record" }, h("h2", {}, "What happened"), h("ul", {}, lines)),
    policy && h("section", { className: "record" }, h("h2", {}, "Rules"), h("dl", {}, !item.altered && [field("Policy", plain(policy.id), ` version ${policy.version}, ${mode === "live" ? "live" : "trial run"}`), round && field("Round", String(round))],
      field("Ballot", h("code", {}, plain(r.ballotId))), field("Request", h("code", {}, hash))))));
}

// ---- Portunus

const portunusTitle = ({ request: r, problem }) => (problem ? r.title : r.question) || "A request that can't be shown";
const PORTUNUS_ACTIONS = { read: "Read the secret" };

/** Portunus's own request, whole. It never holds the secret itself. */
function portunusArticle(item) {
  const { request: r } = item;
  const title = h("h1", {}, plain(portunusTitle(item)));
  const head = h("header", {}, h("p", { className: "meta" }, `Portunus · ${r.kind === "access" ? "access to a secret" : "an approval"}`, " · ", time(r.createdAt * 1000 || Date.now())), title);
  if (item.problem) return h("article", { className: "request" }, head, h("p", { className: "banner bad" }, `${item.problem} It can't be answered here. Answer it at the terminal.`));

  const { item: secret, scope, requester } = r;
  // Portunus leaves what it doesn't know empty.
  const known = (label, value, code) => value && field(label, code ? h("code", {}, plain(value)) : plain(value));
  const what = h("section", { className: "card" }, h("h2", {}, "The item"), h("dl", {},
    known("Reference", secret.reference, true), known("Kind", secret.kind), known("Service", secret.service), known("Account", secret.account),
    known("Organisation", secret.org), known("Project", secret.project), known("Environment", secret.environment),
    known("Description", secret.description), known("Used for", secret.used_for),
    secret.is_card && field("Card", plain([secret.brand, secret.last4 && `ending in ${secret.last4}`].filter(Boolean).join(" ") || "Yes")),
    known("Vault", r.vault)));
  const allows = h("section", {}, h("h2", {}, "What an approval allows"), h("dl", {},
    field("Action", plain(PORTUNUS_ACTIONS[scope.action] ?? scope.action)), field("How often", scope.once ? "Once" : "More than once while it lasts"),
    known("Access", scope.access), field("For", scope.seconds ? duration(scope.seconds) : "No time given"), field("Starts", "When you approve"),
    known("Command", scope.command, true), known("Amount", r.amount), known("Merchant", r.merchant)));
  const why = h("section", {}, h("h2", {}, "Why"), h("p", {}, plain(r.reason || "Not explained")), h("dl", {},
    field("Asked by", plain(requester.name), h("span", { className: "meta" }, " (not verified)")),
    known("Note", requester.note), known("Program", requester.program), known("Agent", requester.agent),
    known("If you refuse", r.ifRefused), field("Answer until", when(r.expiresAt * 1000)), noLinks(r.links)));
  const article = h("article", { className: "request" }, head,
    h("p", { className: "banner wait" }, "Portunus can't check who asks. Approve only what you expected."),
    what, allows, why, linksOf(r.links),
    r.terminal && h("section", { className: "record" }, h("h2", {}, "At the terminal"), h("p", {}, "To see or answer it there: ", h("code", {}, plain(r.terminal)))),
    h("section", { className: "record" }, h("h2", {}, "What Portunus records"), h("dl", {}, field("Request", h("code", {}, plain(r.requestId))), field("Hash", h("code", {}, item.requestHash)))));
  return article;
}

/** A request that waits for this person. Portunus checks the passkey and keeps the answer. */
function portunusRequest(item) {
  const { requestHash } = item;
  if (item.problem) return h("div", {}, portunusArticle(item));
  const reason = h("textarea", { name: "reason", rows: 2, maxLength: 2000 });
  const send = async (choice) => {
    const body = { choice, ...(reason.value.trim() && { reason: reason.value.trim() }) };
    const proof = await sign(await post(`/api/portunus/${requestHash}/challenge`, body));
    await post(`/api/portunus/${requestHash}/answer`, { ...body, proof });
    answered(requestHash);
    go("/");
    notice("Portunus has your answer.");
  };
  const actions = actionBar();
  const article = portunusArticle(item);
  const [yes, seen] = me.stopped ? ["", ""] : approveButton(article, actions, () => send("approve"));
  const buttons = () => actions.replaceChildren(
    h("div", { className: "buttons" }, yes, h("button", { className: "danger", type: "button", onclick: refuse }, "Refuse")), seen,
    h("p", { className: "meta" }, "Portunus checks the answer itself, so your passkey is needed."));
  const refuse = () => {
    actions.replaceChildren(h("form", { onsubmit: press(() => send("reject")) },
      h("label", {}, "Why? Portunus gets this answer. You can leave it empty.", reason),
      h("div", { className: "buttons" }, h("button", { className: "danger" }, "Refuse"), h("button", { type: "button", onclick: () => { reason.value = ""; buttons(); focusOn(actions, "Refuse"); } }, "Back"))));
    reason.focus();
  };
  buttons();
  return h("div", { className: "answering" }, article, actions);
}

/** Portunus keeps no history here: what it no longer lists is gone. */
const portunusGone = () => h("section", { className: "empty" }, h("h1", {}, "Portunus no longer waits for this answer"),
  h("p", {}, "Somebody answered it, at the terminal or here, or the time to answer is up. Portunus keeps the record."), h("p", {}, h("a", { href: "/" }, "Back to what is waiting")));

// ---- history

const EVENTS = {
  settings: "Settings changed", "app-added": "App added", "app-removed": "App removed", stopped: "Stopped", resumed: "Resumed",
  "computer-added": "Computer linked", "computer-removed": "Computer removed", address: "Address changed",
  "channel-added": "Channel added", "channel-removed": "Channel removed", "channel-blocked": "Channel blocked after failed proofs", "channel-unblocked": "Channel unblocked",
  "signed-out-everywhere": "Signed out on every device", "mail-sent": "Email sent", "mail-failed": "Email not sent",
};

/** A settings change, an app or channel, a stop or a resume. A settings change says what changed and who confirmed it. */
function eventLine(event) {
  const held = event.requests === undefined ? "" : event.requests ? ` about ${event.requests === 1 ? "1 request" : `${event.requests} requests`}` : ", a test";
  const title = `${EVENTS[event.type] ?? event.type}${event.app || event.channel ? `: ${event.app ?? event.channel}` : ""}${event.person ? ` ${held ? "to" : "for"} ${event.person}` : ""}${held}${event.problem ? `: ${event.problem}` : ""}`;
  return h("li", { className: "event" }, h("span", { className: "what" }, title),
    h("span", { className: "meta" }, event.by && (event.type === "settings" ? `Confirmed by ${event.by} with a passkey · ` : `${event.by} · `), time(event.at)),
    event.changes?.length > 0 && h("ul", { className: "changes" }, event.changes.map((change) => h("li", {}, h("span", {}, change.what), ": ",
      change.before === undefined ? "added " : [h("del", {}, change.before), " → "], change.after === undefined ? "removed" : h("ins", {}, change.after)))));
}

/** Whether the log is intact. If it isn't, which entry broke first and what to do. */
function logStatus(log) {
  if (!log.broken) {
    return h("section", { className: "banner good log", "aria-label": "Log" }, h("p", {}, h("strong", {}, "The log is intact. "),
      `${log.entries} ${log.entries === 1 ? "entry" : "entries"}, checked `, moment(log.checkedAt), ". ",
      !log.lastHash ? "Nothing is written yet." : !me.owner && ["Last hash ", h("code", { className: "hash" }, log.lastHash), "."]),
    me.owner && log.lastHash && fold("Export and check it", h("p", {}, h("a", { href: "/api/log/export", download: "" }, "Export the log"),
      ". To check a copy without the service: ", h("code", {}, `human-review check-log <file> --last-hash ${log.lastHash}`))));
  }
  const { entry, problem } = log.broken;
  return h("section", { className: "banner bad log", role: "alert", "aria-label": "Log" },
    h("p", {}, h("strong", {}, `The log is damaged from entry ${entry}: it ${problem}. `), `The ${log.entries} ${log.entries === 1 ? "entry" : "entries"} before it are intact. Checked `, moment(log.checkedAt), "."),
    h("ol", {}, (log.advice ?? []).map((line) => h("li", {}, line))));
}

/** On every page, while the log can't be trusted. */
const brokenBanner = () => me.logBroken && h("section", { className: "banner bad", role: "alert", "aria-label": "Log damaged" },
  h("p", {}, h("strong", {}, "The log is damaged. "), "Nothing is approved or used until it is fixed. ", h("a", { href: "/history" }, "See what to do")));

const dayStart = (value) => value && new Date(`${value}T00:00`).getTime();
const dayEnd = (value) => { if (!value) return; const day = new Date(`${value}T00:00`); day.setDate(day.getDate() + 1); return day.getTime() - 1; };

async function historyPage() {
  const changed = () => { clearTimeout(typing); typing = setTimeout(refill, 250); };
  const search = h("input", { type: "search", name: "search", placeholder: "Name, text or kind", oninput: changed });
  const states = { ...STATES, ...(me.votum && { abstained: VOTUM_STATES.abstained, overruled: VOTUM_STATES.overruled, replaced: "Edited or replaced", altered: VOTUM_STATES.altered }) };
  const choose = (name, all, values) => h("select", { name, onchange: () => refill() }, h("option", { value: "" }, all), values.map(([value, text]) => h("option", { value }, text)));
  const state = choose("state", "All", Object.entries(states));
  const from = h("input", { type: "date", name: "from", onchange: () => refill() });
  const to = h("input", { type: "date", name: "to", onchange: () => refill() });
  const neverUsed = h("input", { type: "checkbox", name: "neverUsed", onchange: () => refill() });
  const withEvents = h("input", { type: "checkbox", name: "events", checked: true, onchange: () => refill() });
  let person, channel, proof, app, kind;
  const rows = h("ul", { className: "history" });
  const count = h("p", { className: "meta", role: "status" });
  const missing = h("p", { className: "banner wait" });
  const more = h("button", { type: "button", onclick: press(() => fill(next)) }, "Show older");
  let typing;
  let turn = 0;
  let next = null;
  const wanted = () => {
    const value = (select) => select?.value || undefined;
    const query = {
      search: search.value, state: state.value, person: value(person), channel: value(channel), proof: value(proof), app: value(app), kind: value(kind),
      from: dayStart(from.value), to: dayEnd(to.value), neverUsed: neverUsed.checked ? "1" : undefined, events: withEvents.checked ? "1" : undefined,
    };
    return Object.fromEntries(Object.entries(query).filter(([, part]) => part !== undefined && part !== ""));
  };
  const row = (row) => {
    if (row.event) return eventLine(row.event);
    const how = row.automatic ? [` · automatic${row.automaticRule ? `, by ${ruleText(row.automaticRule)}` : ""}`]
      : row.answers?.length ? [` · ${row.answers.map((answer) => `${answer.person} (${howText(answer)})`).join(", ")}`] : [];
    return h("li", {}, h("a", { href: row.href },
      h("span", { className: "what" }, plain(titleOf(row))), pill(row),
      h("span", { className: "meta" }, row.content.type === "comment" && publicTag(), row.votum ? h("span", { className: "tag" }, "Votum") : `${row.app} · `, `${nameOf(KINDS, row.kind)} · `, time(row.at), how,
        row.altered && ` · altered: ${row.altered.join(", ")}`,
        row.usedBy && row.usedBy !== row.app && ` · used by ${row.usedBy}`)));
  };
  const fill = async (before) => {
    const mine = ++turn;
    const asked = wanted();
    const page = await api("GET", `/api/history?${new URLSearchParams({ ...asked, ...(before && { before }) })}`);
    // A slower answer to an earlier search must not replace this one.
    if (mine !== turn) return page;
    next = page.next;
    more.hidden = !next;
    missing.hidden = !page.problem;
    missing.textContent = `Items from Votum are missing here. ${page.problem}`;
    const lines = page.rows.map(row);
    if (before) rows.append(...lines);
    else rows.replaceChildren(...lines);
    const filtered = Object.keys(asked).some((key) => key !== "events");
    const shown = rows.querySelectorAll(":scope > li:not(.none)").length;
    if (!shown) rows.replaceChildren(...(filtered ? [] : [h("li", { className: "none" }, "Nothing has been asked yet.")]));
    count.textContent = shown ? filtered || next ? `${shown} shown${next ? ", more below" : ""}.` : "" : filtered ? "Nothing matches." : "";
    return page;
  };
  const refill = () => fill().catch((error) => notice(error.message, "bad"));
  const [{ votumStoppedAt, options }, , log] = await Promise.all([fill(), stopsFrom(api("GET", "/api/stops")), api("GET", "/api/log")]);
  me.logBroken = !log.healthy || !!log.broken;
  const named = (values, words = (value) => value) => values.map((value) => [value, words(value)]);
  person = choose("person", "Anyone", named(options.people));
  channel = choose("channel", "Any", named(options.channels, (value) => value === "page" ? "On the page" : value));
  proof = choose("proof", "Any", named(options.proofs, proofText));
  app = choose("app", "Any", named(options.apps));
  kind = choose("kind", "Any", named(options.kinds, kindText));
  const label = (text, control) => h("label", {}, text, control);
  return h("section", { className: "wide" }, h("h1", {}, "History"),
    log.broken && logStatus(log),
    h("form", { className: "filters", role: "search", "aria-label": "History", onsubmit: (event) => { event.preventDefault(); refill(); } },
      label("Search", search), label("State", state),
      fold("More filters", h("div", { className: "filters" }, label("Person", person), label("Channel", channel), label("Proof", proof), label("App", app), label("Kind", kind),
        label("From", from), label("To", to),
        h("fieldset", { className: "switches" }, h("legend", {}, "Show"),
          h("label", { className: "check" }, neverUsed, "Only approved but never used"),
          h("label", { className: "check" }, withEvents, "Settings, apps, channels and stops too"))))),
    votumStoppedAt && !me.stopped && h("p", { className: "banner bad" }, h("span", {}, "Votum has been stopped since ", moment(votumStoppedAt), ". No message or comment approved through it can be sent until you run ", h("code", {}, "votum resume"), " on its computer.")), missing, count, rows, more, !log.broken && logStatus(log));
}

// ---- settings

async function settingsPage() {
  const [{ settings, hash, apps, channels, proofCheck }, , devices] = await Promise.all([api("GET", "/api/settings"), stopsFrom(api("GET", "/api/stops")), api("GET", "/api/devices")]);
  const save = async (change) => {
    const next = structuredClone(settings);
    change(next);
    const proof = await sign(await post("/api/settings/challenge", { settings: next, replaces: hash }));
    await post("/api/settings", { settings: next, replaces: hash, proof });
    notice("Saved.");
    await show();
  };
  const readOnly = !me.owner;
  return h("section", { className: "wide" }, h("h1", {}, "Settings"),
    readOnly && h("p", { className: "banner wait" }, "Only the owner can change these."),
    h("section", {}, h("h2", {}, "This device"), deviceSettings()),
    devicesSettings(devices, settings, readOnly),
    h("section", {}, h("h2", {}, "Kinds of approval"), h("p", {}, "A kind is what an app asks for, such as sending a message. Each one has its own rules. A kind that isn't listed uses the default. Changes need your passkey and don't touch requests that already wait."),
      Object.entries(settings.kinds).map(([kind, rule]) => kindSettings(kind, rule, settings, save, readOnly, channels)),
      !readOnly && fold("Add a kind", h("form", { className: "inline", onsubmit: press((event) => {
        const kind = new FormData(event.target).get("kind").trim();
        if (Object.hasOwn(settings.kinds, kind)) throw Object.assign(new Error("This kind is already listed."), { field: "kind" });
        return save((next) => { next.kinds[kind] = structuredClone(next.kinds.default); });
      }) }, h("label", {}, "New kind", h("input", { name: "kind", required: true, placeholder: "invoice.send", autocapitalize: "none", spellcheck: false })), h("button", {}, "Add")))),
    h("section", {}, h("h2", {}, "People"), h("ul", { className: "plain" }, settings.people.map((person) => h("li", {}, person, person === settings.owner ? h("span", { className: "meta" }, " (owner)")
      : !readOnly && h("button", { className: "small", type: "button", onclick: press(() => save((next) => {
        next.people = next.people.filter((other) => other !== person);
        for (const rule of Object.values(next.kinds)) rule.approvers = rule.approvers.filter((other) => other !== person);
      })), ariaLabel: `Remove ${person}` }, "Remove")))),
      !readOnly && fold("Add a person", h("form", { className: "inline", onsubmit: press((event) => save((next) => next.people.push(new FormData(event.target).get("person").trim()))) },
        h("label", {}, "New person", h("input", { name: "person", required: true, autocapitalize: "none", spellcheck: false, placeholder: "sam@example.com" })), h("button", {}, "Add")))),
    h("section", {}, h("h2", {}, "Apps"), h("p", {}, "An app files the requests. It can ask only for the kinds you give it."),
      !apps.length && h("p", { className: "meta" }, "No app is connected yet."),
      h("ul", { className: "plain" }, apps.map((app) => h("li", {}, h("strong", {}, app.name),
        !readOnly && h("button", { className: "small", type: "button", onclick: press(async () => { await post(`/api/apps/${app.id}/remove`, { proof: await sign(await post(`/api/apps/${app.id}/remove/challenge`)) }); notice(`${app.name} is removed.`); await show(); }), ariaLabel: `Remove ${app.name}` }, "Remove"),
        h("span", { className: "meta kinds" }, app.kinds.map((kind) => nameOf(KINDS, kind)).join(", "))))),
      !readOnly && fold("Add an app", addApp(settings))),
    channelSettings(channels, proofCheck, readOnly),
    h("p", {}, h("a", { href: "https://github.com/mdostal/human-review/tree/main/guide", target: "_blank", rel: "noopener noreferrer" }, "Help: setup, apps and the agent guard")));
}

const REACH = {
  "this-computer": "Only this computer. Phones and other computers can't open it.",
  tailnet: "Devices in your Tailscale network.",
  network: "Devices on this network, such as the office network.",
  public: "Anyone on the internet.",
  unknown: "Not known.",
};
const guideLink = (text) => h("a", { href: "https://github.com/mdostal/human-review/blob/main/guide/devices.md", target: "_blank", rel: "noopener noreferrer" }, text);

/** The address the page is opened at, who can open it, and the other computers whose agents may ask. */
function devicesSettings({ origin, reach, computers }, settings, readOnly) {
  const test = `${origin}/reach`;
  const remove = (computer) => press(async () => {
    await post(`/api/apps/${computer.id}/remove`, { proof: await sign(await post(`/api/apps/${computer.id}/remove/challenge`)) });
    notice(`${computer.computer} is removed. Its token no longer works.`);
    await show();
  });
  return h("section", {}, h("h2", {}, "Devices and computers"),
    h("dl", {}, field("Address", h("code", {}, origin)), field("Who can open it", REACH[reach.who] ?? reach.who)),
    reach.who === "public" && h("p", { className: "banner bad", role: "alert" }, h("strong", {}, "The page is open to the internet. "), reach.problem ?? "", " Passkeys still guard every answer, but anyone can try. ", guideLink("How to keep it private")),
    reach.who !== "public" && reach.problem && h("p", { className: "banner wait" }, reach.problem),
    reach.who === "this-computer"
      ? h("p", {}, "Links in notifications and emails work on this computer only. To use Human Review from your phone or another computer, ", guideLink("give it an address they can reach"), ", such as one from Tailscale.")
      : h("p", {}, "Links in notifications and emails use this address. ",
        h("a", { href: test }, "Test from another device"), ": open ", h("code", {}, test), " there. It says whether passkeys work on that device. ",
        h("button", { className: "small", type: "button", onclick: press(async () => { await navigator.clipboard.writeText(test); notice("Copied."); }) }, "Copy")),
    h("h3", {}, "Linked computers"),
    h("p", {}, "An agent on another computer can ask for an approval through this address, and nothing else: it can't answer, see other requests or change settings. Its requests say which computer they come from."),
    !computers.length && h("p", { className: "meta" }, "No other computer is linked."),
    h("ul", { className: "plain" }, computers.map((computer) => h("li", {}, h("strong", {}, plain(computer.computer)),
      " ", h("span", { className: "meta" }, computer.lastSeenAt ? ["last seen ", time(computer.lastSeenAt)] : "not seen yet"),
      !readOnly && h("button", { className: "small", type: "button", onclick: remove(computer), ariaLabel: `Remove ${computer.computer}` }, "Remove"),
      h("span", { className: "meta kinds" }, computer.kinds.map((kind) => nameOf(KINDS, kind)).join(", "))))),
    !readOnly && (reach.who === "this-computer"
      ? h("p", { className: "meta" }, "To link another computer, give the page an address that computer can reach first.")
      : fold("Link another computer", linkComputer(settings, origin))));
}

function linkComputer(settings, origin) {
  const form = h("form", { onsubmit: press(async (event) => {
    const data = new FormData(event.target);
    const computer = data.get("computer").trim();
    const app = { name: computer, computer, kinds: data.getAll("kinds") };
    if (!app.kinds.length) throw new Error("Choose at least one kind.");
    const { nonce, ...challenge } = await post("/api/apps/challenge", { app });
    const { token } = await post("/api/apps", { app, nonce, proof: await sign(challenge) });
    const command = `printf '%s\\n' '${token}' | human-review link ${origin}`;
    const banner = h("div", { className: "banner good", tabIndex: -1 },
      h("p", {}, h("strong", {}, `Paste this on ${computer}. `), "It is shown only now. The token in it can only ask for approvals. That computer needs Human Review too: ", guideLink("how to get it"), "."),
      h("code", { className: "token" }, command),
      h("button", { type: "button", onclick: press(async () => { await navigator.clipboard.writeText(command); notice("Copied."); }) }, "Copy"),
      h("p", { className: "meta" }, "Or give the agent there HUMAN_REVIEW_URL=", h("code", {}, origin), " and HUMAN_REVIEW_TOKEN with the token. The API answers at this address too."));
    form.replaceWith(banner);
    banner.focus();
  }) },
    h("label", {}, "Name of the other computer", h("input", { name: "computer", required: true, maxLength: 60, placeholder: "Build server" })),
    h("fieldset", {}, h("legend", {}, "Its agents may ask for"), Object.keys(settings.kinds).filter((kind) => kind !== "default").map((kind) => h("label", { className: "check" }, h("input", { type: "checkbox", name: "kinds", value: kind }), kindText(kind)))),
    h("button", {}, "Make the command"));
  return form;
}

/** Opened on another device to see whether Human Review works there. It needs no sign-in. */
async function reachPage() {
  const check = (good, yes, no) => h("li", {}, h("span", { className: `pill ${good ? "good" : "bad"}` }, good ? "Yes" : "No"), " ", good ? yes : no);
  const passkeys = "PublicKeyCredential" in window;
  const own = passkeys && await Promise.resolve(PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.()).catch(() => false);
  return h("section", { className: "wide" }, h("h1", {}, "Does it work on this device?"),
    h("ul", { className: "plain checks" },
      check(true, ["This device reaches Human Review at ", h("code", {}, location.origin), "."]),
      check(window.isSecureContext, "The address is secure, so passkeys can work here.", ["The address isn't secure. Passkeys work only on https, or on http://localhost on the computer itself. ", guideLink("Ways to fix it")]),
      check(passkeys, "This browser knows passkeys.", "This browser doesn't know passkeys. Try another browser."),
      passkeys && check(own, "This device can hold its own passkey, with a fingerprint, the face or a PIN.", "This device can't hold its own passkey. A phone nearby or a security key still works."),
      check("PushManager" in window, "It can show notifications.", "It can't show notifications here. On an iPhone, add the page to the Home Screen first.")),
    h("p", {}, me?.person ? [`Signed in as ${me.person}. `, h("a", { href: "/" }, "Open the requests")] : [h("a", { href: "/" }, "Sign in"), " or set up a passkey for this address with the code from the owner."]));
}

/** Channels carry a request to a person elsewhere. Which kinds they may carry is set per kind. */
function channelSettings(channels, proofCheck, readOnly) {
  const signed = (path, body, done) => press(async () => {
    await post(path, { ...body, proof: await sign(await post(`${path}/challenge`, body)) });
    notice(done);
    await show();
  });
  return h("section", {}, h("h2", {}, "Channels"),
    h("p", {}, "A channel, such as a chat, shows a request elsewhere and passes on the answer with a proof of who gave it. It may carry only the kinds whose settings name it. ",
      h("a", { href: "https://github.com/mdostal/human-review/blob/main/guide/channels.md", target: "_blank", rel: "noopener noreferrer" }, "How channels work")),
    !proofCheck && channels.length > 0 && h("p", { className: "banner wait" }, "No proof check is set up, so no channel can answer yet. See proofs in the guide."),
    !channels.length && h("p", { className: "meta" }, "No channel is connected."),
    h("ul", { className: "plain" }, channels.map((channel) => h("li", {}, h("strong", {}, channel.name), " ", h("span", { className: "meta" }, `up to ${channel.maxCharacters} characters`),
      !readOnly && h("button", { className: "small", type: "button", onclick: signed(`/api/channels/${channel.id}/remove`, {}, `${channel.name} is removed.`), ariaLabel: `Remove ${channel.name}` }, "Remove"),
      channel.blocked.length > 0 && h("ul", {}, channel.blocked.map((person) => h("li", {}, h("span", { className: "pill bad" }, "Blocked"), ` for ${person} after too many failed proofs `,
        !readOnly && h("button", { className: "small", type: "button", onclick: signed(`/api/channels/${channel.id}/unblock`, { person }, `${channel.name} works again for ${person}.`), ariaLabel: `Unblock ${person} for ${channel.name}` }, "Unblock"))))))),
    !readOnly && fold("Add a channel", addChannel()));
}

function addChannel() {
  const form = h("form", { onsubmit: press(async (event) => {
    const data = new FormData(event.target);
    const channel = { name: data.get("name").trim(), maxCharacters: Number(data.get("max")) };
    const { nonce, ...challenge } = await post("/api/channels/challenge", { channel });
    const { token } = await post("/api/channels", { channel, nonce, proof: await sign(challenge) });
    showToken(form, `Token for ${channel.name}. `, "It is shown only now. Keep it where only the channel can read it.", token);
  }) },
    h("label", {}, "Name", h("input", { name: "name", required: true, maxLength: 60, placeholder: "Chat" })),
    h("label", {}, "Longest text it can show, in characters", h("input", { type: "number", name: "max", min: 100, max: 1000000, required: true, value: 4000 })),
    h("button", {}, "Add channel"));
  return form;
}

/** The focus goes to it, so that a screen reader says it. */
function showToken(form, title, text, token) {
  const banner = h("div", { className: "banner good", tabIndex: -1 }, h("p", {}, h("strong", {}, title), text), h("code", { className: "token" }, token),
    h("button", { type: "button", onclick: press(async () => { await navigator.clipboard.writeText(token); notice("Copied."); }) }, "Copy"));
  form.replaceWith(banner);
  banner.focus();
}

const fold = (title, content) => h("details", { className: "add" }, h("summary", {}, title), content);

function addApp(settings) {
  const form = h("form", { onsubmit: press(async (event) => {
    const data = new FormData(event.target);
    const app = { name: data.get("name").trim(), kinds: data.getAll("kinds") };
    if (!app.kinds.length) throw new Error("Choose at least one kind.");
    const { nonce, ...challenge } = await post("/api/apps/challenge", { app });
    const { token } = await post("/api/apps", { app, nonce, proof: await sign(challenge) });
    showToken(form, `Token for ${app.name}. `, "It is shown only now. Keep it where only the app can read it.", token);
  }) },
    h("label", {}, "Name", h("input", { name: "name", required: true, maxLength: 60, placeholder: "Mail sender" })),
    h("fieldset", {}, h("legend", {}, "It may ask for"), Object.keys(settings.kinds).filter((kind) => kind !== "default").map((kind) => h("label", { className: "check" }, h("input", { type: "checkbox", name: "kinds", value: kind }), kindText(kind)))),
    h("button", {}, "Add app"));
  return form;
}

const KINDS = {
  default: "Anything else", "message.send": "Send a message", "pull-request.merge": "Merge a pull request", "comment.publish": "Post a comment",
  "portunus.password": "Read a password", "portunus.password.dev": "Read a test password",
};

const kindText = (kind) => Object.hasOwn(KINDS, kind) ? `${KINDS[kind]} (${kind})` : kind;

function kindSettings(kind, rule, settings, save, readOnly, channels) {
  const summary = `${rule.answer === "signed-in" ? "one press" : "passkey"}; ${rule.approvals === 1 ? "1 approval" : `${rule.approvals} approvals`}; no answer: ${rule.noAnswer === "wait" ? "keeps waiting" : `${rule.noAnswer === "deny" ? "refuse" : "approve"} ${rule.afterSeconds === 0 ? "at once" : `after ${duration(rule.afterSeconds)}`}`}${rule.channels ? `; also through ${rule.channels.allow.join(", ")}` : ""}`;
  const choice = (value, text) => h("option", { value, selected: rule.noAnswer === value }, text);
  const after = h("input", { type: "number", name: "after", min: 0, max: 525600, value: (rule.afterSeconds ?? 1800) / 60, step: "any" });
  const afterLabel = h("label", { hidden: rule.noAnswer === "wait" }, "After how many minutes", after);
  const numbersLabel = h("label", { className: "check", hidden: rule.noAnswer !== "approve" }, h("input", { type: "checkbox", name: "numbers", checked: !!rule.approveNumbers }), "Even with an app's own fields or a digit, which may be an amount of money");
  // A channel that was removed stays listed while a kind still names it, so that saving doesn't drop it unseen.
  // The default can't allow channels, because it also covers kinds nobody has thought about.
  const channelNames = [...new Set([...kind === "default" ? [] : channels.map(({ name }) => name), ...(rule.channels?.allow ?? [])])];
  return h("details", { className: "kind" }, h("summary", {}, h("strong", {}, nameOf(KINDS, kind)), " ", Object.hasOwn(KINDS, kind) && h("code", {}, kind), h("span", { className: "meta" }, summary),
    rule.noAnswer === "approve" && h("span", { className: "pill wait" }, "! Can be approved without a person")),
    h("form", { onsubmit: press((event) => save((next) => {
      const data = new FormData(event.target);
      const noAnswer = data.get("noAnswer");
      next.kinds[kind] = {
        approvals: Number(data.get("approvals")), approvers: data.getAll("approvers"), noAnswer,
        ...(noAnswer !== "wait" && { afterSeconds: Math.round(Number(data.get("after")) * 60) }),
        ...(noAnswer === "approve" && data.get("numbers") && { approveNumbers: true }),
        approvalLastsSeconds: Math.round(Number(data.get("lasts")) * 3600), ask: data.get("push") ? ["push", "queue"] : ["queue"],
        ...(data.get("answer") === "signed-in" && { answer: "signed-in" }),
      };
      const allow = data.getAll("channels");
      const proofs = [...new Set(data.get("proofs").split(",").map((proof) => proof.trim()).filter(Boolean))];
      if (allow.length && !proofs.length) throw new Error("Say which kinds of proof are enough in these channels, or allow none.");
      if (allow.length) next.kinds[kind].channels = { allow, proofs };
    })) },
      h("fieldset", { disabled: readOnly }, h("legend", { className: "hide" }, `Settings for ${kind}`),
        h("label", {}, "Approvals needed", h("input", { type: "number", name: "approvals", min: 1, max: 20, required: true, value: rule.approvals })),
        h("fieldset", {}, h("legend", {}, "Who can approve"), settings.people.map((person) => h("label", { className: "check" }, h("input", { type: "checkbox", name: "approvers", value: person, checked: rule.approvers.includes(person) }), person))),
        h("label", {}, "If nobody answers", h("select", { name: "noAnswer", onchange: (event) => { afterLabel.hidden = event.target.value === "wait"; numbersLabel.hidden = event.target.value !== "approve"; } },
          choice("wait", "Keep waiting"), choice("deny", "Refuse"), kind !== "default" && choice("approve", "Approve without a person"))),
        afterLabel, numbersLabel,
        h("label", {}, "An approval lasts this many hours", h("input", { type: "number", name: "lasts", min: 0.02, max: 720, step: "any", required: true, value: rule.approvalLastsSeconds / 3600 })),
        // The default covers kinds nobody has thought about, so it always takes a passkey.
        kind !== "default" && h("label", {}, "On the page, an answer takes", h("select", { name: "answer" },
          h("option", { value: "passkey", selected: rule.answer !== "signed-in" }, "A passkey each time"),
          h("option", { value: "signed-in", selected: rule.answer === "signed-in" }, "One press in a signed-in browser"))),
        h("label", { className: "check" }, h("input", { type: "checkbox", name: "push", checked: rule.ask.includes("push") }), "Also notify phones and email"),
        channelNames.length > 0 && h("fieldset", {}, h("legend", {}, "Channels that may carry it (none: only the page)"),
          channelNames.map((name) => h("label", { className: "check" }, h("input", { type: "checkbox", name: "channels", value: name, checked: !!rule.channels?.allow.includes(name) }), name))),
        h("label", { hidden: !channelNames.length }, "Proofs that are enough there, such as code", h("input", { name: "proofs", value: rule.channels?.proofs.join(", ") ?? "", autocapitalize: "none", spellcheck: false })),
        !readOnly && h("div", { className: "buttons" }, h("button", { className: "primary" }, "Save with passkey"),
          kind !== "default" && h("button", { type: "button", onclick: press(() => save((next) => { delete next.kinds[kind]; })) }, "Use the default")))));
}

const keysOff = () => localStorage.getItem("keys") === "off";

function deviceSettings() {
  const keys = h("label", { className: "check" }, h("input", { type: "checkbox", checked: !keysOff(), onchange: (event) => localStorage.setItem("keys", event.target.checked ? "on" : "off") }), "Move between requests with the keys j, k, g and /");
  const out = h("button", { type: "button", onclick: press(async () => { await post("/api/sign-out"); me = null; go("/"); await show(); }) }, "Sign out");
  const everywhere = h("button", { type: "button", onclick: press(async () => { await post("/api/sign-out/everywhere"); me = null; go("/"); await show(); notice("Signed out on every device."); }) }, "Sign out on every device");
  const who = h("p", {}, `Signed in as ${me.person}. A sign-in lasts seven days, in this browser only.`);
  if (!("PushManager" in window)) return [who, h("p", {}, "This browser can't show notifications here. On an iPhone, add this page to the Home Screen first and open it from there."), keys, h("div", { className: "buttons" }, out, everywhere), mailSettings()];
  return [who, h("div", { className: "buttons" },
    h("button", { type: "button", onclick: press(turnOnPush) }, me.push ? "Notify this device too" : "Turn on notifications"), out, everywhere), keys, mailSettings()];
}

/** The sender is set up in config.json, so that its key never passes through the page. */
function mailSettings() {
  if (!me.mail) return h("p", {}, "Email: no sender is set up. The guide says how, in config.json.");
  if (!me.mail.on) return h("p", {}, "Email: the mail settings in config.json have no address for you.");
  return [h("p", {}, "Email: on. Each request that waits for you comes by email too. Its button opens ", h("code", {}, me.mail.opens), "; the email itself answers nothing."),
    me.mail.onlyHere && h("p", { className: "banner wait" }, "That address works only on this computer. On a phone or another computer, the button in the email won't open. To read and answer emails elsewhere, give Human Review an address your other devices can reach, such as one from Tailscale (guide: Set it up, step 2)."),
    h("div", { className: "buttons" }, h("button", { type: "button", onclick: press(async () => { await post("/api/mail/test"); notice("A test email is on its way."); }) }, "Send me a test"))];
}

async function turnOnPush() {
  if (await Notification.requestPermission() !== "granted") throw new Error("Notifications are blocked for this page in the browser.");
  const worker = await navigator.serviceWorker.ready;
  const subscription = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(me.pushKey) });
  await post("/api/push", { endpoint: subscription.endpoint });
  const { delivered } = await post("/api/push/test");
  me.push = true;
  notice(delivered ? "Notifications are on. A test is on its way." : "This device is saved, but the test could not be sent.", delivered ? "" : "bad");
}

// ---- routes

let shown = "";
/** What the queue last said, and what is on the screen. The same news doesn't draw the page again, so the focus stays. */
let news, drawn;
const go = (path) => { if (location.pathname !== path) history.pushState(null, "", path); void show(); };

/** Without what a request says, because titles stay in the browser's history. */
const TITLES = { r: "Request", votum: "Request", portunus: "Request", history: "History", settings: "Settings", enrol: "Set up a passkey", setup: "Setup", reach: "Test this device" };

let loading = 0;

async function show(options) {
  loading += 1;
  try {
    await load(options);
  } finally {
    loading -= 1;
  }
}

async function load({ quiet = false } = {}) {
  const turn = ++render;
  shown = location.pathname;
  const route = shown.slice(1);
  const [page, id] = route.split("/");
  const put = (...content) => $("main").replaceChildren(...content.flat(Infinity).filter(Boolean));
  // Votum can take long. "Stop all" and what came of it don't wait for it.
  if (!quiet) frame();
  const slow = !quiet && me?.person && page !== "enrol" && page !== "setup" && setTimeout(() => {
    if (turn !== render || !me?.person) return;
    put(stoppedBanner(), h("p", { className: "meta" }, "Loading…"));
    $("say").textContent = "Loading…";
  }, 300);
  let content;
  let failed = false;
  try {
    if (me?.setup || (page === "setup" && setup.step !== "name")) content = setupPage();
    else if (page === "enrol") content = enrolPage();
    else if (page === "reach") content = await reachPage();
    else if (!me?.person) content = signInPage();
    else if (page === "history") content = await historyPage();
    else if (page === "settings") content = await settingsPage();
    else content = await queuePage(id);
    if (me?.person && page !== "enrol" && page !== "setup" && page !== "reach") content = [page !== "history" && brokenBanner(), stoppedBanner(), content];
  } catch (error) {
    if (turn !== render) return;
    if (error.code === "signed-out") { me = null; return show(); }
    if (quiet) return notice(error.message, "bad");
    failed = true;
    content = h("section", { className: "empty" }, h("h1", {}, "This didn't load"), h("p", {}, error.message), h("button", { type: "button", onclick: press(() => show()) }, "Try again"));
  } finally {
    clearTimeout(slow);
    if (turn === render) $("say").textContent = "";
  }
  if (turn !== render || (quiet && news === drawn)) return;
  // An error page goes away with the next news, even if that is the same as before.
  drawn = failed ? undefined : news;
  const focused = document.activeElement !== document.body;
  const update = () => {
    put(content);
    document.title = `${me?.setup ? "Setup" : me?.person || page === "enrol" || page === "reach" ? TITLES[page] ?? "Waiting" : "Sign in"} · Human Review`;
    frame();
    // What was said about a stop can be out of date now.
    document.querySelector("#notice .hide")?.remove();
  };
  if (quiet || !document.startViewTransition || matchMedia("(prefers-reduced-motion: reduce)").matches) update();
  else {
    const transition = document.startViewTransition(update);
    // A transition skipped by the next one, or by a resize, only loses its animation: the page itself is updated.
    transition.ready.catch(() => {});
    fading = transition;
    transition.finished.catch(() => {}).finally(() => { if (fading === transition) fading = null; });
    await transition.updateCallbackDone;
  }
  if (!quiet) { window.scrollTo(0, 0); $("main").focus({ preventScroll: true }); }
  else if (focused && document.activeElement === document.body) $("main").focus({ preventScroll: true });
}

async function start() {
  me = await api("GET", "/api/me").catch((error) => { notice(error.message, "bad"); return null; });
  await show();
}

// Also fires for the skip link, which stays on the page.
window.addEventListener("popstate", () => { if (location.pathname === shown) return; notice(""); void show(); });
document.addEventListener("click", (event) => {
  const link = event.target.closest("a");
  if (!link) return;
  notice("");
  if (link.origin !== location.origin || link.hasAttribute("download") || link.hash || link.target || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  go(link.pathname);
});
navigator.serviceWorker?.register("/sw.js").catch(() => {});
navigator.serviceWorker?.addEventListener("message", () => go("/"));

/** A held Enter presses one button only. It does nothing to what gets the focus next, such as another button or a field. */
let enterOn = null;
document.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  if (!event.repeat) enterOn = event.target;
  else if ([enterOn, event.target].some((node) => node?.matches?.("button"))) event.preventDefault();
});

/** Keys only move: to the next request, back, to the first, and to the filters. None answers, because a stray key or a spoken word could press it. */
document.addEventListener("keydown", (event) => {
  if (keysOff() || event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.target.closest?.("input, textarea, select")) return;
  const wanted = { j: '.step [rel="next"]', k: '.step [rel="prev"]', g: '.step [rel="first"]', "/": ".waiting select" }[event.key];
  const target = wanted && document.querySelector(wanted);
  if (!target) return;
  event.preventDefault();
  if (target.matches("select")) { target.closest("details").open = true; target.focus(); }
  else target.click();
});

/** Looks for news, but never while someone is reading a request or typing: what you approve must not change under your finger. */
async function refresh() {
  if (loading || document.hidden || !me?.person || shown === "/enrol") return;
  if (location.pathname !== "/" || document.querySelector(".actions, dialog, form")) return refreshStops();
  await show({ quiet: true });
}

let asking = false;
/** Changes nothing but the banner and the button at the top. */
async function refreshStops() {
  if (asking) return;
  asking = true;
  const state = () => JSON.stringify([me?.stopped, me?.votumStop]);
  const before = state();
  const turn = render;
  try {
    await stopsFrom(api("GET", "/api/stops"));
  } catch {
    return;
  } finally {
    asking = false;
  }
  const old = document.querySelector("main > [aria-label=Stopped]");
  if (turn !== render || state() === before || old?.querySelector("[aria-busy]")) return;
  old?.remove();
  $("main").prepend(stoppedBanner() || "");
  frame();
  notice(me.stopped ? `${stopText()} ${me.stopped.by} pressed "Stop all".` : "", "bad");
}
setInterval(refresh, 5000);
document.addEventListener("visibilitychange", refresh);

await start();
