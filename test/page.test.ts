import assert from "node:assert/strict";
import { test } from "node:test";
import { create } from "../examples/local-verifier.ts";
import { fakeVotum, votumMessage, votumRequest } from "./fake-votum.ts";
import { openBrowser, skipWithoutBrowser } from "./browser.ts";
import { OWNER, action, message } from "./helpers.ts";
import { service } from "./service.ts";

const skip = skipWithoutBrowser;

async function signedIn(t: any, { votum, ...options }: any = {}) {
  const kit = await service(t, { votum, verifier: (origin) => create({ origin }) });
  const browser = await openBrowser(t, options);
  await browser.open(`${kit.origin}/enrol`);
  await browser.type("[name=person]", OWNER);
  await browser.type("[name=code]", "DEMO");
  await browser.click("Create passkey");
  await browser.sees("has a passkey now");
  await browser.click("Sign in with passkey");
  await browser.sees("Nothing is waiting");
  const ask = async (input: object) => (await kit.app("POST", "/v1/requests", input)).body;
  const state = (asked: any) => kit.core.get(asked.requestId).state;
  return { ...kit, browser, ask, state, load: async () => { await browser.open("about:blank"); await browser.open(kit.origin); } };
}

test("a phone: read, approve with the passkey, and it is recorded", { skip }, async (t) => {
  const { browser, ask, state, load } = await signedIn(t, { mobile: true });
  const asked = await ask(message());
  await load();
  await browser.sees("Hi Priya, the menu is attached.");
  await browser.sees("Priya asked for the menu on Tuesday.");
  assert.equal(await browser.run("document.documentElement.scrollWidth <= innerWidth"), true, "nothing sticks out sideways");
  await browser.approve();
  await browser.sees("Approved.");
  assert.equal(state(asked), "approved");
  await browser.sees("Nothing is waiting");
  assert.deepEqual(browser.errors, []);
});

