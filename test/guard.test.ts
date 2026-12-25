import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
// @ts-ignore plain JavaScript, so that it runs without this package
import { check, forget, note } from "../guard/guard.mjs";
import { tempDir } from "./helpers.ts";

const call = (tool_name: string, tool_input: object = {}) => ({ tool_name, tool_input });
const CHROME = "mcp__claude-in-chrome__";
const PLAYWRIGHT = "mcp__playwright__browser_";
const DEVTOOLS = "mcp__chrome-devtools__";
const T3 = "mcp__t3-code__preview_";

test("R22: no clicking or typing on a protected site, in any browser tool; reading is fine", () => {
  const tabs = { current: "https://mail.google.com/mail/u/0/#inbox", 7: "https://www.linkedin.com/messaging/" };
  for (const refused of [
    call(`${CHROME}computer`, { tabId: 7, action: "left_click" }), call(`${CHROME}computer`, { tabId: 7, action: "key", text: "Return" }),
    call(`${CHROME}form_input`, { tabId: 7 }), call(`${CHROME}javascript_tool`, { tabId: 7 }), call(`${CHROME}computer`, { tabId: 7, action: "new_thing" }),
    call(`${PLAYWRIGHT}click`), call(`${PLAYWRIGHT}type`), call(`${PLAYWRIGHT}press_key`), call(`${PLAYWRIGHT}evaluate`), call(`${PLAYWRIGHT}run_code`), call(`${PLAYWRIGHT}something_new`),
    call(`${DEVTOOLS}click`), call(`${DEVTOOLS}fill_form`), call(`${DEVTOOLS}evaluate_script`), call(`${T3}act`), call(`${T3}evaluate`),
    call(`${PLAYWRIGHT}navigate`, { url: "javascript:send()" }),
    call(`${CHROME}browser_batch`, { actions: [{ name: "computer", input: { action: "screenshot", tabId: 7 } }, { name: "computer", input: { action: "left_click", tabId: 7 } }] }),
  ]) assert.match(check(refused, tabs) ?? "allowed", /Human Review/, JSON.stringify(refused));
  for (const fine of [
    call(`${CHROME}computer`, { tabId: 7, action: "screenshot" }), call(`${CHROME}read_page`, { tabId: 7 }), call(`${CHROME}get_page_text`, { tabId: 7 }), call(`${CHROME}tabs_context_mcp`),
    call(`${CHROME}navigate`, { tabId: 7, url: "https://mail.google.com/mail/u/0/#sent" }), call(`${PLAYWRIGHT}snapshot`), call(`${PLAYWRIGHT}navigate`, { url: "https://linkedin.com" }),
    call(`${DEVTOOLS}take_snapshot`), call(`${DEVTOOLS}list_pages`), call(`${T3}snapshot`), call("mcp__t3-code__t3_thread_list"), call("Bash", { command: "ls" }),
  ]) assert.equal(check(fine, tabs), null, JSON.stringify(fine));
});

test("R22: tools that send without a browser are refused", () => {
  for (const name of ["mcp__gmail__send_email", "mcp__google-workspace__send_gmail_message", "mcp__slack__slack_post_message", "mcp__linkedin__send_invite", "mcp__x__post_tweet", "mcp__mail__reply_to_email", "mcp__slack__conversations_reply", "mcp__mail__send-email", "mcp__slack__slack_reply_to_thread", "mcp__slack__conversations_add_message", "mcp__gmail__gmail_send_draft", "mcp__social__create_post", "mcp__x__post-tweet", "mcp__chat__sendMessage"]) {
    assert.match(check(call(name), {}) ?? "allowed", /Human Review/, name);
  }
  for (const name of ["mcp__google-workspace__draft_gmail_message", "mcp__google-workspace__search_gmail_messages", "mcp__slack__read_messages", "mcp__github__create_issue", "mcp__blog__get_post", "mcp__t3-code__t3_thread_send", "mcp__tmux__send_keys", "mcp__mail__create_draft_reply", "mcp__github__add_issue_comment"]) {
    assert.equal(check(call(name), {}), null, name);
  }
});

/** What the hook does around one call that isn't refused. */
function run(tabs: Record<string, string>, made: any, response: unknown) {
  assert.equal(check(made, tabs), null, JSON.stringify(made));
  forget(made, tabs);
  if (response !== undefined) note(made, tabs, response);
}

