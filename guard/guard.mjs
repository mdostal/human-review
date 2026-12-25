#!/usr/bin/env node
/**
 * A hook for Claude Code and Codex. Agents may open and read mail and social sites, but not click or type there.
 *
 * A hook only gets a tool's own input, which has no page address. So this one notes each tab's address from what
 * the browser tools report, and refuses when it doesn't know where a click would land.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULTS = {
  sites: [
    "mail.google.com", "gmail.com", "googlemail.com", "chat.google.com", "messages.google.com", "voice.google.com",
    "outlook.com", "outlook.live.com", "outlook.office.com", "outlook.office365.com", "outlook.cloud.microsoft", "hotmail.com", "teams.microsoft.com", "teams.live.com",
    "mail.yahoo.com", "mail.proton.me", "app.fastmail.com", "mail.zoho.com", "icloud.com", "linkedin.com", "lnkd.in", "x.com", "twitter.com", "t.co",
    "facebook.com", "fb.com", "fb.me", "messenger.com", "m.me", "instagram.com", "threads.net", "threads.com", "bsky.app", "reddit.com", "whatsapp.com", "wa.me",
    "telegram.org", "t.me", "slack.com", "discord.com", "tiktok.com",
  ],
  /** Exact addresses, for services that share a host name. Human Review's own page is added to these. */
  origins: ["http://localhost:7806", "http://127.0.0.1:7806"],
  browserServers: "chrome|browser|playwright|puppeteer|devtools|preview|selenium|stagehand|t3-code",
  /** Full tool names. */
  alsoTools: [],
  allowTools: [],
};

const PREFIX = /^(browser|preview|chrome|puppeteer|playwright)_/;
/** Browser tools that only look, by name without the prefix above. Everything else counts as acting. */
const READ = /^((take_|get_|list_|read_|wait|performance_|recording_|lighthouse_)\w*|find|snapshot|screenshot|status|resize\w*|set_appearance|emulate|console\w*|network\w*|tabs?_(context|list)\w*|select_page|switch_browser|close\w*|hover|pdf_save|install|shortcuts_list|update_plan)$/;
const NAVIGATE = /^(navigate|navigate_page|navigate_back|navigate_forward|goto|open_url|new_page|new_tab|open|tabs?|tabs?_(new|create|select)\w*)$/;
/** What the one-tool-for-everything `computer` may do anywhere. */
const HARMLESS_ACTIONS = new Set(["screenshot", "scroll", "scroll_to", "wait", "zoom", "hover", "mouse_move"]);

const CURRENT = "current";
const HOW = "File a request with Human Review instead (`human-review ask`). After a person approved it, `human-review use` gives the text to send, once. Don't look for another way to send this.";

/** Splits mcp__<server>__<tool>. Dashes and capitals in the tool's name don't matter. */
function parts(name) {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(name) ?? [];
  return { server, tool: tool?.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().replace(/-/g, "_") };
}

function sends(tool) {
  const words = tool.split("_");
  const has = (...any) => any.some((word) => words.includes(word));
  if (has("get", "list", "read", "search", "find", "fetch", "count", "delete")) return false;
  if (has("send")) return !has("key", "keys", "command", "input", "signal", "request");
  if (has("reply", "forward", "tweet", "dm", "retweet")) return !(has("draft") && !has("send"));
  return has("post", "publish", "create", "add", "share") && has("message", "messages", "post", "posts", "mail", "email", "gmail", "dm", "invite", "invitation", "invitations", "story", "reel") && !has("draft");
}