test("R5: a long message has to be on the screen to its end before Approve works", { skip }, async (t) => {
  const { browser, ask, state, load } = await signedIn(t, { mobile: true });
  const long = message();
  const asked = await ask({ ...long, content: { ...long.content, body: `Hi Priya,\n${"One more line of the menu.\n".repeat(80)}And we give you half off.` } });
  await load();
  await browser.sees("Read on");
  const label = () => browser.run(`document.querySelector(".actions .primary").innerText`);
  let presses = 0;
  for (; await label() === "Read on" && presses < 30; presses += 1) {
    await browser.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }))`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(await label(), "Approve");
  assert.ok(presses > 1, "one screen at a time");
  assert.equal(state(asked), "pending", "these presses only scrolled");
  await browser.click("Approve");
  await browser.sees("Approved.");
  assert.equal(state(asked), "approved");
});

test("R23: an agent that drives this browser can click everything, but gets no approval", { skip }, async (t) => {
  const { browser, ask, state, load, core } = await signedIn(t);
  const asked = await ask(message());
  await browser.verified(false);
  await load();
  await browser.approve();
  await browser.sees("Nothing was approved");
  assert.equal(state(asked), "pending");
  const before = JSON.stringify(core.settings);
  await browser.click("Settings");
  await browser.sees("Kinds of approval");
  await browser.run(`document.querySelectorAll("details")[1].open = true`);
  await browser.click("Save with passkey");
  await browser.sees("cancelled or took too long");
  assert.equal(JSON.stringify(core.settings), before);
});

test("R7: the earlier message comes first, and approving takes a separate yes", { skip }, async (t) => {
  const { browser, ask, state, load } = await signedIn(t);
  const asked = await ask(message({ thread: { id: "t", state: "s", unanswered: true, messages: [{ from: OWNER, at: "Monday", text: "Did you see my note?", mine: true }] } }));
  await load();
  await browser.sees("has no answer yet");
  assert.ok(await browser.run(`document.body.innerText.indexOf("Did you see my note?") < document.body.innerText.indexOf("the menu is attached")`));
  await browser.approve();
  await browser.sees("Accept the warning first");
  assert.equal(state(asked), "pending");
  await browser.run(`document.querySelector("[name=unanswered]").click()`);
  await browser.approve();
  await browser.sees("Approved.");
  assert.equal(state(asked), "approved");
});

test("R9: edit, look again, approve the new version; and refuse with a reason", { skip }, async (t) => {
  const { browser, ask, state, load, core } = await signedIn(t);
  const asked = await ask(message());
  await load();
  await browser.click("Edit");
  await browser.type("form.edit textarea", "Hi Priya, here is the menu.");
  await browser.click("Save and review");
  await browser.sees("Saved as a new version");
  await browser.approve();
  await browser.sees("Approved.");
  assert.equal(state(asked), "replaced");
  const edited = core.get(core.get(asked.requestId).replacedBy!);
  assert.deepEqual([edited.state, (edited.request.content as any).body], ["approved", "Hi Priya, here is the menu."]);

  const other = await ask(message());
  await load();
  await browser.click("Refuse");
  await browser.type("[name=reason]", "Wrong person");
  await browser.click("Refuse");
  await browser.sees("Refused.");
  assert.equal(core.get(other.requestId).answers[0].reason, "Wrong person");
});

test("R14, R17: stop, resume, change a setting and add an app from the page", { skip }, async (t) => {
  const { browser, core, load } = await signedIn(t);
  await browser.click("Stop all");
  await browser.sees("Everything is stopped");
  assert.ok(core.stopped);
  await browser.click("Resume with passkey");
  await browser.sees("Resumed.");
  assert.equal(core.stopped, null);

  await browser.click("Settings");
  await browser.sees("Kinds of approval");
  await browser.run(`(() => { const d = [...document.querySelectorAll("details")].find((d) => d.innerText.includes("portunus.password.dev")); d.open = true; d.querySelector("[name=after]").value = 10; d.querySelector("form button.primary").click(); })()`);
  await browser.sees("approve after 10 minutes");
  assert.equal(core.settings.kinds["portunus.password.dev"].afterSeconds, 600);
  await browser.click("Add an app"); await browser.type("[name=name]", "Calendar");
  await browser.run(`document.querySelector("[name=kinds][value='message.send']").click()`);
  await browser.click("Add app");
  await browser.sees("Token for Calendar.");
  assert.deepEqual([...core.apps.values()].at(-1)!.kinds, ["message.send"]);
  await load();
  await browser.click("History");
  await browser.sees("App added: Calendar");
  assert.deepEqual(browser.errors, []);
});

test("R5: what an agent writes is shown as text, with hidden characters and the real host of links", { skip }, async (t) => {
  const { browser, ask, load } = await signedIn(t);
  await ask(action("pull-request.merge", {
    content: { type: "action", title: "<img src=x onerror=alert(1)>", target: "example/cafe#12", text: "safe" + String.fromCodePoint(0x202e, 0xe00f0) + "live" },
    links: [{ label: "Our bank", url: "https://evil.example/login" }],
  }));
  await load();
  await browser.sees("<img src=x onerror=alert(1)>");
  await browser.sees("U+202E");
  await browser.sees("U+E00F0");
  await browser.sees("evil.example");
  await browser.sees("holds hidden characters");
  assert.equal(await browser.run(`document.querySelectorAll("main img").length`), 0);
  assert.deepEqual(browser.errors, []);
});

const conversation = { id: "t", state: "s", unanswered: true, messages: [{ from: OWNER, at: "Monday", text: "Did you see my note?", mine: true }] };

test("Votum's message on a phone: whole, the unanswered one first, read to the end, and the warning accepted", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load } = await signedIn(t, { mobile: true, votum: fake.votum });
  const item = fake.add(votumMessage({
    warnings: ["unanswered"], thread: conversation,
    body: "You are asked to decide for the seat owner.\n\nEarlier rounds of this, so check that you don't send it twice:\n- Round 1 was already sent.\n\nChecks that fail now, whatever others reported:\n- dlp: fail. <b>Names a client</b>",
    message: { cc: ["sam@example.com"], body: `Hi Priya,\n${"One more line of the menu.\n".repeat(80)}The end.`, attachments: [{ name: "menu.pdf", sha256: "d".repeat(64), size: 20480 }] },
  }));
  await load();
  for (const text of ["Email to priya@example.com", "sam@example.com", OWNER, "The menu", "The end.", "menu.pdf (20 KB)", "has no answer yet", "What Votum records"]) await browser.sees(text);
  await browser.sees("Round 1 was already sent.\n\nChecks that fail now, whatever others reported:\n- dlp: fail. <b>Names a client</b>");
  const order = await browser.run(`["Round 1 was already sent", "Did you see my note?", "One more line"].map((text) => document.body.innerText.indexOf(text))`);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "Votum's words come first, then the conversation, then the message");
  assert.equal(await browser.run(`!!document.querySelector("main .says").closest("details")`), false, "they are not folded away");
  assert.equal(await browser.run("document.documentElement.scrollWidth <= innerWidth"), true, "nothing sticks out sideways");
  await browser.until(`document.querySelector(".actions .primary").innerText === "Read on"`);
  const step = await browser.run(`(() => { const bar = document.querySelector(".actions"), top = bar.getBoundingClientRect().top; bar.querySelector(".primary").click(); return [scrollY, top]; })()`);
  assert.ok(step[0] > 0 && step[0] < step[1], `"Read on" skips nothing: it moved ${step[0]} of ${step[1]}`);
  await browser.approve();
  await browser.sees("Accept the warning first");
  assert.equal(item.state, "pending");
  await browser.run(`document.querySelector("[name=unanswered]").click()`);
  await browser.approve();
  await browser.sees("Votum has your answer.");
  assert.deepEqual([item.state, item.decision.acknowledged], ["approved", ["unanswered"]]);
  assert.deepEqual(browser.errors, []);
});

test("Votum's request in an unknown format is shown and has no buttons", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load } = await signedIn(t, { votum: fake.votum });
  fake.add(votumRequest({ format: "votum.human-request/9", title: "Something new" }));
  await load();
  await browser.sees("Something new");
  await browser.sees("format that this version doesn't know");
  assert.equal(await browser.run(`document.querySelectorAll(".actions, .primary").length`), 0);
});

test("the history holds Votum's items too: search, filter, older ones and a full page for each", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load, ask } = await signedIn(t, { votum: fake.votum });
  for (let i = 0; i < 55; i += 1) fake.add(votumRequest({ title: `Old vote ${i}`, createdAt: new Date(Date.now() - 1e8 + i).toISOString() }), { state: "denied" });
  const at = new Date().toISOString();
  fake.add(votumMessage({ warnings: ["unanswered"], thread: conversation }), {
    state: "used", decision: { choice: "approve", person: OWNER, at, reason: "Priya waits for it", acknowledged: ["unanswered"] }, use: { at }, result: { outcome: "sent", reference: "mail-77", at },
    refusedUses: [{ code: "check-failed", at }, { code: "already-used", at }],
  });
  await ask(message({ content: { to: ["ben@example.com"] } }));
  await load();
  await browser.click("History");
  await browser.sees("Email to ben@example.com");
  const rows = `document.querySelectorAll(".history li").length`;
  await browser.until(`${rows} === 50`);
  await browser.click("Show older");
  await browser.until(`${rows} === 57`);
  await browser.type("input[type=search]", "vote 33");
  await browser.until(`${rows} === 1`);
  await browser.type("input[type=search]", "");
  await browser.run(`(() => { const s = document.querySelector("select"); s.value = "used"; s.dispatchEvent(new Event("change")); })()`);
  await browser.until(`${rows} === 1 && document.querySelector(".history").innerText.includes("Sent")`);
  await browser.run(`document.querySelector(".history a").click()`);
  for (const text of ["Hi Priya, the menu is attached.", `Approved by ${OWNER}`, "Priya waits for it", "accepted: unanswered", "Used by the app", "Result: sent", "mail-77", "it was used already", "a check failed that nobody accepted", "message-send version 1, live"]) await browser.sees(text);
  assert.equal(await browser.run(`document.querySelectorAll(".actions").length`), 0, "nothing to answer any more");

  fake.old = true;
  await browser.click("Back to history");
  await browser.sees("Items from Votum are missing here.");
  await browser.sees("Email to ben@example.com");
  assert.deepEqual(browser.errors, []);
});

test("Stop all says plainly that Votum was not stopped", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser } = await signedIn(t, { votum: fake.votum });
  fake.old = true;
  await browser.click("History");
  await browser.sees("Settings, apps and stops");
  await browser.click("Stop all");
  await browser.sees("Votum is NOT stopped.");
  await browser.sees("may still be sent");
  assert.doesNotMatch(await browser.run(`document.querySelector("#top").innerText`), /null|Stop all/);
  fake.old = false;
  await browser.click("Stop Votum again");
  await browser.sees("Votum is stopped too.");
  await browser.click("Resume with passkey");
  await browser.sees("Votum stays stopped");
  await browser.click("Waiting");
  await browser.click("History");
  await browser.sees("Votum has been stopped since");
});