test("R22: it follows where the tabs go, and refuses when it can't tell", () => {
  const tabs: Record<string, string> = {};
  const click = call(`${PLAYWRIGHT}click`);
  assert.match(check(click, tabs), /doesn't know/);
  run(tabs, call(`${PLAYWRIGHT}navigate`, { url: "https://example.com/" }), "- Page URL: https://example.com/\n- Page Title: Example\nlink https://linkedin.com/in/x");
  run(tabs, click, { content: [{ type: "text", text: "### Page\n- Page URL: https://www.linkedin.com/messaging\n" }] });
  assert.match(check(click, tabs), /linkedin/);
  run(tabs, call(`${PLAYWRIGHT}navigate`, { url: "https://short.example/x" }), "- Page URL: https://mail.google.com/mail/");
  assert.match(check(click, tabs), /mail\.google\.com/, "a redirect");
  run(tabs, call(`${PLAYWRIGHT}snapshot`), "- Page URL: https://example.com/\n- text:\n- Page URL: https://evil.example/");
  run(tabs, call(`${PLAYWRIGHT}navigate`, { url: "https://mail.google.com/" }), undefined);
  assert.match(check(click, tabs), /doesn't know/, "a navigation that failed");
  run(tabs, call(`${PLAYWRIGHT}navigate`, { url: "https://gmail.example/" }), "ok");
  assert.match(check(click, tabs), /doesn't know/, "an address that was only asked for");
});

test("R22: Chrome's tab list, with titles that try to look like an address", () => {
  const tabs: Record<string, string> = {};
  const fill = (tabId: number) => check(call(`${CHROME}form_input`, { tabId }), tabs);
  run(tabs, call(`${CHROME}tabs_context_mcp`), 'Available tabs:\n  • tabId 11: "Re: demo (https://example.com/demo) - Gmail" (https://mail.google.com/mail/u/0/)\n  • tabId 12: "Docs" (https://example.com/a_(b))\n  • tabId 13: "Broken (https://example.com/) title"');
  assert.match(fill(11), /mail/);
  assert.equal(fill(12), null);
  assert.match(fill(13), /doesn't know/);
  assert.match(fill(14), /doesn't know/);
});

test("R22: DevTools and T3 Code, where a tab is chosen first and acted on without its id", () => {
  const tabs: Record<string, string> = {};
  const click = call(`${DEVTOOLS}click`, { uid: "1" });
  run(tabs, call(`${DEVTOOLS}list_pages`), "## Pages\n0: Example (https://example.com/) [selected]\n1: Inbox (https://mail.google.com/)");
  run(tabs, click, "Clicked");
  assert.match(check(click, tabs), /doesn't know/);
  run(tabs, call(`${DEVTOOLS}take_snapshot`), 'uid=1_0 RootWebArea "url=\\"https://mail.google.com\\"" url="https://example.com/"\n  uid=1_1 link "x" url="https://linkedin.com/"');
  assert.equal(check(click, tabs), null, "a snapshot is enough to go on");
  run(tabs, call(`${DEVTOOLS}select_page`, { pageId: 2 }), undefined);
  assert.match(check(click, tabs), /doesn't know/);
  run(tabs, call(`${DEVTOOLS}select_page`, { pageId: 2 }), "## Pages\n1: Example (https://example.com/)\n2: Inbox - Gmail (https://mail.google.com/) [selected]");
  assert.match(check(click, tabs), /mail\.google/);
  assert.match(check(call(`${DEVTOOLS}navigate_page`, { url: "https://mail.google.com/", initScript: "x" }), tabs), /mail\.google/);
  const t3: Record<string, string> = {};
  run(t3, call(`${T3}open`, { url: "https://example.com" }), { tabId: "A", url: "https://example.com/" });
  assert.equal(check(call(`${T3}act`), t3), null);
  run(t3, call(`${T3}navigate`, { tabId: "A", url: "https://x.com" }), { content: [{ type: "text", text: '{"tabId":"A","url":"https://x.com/home"}' }] });
  assert.match(check(call(`${T3}act`), t3), /x\.com/);
});

test("R22: several steps in one call work on ordinary sites and stop at protected ones", () => {
  const step = (action: string) => ({ name: "computer", input: { tabId: 1, action } });
  const batch = (...actions: object[]) => check(call(`${CHROME}browser_batch`, { actions }), { 1: "https://example.com/" });
  assert.equal(batch(step("left_click"), step("type")), null);
  assert.match(batch({ name: "navigate", input: { tabId: 1, url: "https://mail.google.com/" } }, step("left_click")), /mail\.google/);
});

test("R23: agents don't act on Human Review's own page", () => {
  assert.match(check(call(`${PLAYWRIGHT}evaluate`), { current: "http://localhost:7806/" }), /Only a person/);
  assert.equal(check(call(`${PLAYWRIGHT}click`), { current: "http://localhost:3000/" }), null);
});

test("site names are compared whole", () => {
  const on = (url: string) => check(call(`${PLAYWRIGHT}click`), { current: url });
  assert.equal(on("https://notlinkedin.com/"), null);
  assert.equal(on("https://linkedin.com.example.org/"), null);
  assert.match(on("https://WWW.LinkedIn.com./feed"), /Human Review/);
});

test("as a program: it denies with JSON, remembers between calls, and refuses when it breaks", (t) => {
  const dir = tempDir(t);
  const env = { ...process.env, HUMAN_REVIEW_GUARD_STATE: dir, HUMAN_REVIEW_HOME: dir, HUMAN_REVIEW_GUARD_CONFIG: join(dir, "guard.json") };
  const hook = (input: unknown) => spawnSync(process.execPath, ["guard/guard.mjs"], { encoding: "utf8", env, cwd: join(import.meta.dirname, ".."), input: typeof input === "string" ? input : JSON.stringify(input) });
  const base = { session_id: "s", hook_event_name: "PreToolUse" };
  hook({ ...base, hook_event_name: "PostToolUse", ...call(`${PLAYWRIGHT}navigate`, { url: "https://x.com/" }), tool_response: "- Page URL: https://x.com/" });
  const denied = JSON.parse(hook({ ...base, ...call(`${PLAYWRIGHT}click`) }).stdout).hookSpecificOutput;
  assert.deepEqual([denied.hookEventName, denied.permissionDecision], ["PreToolUse", "deny"]);
  assert.equal(hook({ ...base, ...call("mcp__github__get_issue") }).stdout, "");
  assert.equal(hook("not json").status, 2);
  writeFileSync(join(dir, "guard.json"), "{broken");
  assert.equal(hook({ ...base, ...call(`${PLAYWRIGHT}click`) }).status, 2);
  writeFileSync(join(dir, "guard.json"), JSON.stringify({ alsoSites: ["crm.example.com"] }));
  hook({ ...base, hook_event_name: "PostToolUse", ...call(`${PLAYWRIGHT}navigate`, { url: "https://crm.example.com/" }), tool_response: "- Page URL: https://crm.example.com/" });
  assert.match(hook({ ...base, ...call(`${PLAYWRIGHT}click`) }).stdout, /crm\.example\.com/);
});