const isBrowser = (server, tool, config) => new RegExp(config.browserServers, "i").test(server) && (!server.endsWith("t3-code") || tool.startsWith("preview_"));
const idOf = (input) => { const id = input?.tabId ?? input?.tab_id ?? input?.pageId ?? input?.page_id ?? input?.pageIdx; return id === undefined || id === null ? undefined : String(id); };
const isRead = (tool, input) => (tool === "computer" ? HARMLESS_ACTIONS.has(input.action) : READ.test(tool.replace(PREFIX, "")));
const isNavigation = (tool, input) => NAVIGATE.test(tool.replace(PREFIX, "")) && !/^\s*(javascript|data):/i.test(input.url ?? "") && !Object.keys(input).some((key) => /script|code|function/i.test(key));
const isBatch = (input) => Array.isArray(input.actions ?? input.steps);
const stepsOf = (server, input) => (input.actions ?? input.steps).map((step) => ({
  tool_name: `mcp__${server}__${step?.name ?? step?.tool ?? step?.type ?? "unknown"}`, tool_input: step?.input ?? step?.arguments ?? step ?? {},
}));

/** Why nobody but a person may act at this address, or null. */
export function protection(address, config) {
  const url = new URL(address);
  if (config.origins.includes(url.origin)) return "Only a person may act on Human Review's own page.";
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  return config.sites.some((site) => host === site || host.endsWith(`.${site}`))
    ? `Agents may read ${host} but not click or type there, because that can send something under a person's name. ${HOW}` : null;
}

/**
 * Reads which tab is where from a browser tool's answer. Page text and titles can hold any address, so only the
 * places count where the tool itself writes one.
 */
export function addressesIn(response) {
  const tabs = {};
  let current;
  const json = asJson(response);
  if (json) {
    const visit = (value) => {
      if (!value || typeof value !== "object") return;
      if (typeof value.url === "string" && idOf(value)) tabs[idOf(value)] = value.url;
      for (const key of ["tabs", "pages", "tab", "page", "availableTabs", "result"]) [value[key]].flat().forEach(visit);
    };
    visit(json);
    if (typeof json.url === "string") current = json.url;
  }
  for (const text of textOf(response).split("\n")) {
    const last = /\(?\b((?:https?|about|chrome|file):[^\s()]+(?:\([^\s()]*\)[^\s()]*)*)\)?\s*(?:\[selected\])?\s*$/.exec(text)?.[1];
    const tab = /^\W*tabId:?\s*(\d+)\b/.exec(text)?.[1];
    if (tab) tabs[tab] = last ?? "?";
    const listed = /^\s*-?\s*(\d+):\s/.exec(text)?.[1];
    if (listed && /\[selected\]\s*$/.test(text)) { current = last ?? "?"; tabs[listed] = current; }
    if (listed && /^\s*-?\s*\d+:\s*\(current\)/.test(text)) current = last ?? "?";
    // Only the first one: a later line can be the page's own text.
    if (current === undefined) current = /^\s*-?\s*Page URL:\s*(\S+)\s*$/.exec(text)?.[1] ?? /^\s*(?:uid=\S+\s+)?RootWebArea\b.*\burl="([^"]+)"[^"]*$/.exec(text)?.[1];
  }
  return { tabs, current };
}

function asJson(response) {
  if (response && typeof response === "object" && !Array.isArray(response) && response.content === undefined && response.text === undefined) return response;
  if (response?.structuredContent) return response.structuredContent;
  try {
    const value = JSON.parse(textOf(response));
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function textOf(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textOf).join("\n");
  return value && typeof value === "object" ? textOf(value.text ?? value.content ?? "") : "";
}

/** Decides about one call. Returns the reason to refuse it, or null. */
export function check({ tool_name: name = "", tool_input }, tabs, config = DEFAULTS) {
  const input = tool_input ?? {};
  const { server, tool } = parts(name);
  if (!tool || config.allowTools.includes(name)) return null;
  const browser = isBrowser(server, tool, config);
  if (config.alsoTools.includes(name) || (!browser && !server.endsWith("t3-code") && sends(tool))) return `${name} sends under a person's name. ${HOW}`;
  if (!browser) return null;
  if (isBatch(input)) {
    const known = { ...tabs };
    for (const step of stepsOf(server, input)) {
      const refused = check(step, known, config);
      if (refused) return refused;
      // Within one call nothing reports back, so a page to go to counts as where the next step lands.
      const { url } = step.tool_input;
      if (isNavigation(parts(step.tool_name).tool ?? "", step.tool_input) && url) known[idOf(step.tool_input) ?? CURRENT] = url;
    }
    return null;
  }
  if (isRead(tool, input) || isNavigation(tool, input)) return null;
  const address = tabs[idOf(input) ?? CURRENT];
  if (!address || !URL.canParse(address)) {
    return "Human Review's guard doesn't know which site this tab is on. Take a snapshot or list the tabs, then try again.";
  }
  return protection(address, config);
}

/** Before a call that may move a page: forget where it was. If the call fails, the guard then knows nothing, not something old. */
export function forget({ tool_name: name = "", tool_input }, tabs, config = DEFAULTS) {
  const input = tool_input ?? {};
  const { server, tool } = parts(name);
  if (!tool || !isBrowser(server, tool, config) || (isRead(tool, input) && !/select|close/.test(tool))) return;
  const ids = isBatch(input) ? stepsOf(server, input).map((step) => idOf(step.tool_input)) : [idOf(input)];
  for (const id of ids) if (id !== undefined) delete tabs[id];
  delete tabs[CURRENT];
}

/** After a call: note the addresses that the tool reports, and nothing else. */
export function note({ tool_name: name = "", tool_input }, tabs, response, config = DEFAULTS) {
  const input = tool_input ?? {};
  const { server, tool } = parts(name);
  if (!tool || !isBrowser(server, tool, config)) return;
  forget({ tool_name: name, tool_input }, tabs, config);
  const found = addressesIn(response);
  Object.assign(tabs, found.tabs);
  const id = idOf(input);
  const here = found.current ?? (id === undefined ? undefined : found.tabs[id]);
  if (here === undefined) return;
  tabs[CURRENT] = here;
  if (id !== undefined) tabs[id] = here;
}

function stateFile(session) {
  const folder = process.env.HUMAN_REVIEW_GUARD_STATE ?? join(process.env.XDG_STATE_HOME ?? join(homedir(), ".local/state"), "human-review-guard");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return join(folder, `${createHash("sha256").update(String(session)).digest("hex").slice(0, 32)}.json`);
}

function readJson(path, missing) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return missing;
    throw error;
  }
}

/** The defaults, the owner's own file, and the address of the Human Review page on this machine. */
function readConfig() {
  const own = readJson(process.env.HUMAN_REVIEW_GUARD_CONFIG ?? join(homedir(), ".config/human-review-guard.json"), {});
  const service = readJson(join(process.env.HUMAN_REVIEW_HOME ?? join(homedir(), ".human-review"), "config.json"), {});
  return {
    ...DEFAULTS, ...own,
    sites: [...(own.sites ?? DEFAULTS.sites), ...(own.alsoSites ?? [])],
    origins: [...DEFAULTS.origins, ...(own.origins ?? []), ...(service.origin ? [service.origin] : [])],
  };
}

function main() {
  const call = JSON.parse(readFileSync(0, "utf8"));
  const config = readConfig();
  const path = stateFile(call.session_id);
  const tabs = readJson(path, {});
  const before = JSON.stringify(tabs);
  const after = call.hook_event_name === "PostToolUse";
  const reason = after ? null : check(call, tabs, config);
  if (after) note(call, tabs, call.tool_response ?? "", config);
  else if (!reason) forget(call, tabs, config);
  if (JSON.stringify(tabs) !== before) {
    writeFileSync(`${path}.${process.pid}`, JSON.stringify(tabs), { mode: 0o600 });
    renameSync(`${path}.${process.pid}`, path);
  }
  if (reason) {
    console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main();
  } catch (error) {
    // Exit code 2 refuses the call in both Claude Code and Codex. Any other failure would let it through in Codex.
    console.error(`Human Review's guard failed, so the call is refused: ${error.message}`);
    process.exit(2);
  }
}
