import assert from "node:assert/strict";
import { test } from "node:test";
import { create } from "../examples/local-verifier.ts";
import { fakeVotum, votumComment, votumMessage, votumRequest } from "./fake-votum.ts";
import { fakePortunus, portunusRequest } from "./fake-portunus.ts";
import { openBrowser, skipWithoutBrowser } from "./browser.ts";
import { OWNER, SAM, action, merge, message } from "./helpers.ts";
import { service } from "./service.ts";

const skip = skipWithoutBrowser;

async function signedIn(t: any, { votum, portunus, kinds, press, mail, ...options }: any = {}) {
  const kit = await service(t, { votum, portunus, kinds, press, mail, verifier: (origin) => create({ origin }) });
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
  await browser.sees("Read on to approve");
  const label = () => browser.run(`document.querySelector(".actions .primary").innerText`);
  let presses = 0;
  for (; await label() === "Read on to approve" && presses < 30; presses += 1) {
    await browser.run(`document.querySelector(".actions .primary").click()`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(await label(), "Approve");
  assert.ok(presses > 1, "one screen at a time");
  assert.equal(state(asked), "pending", "these presses only scrolled");
  await browser.approve();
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
  await browser.click("Approve anyway");
  assert.equal(await browser.run(`document.querySelector(".actions .accept").innerText.trim()`), "Your last message is still unanswered.", "a quick second tap does nothing");
  await browser.click("Back");
  await browser.verified(false);
  await browser.approveAnyway();
  await browser.until(`document.querySelector(".actions .danger")?.innerText === "Refuse"`, "refusing right after it didn't work");
  assert.equal(state(asked), "pending");
  await browser.verified(true);
  await browser.approveAnyway();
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

test("a merge shows its changed lines with the commit, hidden characters written out, and they have to be read before Approve", { skip }, async (t) => {
  const { browser, ask, state, load } = await signedIn(t, { mobile: true });
  const long = `@@ -1,90 +1,90 @@\n${"-Old line of the menu.\n+New line of the menu.\n".repeat(45)} if (guest\u202e) {}\r\n+Two  \t\n The last line.`;
  const sent = merge({ content: { changes: [...merge().content.changes, { file: "long.md", patch: long }] } });
  const asked = await ask(sent);
  await load();
  for (const text of ["The changed lines", "3 files, 48 added and 46 removed lines, in 9f1c2ab44e07d1b0c5a8e3f6d2b7a9c0e4f81d35", "You approve exactly these lines and this commit. The app chose the files",
    "menu.md", "hours.md", "Renamed from opening.md", "-Winter soup", "+Spring salad", "\\ No newline at end of file", "U+202E", "CR", "SP ×2", "TAB", "The last line.", "holds hidden characters"]) await browser.sees(text);
  assert.deepEqual(await browser.run(`[...document.querySelectorAll(".diff")][0].querySelectorAll("div").length`), 5, "one row for each line");
  assert.deepEqual(await browser.run(`["hunk", "same", "removed", "added", "same"].map((name, index) => document.querySelector(".diff").children[index].className === name)`), [true, true, true, true, true]);
  assert.equal(await browser.run("document.documentElement.scrollWidth <= innerWidth"), true, "nothing sticks out sideways");
  assert.equal(await browser.run(`document.querySelector(".actions .primary").innerText`), "Read on to approve", "the lines count as part of what has to be read");
  await browser.approve();
  await browser.sees("Approved.");
  assert.equal(state(asked), "approved");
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
  const order = await browser.run(`["Did you see my note?", "Round 1 was already sent", "One more line"].map((text) => document.body.innerText.indexOf(text))`);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "the unanswered message comes first, then Votum's words, then the new message");
  assert.equal(await browser.run(`!!document.querySelector("main .says").closest("details")`), false, "they are not folded away");
  assert.equal(await browser.run("document.documentElement.scrollWidth <= innerWidth"), true, "nothing sticks out sideways");
  await browser.until(still);
  assert.equal(await browser.run(`document.querySelector(".actions .primary").innerText`), "Read on to approve");
  const step = await browser.run(`(() => { const bar = document.querySelector(".actions"), top = bar.getBoundingClientRect().top; bar.querySelector(".primary").click(); return [scrollY, top]; })()`);
  assert.ok(step[0] > 0 && step[0] < step[1], `"Read on" skips nothing: it moved ${step[0]} of ${step[1]}`);
  await browser.approveAnyway();
  await browser.sees("Votum has your answer.");
  assert.deepEqual([item.state, item.decision.acknowledged], ["approved", ["unanswered"]]);
  assert.deepEqual(browser.errors, []);
});

test("Votum's public comment on a phone: marked Public above its text, after the post it goes under, and signed with its warnings", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load } = await signedIn(t, { mobile: true, votum: fake.votum });
  const item = fake.add(votumComment({ warnings: ["placeholder", "hidden-characters"], comment: { body: `Happy to help, [NAME].\n${"One more line of the comment.\n".repeat(40)}The end.`, post: { author: "Sam\u200bLee" } } }));
  await load();
  for (const text of ["Public comment on LinkedIn under a post by Sam", "Public: everyone can read this", "The post it goes under", "We are hiring a contractor", "www.example.com", "U+200B", "The end.", "What Votum records"]) await browser.sees(text);
  const order = await browser.run(`["Public comment.", "We are hiring a contractor", "Public: everyone can read this", "Happy to help"].map((text) => document.body.innerText.indexOf(text))`);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "the Public mark, then the post, then Public again right above the comment");
  assert.equal(await browser.run(`[...document.querySelectorAll("main dt")].some((label) => label.innerText === "To")`), false, "a comment has no recipient");
  assert.equal(await browser.run(`document.querySelector(".post a").href`), "https://www.example.com/posts/9312");
  assert.equal(await browser.run(`!!document.querySelector(".rail .tag.public, .meta .tag.public")`), true, "the queue marks it Public");
  assert.equal(await browser.run("document.documentElement.scrollWidth <= innerWidth"), true, "nothing sticks out sideways");
  await browser.approveAnyway();
  await browser.sees("Votum has your answer.");
  assert.deepEqual([item.state, item.decision.acknowledged], ["approved", ["placeholder"]]);
  assert.deepEqual(browser.errors, []);
});

test("Votum's public comment in the history: marked Public, a changed post said plainly, and an odd address never a link", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load } = await signedIn(t, { votum: fake.votum });
  const at = new Date().toISOString();
  const decision = { choice: "approve", person: OWNER, at };
  fake.add(votumComment({ comment: { post: { url: "http://example.org/posts/1", author: "Kim Park" } } }), { state: "cancelled", decision, refusedUses: [{ code: "post-changed", at }] });
  await load();
  await browser.click("History");
  await browser.sees("Public comment on LinkedIn under a post by Kim Park");
  assert.equal(await browser.run(`document.querySelector(".history .tag.public").innerText`), "Public");
  await browser.run(`document.querySelector(".history a").click()`);
  for (const text of ["Public: everyone can read this", "http://example.org/posts/1", "Not a link", "the post changed, or Votum decided otherwise", "the post had changed"]) await browser.sees(text);
  assert.equal(await browser.run(`document.querySelectorAll(".post a, .actions").length`), 0, "no link to it, and nothing to answer");
  assert.deepEqual(browser.errors, []);
});

/** Portunus checks the passkey itself. Here the demo verifier does that for it, and the made-up command line gets the hash that was signed. */
function signedByPortunus(fake: ReturnType<typeof fakePortunus>, verifier: any) {
  const decide = fake.portunus.decide.bind(fake.portunus);
  let signed = "";
  fake.portunus.challenge = async (payloadHash: string, person: string) => {
    signed = payloadHash;
    return { ...await verifier.challenge({ payloadHash, person }), proofType: fake.portunus.proofType };
  };
  fake.portunus.decide = async (decision: any) => {
    await verifier.verify({ payloadHash: signed, person: decision.person, proof: decision.proof });
    return decide({ ...decision, proof: { ok: signed, person: decision.person } });
  };
}

test("Portunus's request on a phone: whole, the asker not verified, read to the end, and signed for exactly that answer", { skip }, async (t) => {
  const fake = fakePortunus(t);
  const { browser, load, verifier } = await signedIn(t, { mobile: true, portunus: fake.portunus });
  signedByPortunus(fake, verifier);
  const item = fake.add(portunusRequest({ reason: `Check the spring menu. ${"One more part of the reason. ".repeat(120)}The end.` }));
  await load();
  for (const text of ["Use the test password for the café's booking site once?", "cafe/booking", "Example Booking", "olive@example.com", "menu-bot", "(not verified)",
    "Read the secret", "Once", "5 minutes", "When you approve", "One use, within 5 minutes of approval", "I stop and ask at the terminal", "booking.example.com", "portunus requests show req-1", "The end."]) await browser.sees(text);
  assert.equal(await browser.run(`document.querySelector(".rail").innerText.includes("Portunus · cafe/booking")`), true, "the list names the item");
  assert.equal(await browser.run("document.documentElement.scrollWidth <= innerWidth"), true, "nothing sticks out sideways");
  await browser.approve();
  await browser.sees("Portunus has your answer.");
  assert.equal(fake.items().find((one) => one.requestHash === item.requestHash).done, "approve");
  await browser.sees("Nothing is waiting");
  assert.deepEqual(browser.errors, []);
});

test("Portunus: a no is shown and not sent again, what it can't show has no buttons, and what it no longer lists is gone", { skip }, async (t) => {
  const fake = fakePortunus(t);
  const { browser, load, verifier, origin } = await signedIn(t, { portunus: fake.portunus });
  signedByPortunus(fake, verifier);
  const item = fake.add();
  fake.add(portunusRequest({ requestId: "req-2", question: "Something new", scope: { action: "read", once: true, access: "", seconds: 0, startsWhen: "approved", command: "", extra: 1 } }));
  fake.set({ refuse: { reason: "terminal_only", message: "this item can only be answered at the terminal" } });
  await load();
  await browser.sees("Use the test password");
  await browser.click("Refuse");
  await browser.type("[name=reason]", "Not today");
  await browser.click("Refuse");
  await browser.sees("Portunus lets this be answered only at its terminal. Your answer was not recorded.");
  assert.equal(fake.calls().filter((call) => call.args.includes("decide")).length, 1, "sent once");
  assert.equal(fake.calls().find((call) => call.args.includes("decide"))!.input.reason, "Not today");

  await browser.open(`${origin}/portunus/${fake.items()[1].requestHash}`);
  await browser.sees("can't be shown in full");
  assert.equal(await browser.run(`document.querySelectorAll(".actions, .primary").length`), 0);

  fake.set({ items: fake.items().filter((one) => one.requestHash !== item.requestHash) });
  await browser.open(`${origin}/portunus/${item.requestHash}`);
  await browser.sees("Portunus no longer waits for this answer");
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

test("Votum's altered request is a notice: whom it asks and what was changed, no approve, and a no counts", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load } = await signedIn(t, { votum: fake.votum });
  const item = fake.alter(votumRequest({ title: "Changed in the log" }), ["rules", "title"]);
  await load();
  await browser.sees("A request that was changed in the log");
  for (const text of ["This request was changed in the log. A yes to it doesn't count. Ask again, and check who can write the log.", "Changed: rules, title.", "A vote for the seat owner", "b1", "You can't approve it."]) await browser.sees(text);
  assert.doesNotMatch(await browser.run("document.body.innerText"), /Changed in the log\b(?!:)|Read the mailbox password/, "nothing of what it says");
  assert.equal(await browser.run(`[...document.querySelectorAll("button")].some((button) => /approve|let it through|abstain/i.test(button.innerText))`), false);
  await browser.type("[name=reason]", "Somebody changed it");
  await browser.click("Refuse");
  await browser.sees("Votum has your no.");
  assert.deepEqual([item.state, item.decision.choice, item.decision.reason], ["denied", "reject", "Somebody changed it"]);
  assert.deepEqual(browser.errors, []);
});

test("Votum's request marks what only the asker says, on the request and in the history, and an altered yes says why it doesn't count", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load } = await signedIn(t, { votum: fake.votum });
  fake.add(votumRequest({ links: [{ label: "The mail", url: "https://mail.example.com" }], ifRefused: "The menu waits.", askedBy: { name: "menu-agent", verified: true } }));
  await load();
  for (const text of ["Why, says who asks", "What, says who asks", "If you refuse, says who asks", "Where to check, says who asks", "menu-agent (the token that asked)"]) await browser.sees(text);
  assert.doesNotMatch(await browser.run("document.body.innerText"), /checked by Votum/);
  const at = new Date().toISOString();
  fake.add(votumRequest({ title: "An old vote", askedBy: { name: "menu-agent", verified: true }, rules: { policy: { id: "access", version: 2, hash: "a".repeat(64) }, mode: "shadow", round: 3 } }),
    { state: "cancelled", altered: ["rules", "askedBy"], decision: { choice: "approve", person: OWNER, at } });
  await browser.click("History");
  await browser.sees("altered: rules, askedBy");
  await browser.run(`[...document.querySelectorAll(".history a")].find((a) => a.innerText.includes("An old vote")).click()`);
  for (const text of ["This answer doesn't count, because the request was altered.", "Changed: rules, askedBy.", "Why, says who asks", "menu-agent (says who asks, not checked)"]) await browser.sees(text);
  const page = await browser.run("document.body.innerText");
  assert.doesNotMatch(page, /conversation changed|trial run|Round|Answer until/, "neither the wrong reason nor its mode or deadline as facts");
  assert.equal(await browser.run(`[...document.querySelectorAll("select option")].some((option) => option.innerText === "Altered")`), false, "the filter is on the history page");
  await browser.click("Back to history");
  await browser.until(`[...document.querySelectorAll("select option")].some((option) => option.value === "altered" && option.innerText === "Altered")`);
  assert.deepEqual(browser.errors, []);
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
  const rows = `document.querySelectorAll(".history > li").length`;
  await browser.until(`${rows} === 50`);
  await browser.click("Show older");
  await browser.until(`${rows} === 59`);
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
  await browser.sees("The log is intact.");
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

test("a slow Votum holds back neither the page and Stop all, nor what came of the stop", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load, ask } = await signedIn(t, { votum: fake.votum });
  await ask(message());
  Object.assign(fake, { slow: 7000, old: true });
  const soon = async (text: string) => {
    const start = Date.now();
    await browser.sees(text);
    assert.ok(Date.now() - start < 3000, `"${text}" came after ${Date.now() - start} ms`);
  };
  await load();
  await soon("Stop all");
  await soon("Loading…");
  await browser.sees("the menu is attached");
  await browser.click("Stop all");
  await soon("Votum is NOT stopped.");
  await soon("Stop Votum again");
  await browser.sees("the menu is attached");
  await browser.sees("Votum is NOT stopped.");
  assert.deepEqual(browser.errors, []);
});

const long = (lines: number, name: string) => Array.from({ length: lines }, (_, i) => `${name} ${i} of the menu.`).join("\n");
/**
 * Notes in each frame which lines of what is signed are whole on the screen, just before the browser draws it.
 * Frames of the fade to a new page don't count. The page can't know that it is watched.
 */
const watcher = `(() => {
  let bar;
  const look = () => {
    requestAnimationFrame(look);
    const now = document.querySelector(".actions");
    if (now !== bar) { bar = now; window.lines = new Set(); }
    if (!bar || document.documentElement.matches(":active-view-transition")) return;
    const all = new Set();
    const top = Math.max(0, document.querySelector("#notice").getBoundingClientRect().bottom), bottom = Math.min(innerHeight, bar.getBoundingClientRect().top);
    document.querySelectorAll("main .request").forEach((part, p) => {
      const texts = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
      for (let n = 0; texts.nextNode(); n++) {
        // A closed fold isn't on the screen.
        if (!texts.currentNode.parentElement.checkVisibility()) continue;
        const range = document.createRange();
        range.selectNodeContents(texts.currentNode);
        [...range.getClientRects()].forEach((box, i) => {
          all.add([p, n, i].join());
          if (box.top >= top && box.bottom <= bottom) lines.add([p, n, i].join());
        });
      }
    });
    window.drawn = { missing: [...all].filter((line) => !lines.has(line)).length, all: all.size };
  };
  requestAnimationFrame(look);
})()`;
const watch = `({ label: document.querySelector(".actions .primary").innerText, ...window.drawn })`;
/** The fade to a new page is over, and the page has counted what it shows. */
const still = `!document.documentElement.matches(":active-view-transition") && new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))))`;

test("Read on: at every size, Approve comes only after each line of what is signed was on the screen", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load } = await signedIn(t, { votum: fake.votum });
  await browser.call("Page.addScriptToEvaluateOnNewDocument", { source: watcher });
  for (const warnings of [[], ["unanswered", "placeholder", "failed-check"]]) {
    fake.items.length = 0;
    fake.add(votumMessage({ warnings, body: long(12, "Votum's line"), message: { body: long(50, "Line") }, thread: { ...conversation, id: "thread-481", unanswered: warnings.length > 0, messages: [{ from: "priya@example.com", at: "Monday", text: long(15, "Earlier"), mine: false }] } }));
    for (const [width, height, mobile] of [[1280, 900], [390, 844, true], [844, 390, true], [667, 375, true], [640, 360], [667, 320, true], [320, 256]] as [number, number, boolean?][]) {
      const size = `${width}x${height} with ${warnings.length} warnings`;
      await browser.resize(width, height, mobile);
      await load();
      await browser.sees("thread-481");
      // As fast as the page takes them, and only while it still says so: then a press approves.
      const now = await browser.run(`new Promise((resolve) => {
        const channel = new MessageChannel();
        const end = performance.now() + 15000;
        channel.port1.onmessage = () => {
          const now = ${watch};
          if (now.label !== "Read on to approve" || performance.now() > end) return resolve(now);
          document.querySelector(".actions .primary").click();
          channel.port2.postMessage("");
        };
        channel.port2.postMessage("");
      })`);
      assert.deepEqual([now.label, now.missing], ["Approve", 0], `${size}: ${now.missing} of ${now.all} lines never seen`);
      assert.ok(await browser.run(`(() => { const bar = document.querySelector(".actions"); return getComputedStyle(bar).position === "static" || bar.offsetHeight <= innerHeight / 2; })()`), `${size}: the bar leaves room`);
      assert.equal(await browser.run("document.documentElement.scrollWidth <= innerWidth"), true, `${size}: nothing sticks out sideways`);
    }
  }
  assert.equal(fake.items[0].state, "pending", "reading answers nothing");
  assert.deepEqual(browser.errors, []);
});

test("Read on: a jump to the end leaves the middle unread, and a short message needs no step", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load } = await signedIn(t, { votum: fake.votum });
  const label = () => browser.run(`document.querySelector(".actions .primary").innerText`);
  fake.add(votumMessage({ message: { body: long(80, "Line") } }));
  for (const [width, height, mobile] of [[1280, 900], [390, 844, true]] as [number, number, boolean?][]) {
    await browser.resize(width, height, mobile);
    await load();
    await browser.sees("Line 79 of");
    await browser.until(still);
    await browser.run("window.scrollTo(0, 1e6)");
    await browser.until(still);
    assert.equal(await label(), "Read on to approve");
    const end = await browser.run("scrollY");
    await browser.click("Read on to approve");
    assert.ok(await browser.run("scrollY") < end, "it goes back to the first line that was skipped");
    await browser.approve.call({ ...browser, click: async () => {} });
  }
  fake.items.length = 0;
  fake.add(votumMessage());
  await browser.resize(1280, 1200);
  await load();
  await browser.sees("Can you send the menu?");
  // All of it is on the screen at once: Approve comes without a step, once the page has looked.
  await browser.until(`document.querySelector(".actions .primary")?.innerText === "Approve"`, "Approve without a step");
  await browser.resize(1000, 500);
  fake.items.length = 0;
  fake.add(votumMessage({ warnings: ["hidden-characters"], thread: { ...conversation, unanswered: false, messages: [{ from: "p", at: "x", text: long(12, "Earlier"), mine: false }] } }));
  await load();
  await browser.sees("Earlier 11");
  await browser.until(still);
  assert.equal(await label(), "Read on to approve", "the conversation is still below");
});

test("Read on: Why and everything else on a request has to be read too, for Human Review's, Votum's and Portunus's requests", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const portunus = fakePortunus(t);
  const { browser, ask, state, origin } = await signedIn(t, { votum: fake.votum, portunus: portunus.portunus });
  await browser.call("Page.addScriptToEvaluateOnNewDocument", { source: watcher });
  const facts = Array.from({ length: 40 }, (_, i) => `Left out: mail ${i} from Priya, on day ${i}.`);
  const why = ["She asked for the menu on Tuesday.", "", ...facts, "", "INCOMPLETE, not ready."].join("\n");
  const oneLine = [...facts, "INCOMPLETE, not ready."].join(" ");
  const label = `document.querySelector(".actions .primary").innerText`;
  // The lines of the reason that were whole above the answers in any frame, and how many there are.
  const watchWhy = `(() => {
    const text = [...document.querySelectorAll("main .request h2")].find((title) => /^Why(, says who asks)?$/.test(title.innerText)).nextElementSibling;
    const range = document.createRange();
    range.selectNodeContents(text);
    window.seen = new Set();
    const look = () => {
      const boxes = [...range.getClientRects()].filter((box) => box.width > 0), low = document.querySelector(".actions").getBoundingClientRect().top;
      const tops = [...new Set(boxes.map((box) => Math.round(box.top)))];
      window.all = tops.length;
      tops.forEach((top, i) => { if (top >= 0 && top + boxes[0].height <= low) window.seen.add(i); });
      window.watching = requestAnimationFrame(look);
    };
    look();
    return text.innerText;
  })()`;
  const read = async (what: string, last: string, approve = "Approve", more = "Read on to approve", reason = why, least = facts.length + 2) => {
    await browser.sees("INCOMPLETE, not ready.");
    await browser.until(still);
    assert.equal(await browser.run(watchWhy), reason, `${what}: its line breaks are kept`);
    assert.equal(await browser.run("document.documentElement.scrollWidth <= innerWidth"), true, `${what}: nothing sticks out sideways`);
    await browser.sees(last);
    assert.equal(await browser.run(label), more, `${what}: the reason is still below`);
    await browser.until(`((next) => { if (next.innerText.startsWith("Read on")) next.click(); return next.innerText === ${JSON.stringify(approve)}; })(document.querySelector(".actions .primary"))`);
    const { missing, all } = await browser.run("window.drawn");
    assert.equal(missing, 0, `${what}: ${missing} of ${all} lines of the request never seen`);
    const [seen, lines] = await browser.run("[window.seen.size, window.all]");
    assert.ok(lines >= least, `${what}: each fact has its own line, ${lines} lines`);
    assert.equal(seen, lines, `${what}: all lines of the reason were on the screen`);
  };
  for (const [width, height, mobile] of [[390, 844, true], [320, 256], [1280, 900]] as [number, number, boolean?][]) {
    await browser.resize(width, height, mobile);
    const asked = await ask({ ...message(), why, ifRefused: "She waits longer.", links: [{ label: "The order", url: "https://example.com/order" }], checks: [{ name: "Address", passed: true, note: "Only seen once before." }] });
    assert.ok(asked.requestId, JSON.stringify(asked));
    await browser.open(`${origin}/r/${asked.requestId}`);
    await read(`own, ${width}x${height}`, "Only seen once before.");
    assert.equal(state(asked), "pending", "reading answers nothing");
    for (const request of [votumMessage({ why }), votumComment({ why }), votumRequest({ why }), { ...fallenShort(), why }]) {
      const item = fake.add(request);
      await browser.open(`${origin}/votum/${item.requestHash}`);
      await read(`Votum ${request.title}, ${width}x${height}`, "Exact version", ...(request.asks === "overrule" ? ["Let it through", "Read on"] : []));
      assert.equal(item.state, "pending", "reading answers nothing");
    }
    // Portunus's reason is one line, so it is only long.
    const asking = portunus.add(portunusRequest({ requestId: `req-${width}`, reason: oneLine, terminal: `portunus requests show req-${width}` }));
    await browser.open(`${origin}/portunus/${asking.requestHash}`);
    await read(`Portunus, ${width}x${height}`, `portunus requests show req-${width}`, "Approve", "Read on to approve", oneLine, 5);
    assert.equal(portunus.items().find((one) => one.requestHash === asking.requestHash).done, undefined, "reading answers nothing");
  }
  assert.deepEqual(browser.errors, []);
});

test("Read on: taps on a frozen page and a held key get nobody past what was drawn", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load } = await signedIn(t, { votum: fake.votum });
  await browser.call("Page.addScriptToEvaluateOnNewDocument", { source: watcher });
  await browser.resize(1280, 900);
  const open = async (lines: number) => {
    fake.items.length = 0;
    fake.add(votumMessage({ message: { body: long(lines, "Line") } }));
    await load();
    await browser.sees(`Line ${lines - 1} of`);
    await browser.until(still);
    await browser.run(`document.querySelector(".actions .primary").focus()`);
    assert.equal((await browser.run(watch)).label, "Read on to approve");
  };
  const key = (key: object) => browser.call("Input.dispatchKeyEvent", key);
  const enter = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 };
  const frozen = async (press: () => Promise<unknown>[]) => {
    const busy = browser.run("(() => { for (const end = performance.now() + 600; performance.now() < end;); })()");
    await Promise.all([busy, ...press()]);
    await browser.until(still);
    await browser.until(still);
  };
  const nothingMissed = async (what: string) => {
    const { label, missing } = await browser.run(watch);
    if (label === "Approve") assert.equal(missing, 0, `${what}: ${missing} lines never drawn`);
    assert.equal(fake.items[0].state, "pending", what);
    assert.equal(await browser.run(`document.querySelector(".actions .primary").getAttribute("aria-busy")`), null, `${what}: nothing was approved`);
  };

  // Long enough for two steps, so the third press would approve.
  for (const lines of [60, 100]) {
    await open(lines);
    const { x, y } = await browser.run(`(({ left, top, width, height }) => ({ x: left + width / 2, y: top + height / 2 }))(document.querySelector(".actions .primary").getBoundingClientRect())`);
    await frozen(() => [1, 2, 3].flatMap(() => ["mousePressed", "mouseReleased"].map((type) => browser.call("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }))));
    await nothingMissed(`three taps, ${lines} lines`);

    await open(lines);
    await key({ type: "keyDown", text: "\r", ...enter });
    await browser.until(still);
    const after = await browser.run("scrollY");
    assert.ok(after > 0, "Enter reads on");
    for (let i = 0; i < 30; i += 1) await key({ type: "keyDown", text: "\r", autoRepeat: true, ...enter });
    await browser.until(still);
    assert.equal(await browser.run("scrollY"), after, "holding it does nothing more");
    await key({ type: "keyUp", ...enter });
    await nothingMissed(`Enter held, ${lines} lines`);
  }
  await browser.approve();
  await browser.until(`!document.querySelector(".actions")`);
  assert.equal(fake.items[0].state, "approved");
  assert.deepEqual(browser.errors, []);
});

test("Votum resumed while Human Review is stopped: the page says so and can stop it again", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load } = await signedIn(t, { votum: fake.votum });
  await browser.click("Stop all");
  await browser.sees("Votum is stopped too.");
  fake.stopped = null;
  await browser.sees("Votum is NOT stopped.");
  assert.doesNotMatch(await browser.run("document.body.innerText"), /Votum is stopped too|Everything is stopped/);
  fake.down = true;
  await load();
  await browser.sees("Votum may not be stopped.");
  fake.down = false;
  for (const page of ["History", "Settings"]) {
    await browser.click(page);
    await browser.sees("Votum is NOT stopped.");
  }
  await browser.click("Stop Votum again");
  await browser.sees("Votum is stopped too.");
  assert.ok(fake.stopped);
});

test("Votum's or Human Review's lost confirmation: the page doesn't say that nothing was approved", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load, ask, state } = await signedIn(t, { votum: fake.votum });
  const unknown = async () => {
    await browser.approve();
    await browser.sees("it isn't known whether");
    assert.match(await browser.run(`document.querySelector("#notice").innerText`), /^(?!.*Nothing was approved).*Look in History/s);
  };
  const lost = fake.add(votumMessage());
  await load();
  await browser.until(`!!document.querySelector(".actions")`);
  fake.votum.decide = ((decide) => async (decision: object) => { fake.loses = true; await decide.call(fake.votum, decision).finally(() => { fake.loses = false; }); })(fake.votum.decide);
  await unknown();
  assert.equal(lost.state, "approved");

  const asked = await ask(message());
  await load();
  await browser.sees("Email to priya@example.com");
  await browser.run(`window.fetch = ((real) => async (path, options) => { const answer = await real(path, options); if (path.endsWith("/answer")) throw new TypeError("lost"); return answer; })(window.fetch)`);
  await unknown();
  assert.equal(state(asked), "approved");

  await ask(message());
  await load();
  await browser.until(`!!document.querySelector(".actions")`);
  await browser.run(`window.fetch = async () => { throw new TypeError("offline"); }`);
  await browser.approve();
  await browser.sees("can't be reached. Nothing was approved.");
});

test("Votum's recipients stand one by one, and an attachment's whole hash is there", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load } = await signedIn(t, { mobile: true, votum: fake.votum });
  const sha256 = "0123456789abcdef".repeat(4);
  fake.add(votumMessage({ message: { to: ["priya@example.com, ben@example.com", "sam@example.com"], attachments: [{ name: "menu.pdf", sha256, size: 2048 }] } }));
  await load();
  await browser.sees(sha256);
  assert.deepEqual(await browser.run(`[...document.querySelectorAll(".card .one")].map((one) => one.innerText)`), ["priya@example.com, ben@example.com", "sam@example.com"]);
});

test("Votum resumed while a request is open: only the banner changes", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load } = await signedIn(t, { votum: fake.votum });
  fake.add(votumMessage());
  await load();
  await browser.sees("the menu is attached");
  assert.equal(await browser.run(`document.querySelector("#top [aria-current]").innerText`), "Waiting");
  await browser.run(`document.querySelector(".rail a").click()`);
  await browser.until(`location.pathname.startsWith("/votum/") && document.querySelector("#top [aria-current]")?.innerText === "Waiting"`);
  await browser.click("Stop all");
  await browser.sees("Votum is stopped too.");
  await browser.sees("the menu is attached");
  await browser.click("Refuse");
  await browser.type(".actions textarea", "Not today");
  await browser.run(`window.card = document.querySelector(".card")`);
  fake.stopped = null;
  await browser.sees("Votum is NOT stopped.");
  assert.doesNotMatch(await browser.run("document.body.innerText"), /Votum is stopped too/);
  assert.deepEqual(await browser.run(`[card.isConnected, document.querySelector(".actions textarea").value]`), [true, "Not today"]);
  await browser.click("Stop Votum again");
  await browser.sees("Votum is stopped too.");
  assert.ok(fake.stopped);
  assert.deepEqual(browser.errors, []);
});

test("Votum's request without a deadline can be answered and says so", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load } = await signedIn(t, { votum: fake.votum });
  const { rules } = votumRequest();
  const item = fake.add(votumRequest({ asks: "overrule", seat: null, rules: { ...rules, deadlineAt: null } }));
  await load();
  await browser.sees("No deadline");
  await browser.approve("Let it through");
  await browser.type(".actions textarea", "It is urgent");
  await browser.click("Let it through");
  await browser.sees("Votum has your answer.");
  assert.equal(item.state, "overruled");
});

test("Read on: nothing counts as read while the page is zoomed in with two fingers", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load } = await signedIn(t, { mobile: true, votum: fake.votum });
  fake.add(votumMessage({ message: { body: long(40, "Line") } }));
  await load();
  await browser.sees("Line 39 of");
  const label = () => browser.run(`document.querySelector(".actions .primary").innerText`);
  await browser.call("Emulation.setPageScaleFactor", { pageScaleFactor: 3 });
  await browser.until("visualViewport.scale > 2");
  await browser.until(`document.querySelector(".actions .primary").innerText === "Zoom out to approve"`);
  for (let y = 0; y < 4000; y += 100) {
    await browser.run(`window.scrollTo(0, ${y})`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(await label(), "Zoom out to approve");
  await browser.click("Zoom out to approve");
  await browser.call("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await browser.until(`document.querySelector(".actions .primary").innerText === "Read on to approve"`);
  await browser.approve();
  await browser.sees("Votum has your answer.");
  assert.deepEqual(browser.errors, []);
});

test("#8: the log status, the filters, and one request from asked to used, on a phone", { skip }, async (t) => {
  const { browser, ask, load, app } = await signedIn(t, { mobile: true });
  const asked = await ask(message());
  await load();
  await browser.approve();
  await browser.sees("Approved.");
  await app("POST", `/v1/requests/${asked.requestId}/use`, { requestHash: asked.requestHash, threadState: "s1" });
  await app("POST", `/v1/requests/${asked.requestId}/result`, { outcome: "sent" });
  await browser.click("History");
  await browser.sees("The log is intact.");
  await browser.click("Export and check it");
  await browser.sees("Export the log");
  await browser.sees("human-review check-log");
  await browser.sees("Passkey, on the page");
  for (const name of ["person", "channel", "proof", "app", "kind", "state", "from", "to", "neverUsed", "events"]) assert.equal(await browser.run(`!!document.querySelector(".filters [name=${name}]").labels?.length`), true, `${name} has a label`);
  await browser.sees("App added");
  await browser.run(`document.querySelector(".history a").click()`);
  for (const text of ["Asked", "Content hash", asked.requestHash, `Approved by ${OWNER}`, "Passkey, on the page", "Used by", "Sent"]) await browser.sees(text);
  assert.equal(await browser.run("document.documentElement.scrollWidth <= innerWidth"), true, "nothing sticks out sideways");
  assert.deepEqual(browser.errors, []);
});

/** What Votum writes when a panel falls short. */
const fallenShort = () => votumRequest({
  asks: "overrule", seat: null, title: "Add the menu", what: "Merge pull request 7 of example/cafe", why: "The café wants its menu online by Friday.",
  subject: { action: "github.merge_pr", id: "example/cafe#7", revision: "4f2a9c", attributes: { builders: ["menu-agent"], baseRef: "dev" } },
  links: [{ label: "Pull request 7", url: "https://github.example/cafe/pull/7" }],
  findings: [{ seat: "security", voter: "security@model", title: "Prices can be changed by anyone", score: 85, location: "src/menu.ts:12", detail: "The form has no check." }],
  body: `This ballot ended as rejected. You are asked to let it go ahead anyway.
- Group panel can no longer pass: it has 1 vote for out of 3 seats and needs 2 (66 percent).

Group panel: 1 for, 1 against, 0 abstained and 1 without a vote, of 3 seats. It needs 2 for (66 percent).
No vote from: qa.

Votes so far:
- architect (architect@model): for. Small and clear.
- security (security@model): against. Anyone can change the prices.`,
});

test("Votum's panel fell short: the owner sees the votes first, says no, and the history says so", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load } = await signedIn(t, { mobile: true, votum: fake.votum });
  const item = fake.add(fallenShort());
  await load();
  const texts = ["The last word is yours", "1 for, 1 against", "No vote from: qa.", "architect (architect@model): for. Small and clear.", "against. Anyone can change the prices.", "Prices can be changed by anyone", "Pull request 7", "Exact version"];
  await browser.sees("Then this version can't go ahead without a person's approval, even if reviewers vote again.");
  for (const text of texts) await browser.sees(text);
  const order = await browser.run(`${JSON.stringify(texts)}.map((text) => document.querySelector("main .request").innerText.lastIndexOf(text))`);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), "the votes, then the findings, the link and the record");
  assert.equal(await browser.run("document.documentElement.scrollWidth <= innerWidth"), true);
  fake.cantRefuse = true;
  await browser.click("Keep it blocked");
  await browser.sees("This version of Votum can't record a no yet. Your no was not recorded.");
  assert.equal(item.state, "pending");
  fake.cantRefuse = false;
  await browser.click("Keep it blocked");
  await browser.sees("Votum has your answer.");
  assert.deepEqual([item.state, item.decision.choice, item.decision.reason], ["denied", "reject", undefined]);
  await browser.click("History");
  await browser.sees("You kept it blocked");
  await browser.run(`document.querySelector(".history a").click()`);
  await browser.sees("What happened");
  assert.match(await browser.run("document.body.innerText"), /You kept it blocked, (now|.* ago)/);
  // The next page comes before this one has faded in.
  await browser.run(`{ const start = document.startViewTransition.bind(document); document.startViewTransition = (update) => { const fade = start(update); start(() => {}).ready.catch(() => {}); return fade; }; }`);
  await browser.click("History");
  await browser.sees("You kept it blocked");
  assert.deepEqual(browser.errors, []);
});

test("Votum's panel fell short: letting it through needs a reason and reading", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load } = await signedIn(t, { votum: fake.votum });
  const item = fake.add(fallenShort());
  await load();
  await browser.approve("Let it through");
  await browser.until(`document.activeElement === document.querySelector(".actions textarea")`);
  await browser.click("Let it through");
  assert.equal(await browser.run(`document.querySelector(".actions textarea").validity.valueMissing`), true);
  assert.equal(item.state, "pending");
  await browser.type(".actions textarea", "The form is behind the login");
  await browser.click("Let it through");
  await browser.sees("Votum has your answer.");
  assert.deepEqual([item.state, item.decision.choice, item.decision.reason], ["overruled", "overrule", "The form is behind the login"]);
  await browser.click("History");
  await browser.sees("Let through");
});

test("Votum's message or comment through a channel with an odd name shows that name", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, load } = await signedIn(t, { votum: fake.votum });
  fake.add(votumMessage({ message: { channel: "constructor", to: ["priya@example.com"] } }));
  await load();
  await browser.sees("constructor to priya@example.com");
  fake.items.length = 0;
  fake.add(votumComment({ comment: { channel: "constructor" } }));
  await load();
  await browser.sees("Public comment on constructor under a post by");
  assert.doesNotMatch(await browser.run("document.body.innerText"), /function|native code/);
  assert.deepEqual(browser.errors, []);
});

test("an app's own fields can't pass for an email, keep their spaces, and an odd kind shows its name", { skip }, async (t) => {
  const { browser, ask, load, core } = await signedIn(t, { kinds: ["constructor"] });
  core.changeSettings(OWNER, { ...core.settings, kinds: { ...core.settings.kinds, constructor: core.settings.kinds.default } }, "test");
  await ask({ kind: "constructor", why: "The bakery sent its invoice.", content: { type: "fields", title: "Email to  priya@example.com", fields: [
    { label: "From", value: OWNER }, { label: "To", value: "priya@example.com" }, { label: "Subject", value: "A  $5000   flat fee" },
  ] } });
  await load();
  for (const text of ["The app's own fields", "This is not a message.", "A  $5000   flat fee", "Email to  priya@example.com", "This looks like an offer or names an amount of money."]) await browser.sees(text);
  await browser.click("Settings");
  await browser.sees("Kinds of approval");
  assert.ok(await browser.run(`[...document.querySelectorAll("details.kind summary strong")].some((name) => name.innerText === "constructor")`));
  await browser.click("History");
  await browser.sees("Email to  priya@example.com");
  assert.ok(await browser.run(`[...document.querySelectorAll("select option")].some((option) => option.text === "constructor")`));
  assert.doesNotMatch(await browser.run("document.body.innerText"), /function|native code/);
  assert.deepEqual(browser.errors, []);
});

test("a request nobody can approve any more says so, and approving by itself with numbers is a setting", { skip }, async (t) => {
  const { browser, ask, load, core } = await signedIn(t, { kinds: ["invoice.pay"] });
  const rule = core.settings.kinds.default;
  core.changeSettings(OWNER, { ...core.settings, kinds: { ...core.settings.kinds, "invoice.pay": { ...rule, approvers: [SAM] } } }, "test");
  const { requestId } = await ask({ kind: "invoice.pay", why: "The bakery sent its invoice.", content: { type: "fields", title: "Pay the bakery", fields: [{ label: "Amount", value: "5000 EUR" }] } });
  await load();
  await browser.approve();
  await browser.sees("Approved by you. 1 more needed.");
  await browser.sees(`You approved this and can still refuse it. Waiting for ${SAM}.`);
  core.changeSettings(OWNER, { ...core.settings, people: [OWNER], kinds: { ...core.settings.kinds, "invoice.pay": { ...rule, noAnswer: "approve", afterSeconds: 0 } } }, "test");
  await load();
  await browser.sees("This can't be approved any more");
  assert.doesNotMatch(await browser.run("document.body.innerText"), /keeps waiting/);
  await browser.click("Refuse");
  await browser.type("[name=reason]", "Ask again");
  await browser.click("Refuse");
  await browser.sees("Nothing is waiting");
  assert.equal(core.get(requestId).state, "denied");

  await browser.click("Settings");
  await browser.sees("Kinds of approval");
  await browser.run(`[...document.querySelectorAll("details.kind")].find((kind) => kind.innerText.includes("invoice.pay")).open = true`);
  await browser.sees("Even with an app's own fields or a digit");
  const inKind = (code: string) => browser.run(`(() => { const kind = [...document.querySelectorAll("details.kind")].find((kind) => kind.innerText.includes("invoice.pay")); return ${code}; })()`);
  assert.equal(await inKind(`kind.querySelector("[name=numbers]").checked`), false);
  await inKind(`(kind.querySelector("[name=numbers]").click(), kind.querySelector("button.primary").click())`);
  for (let i = 0; !core.settings.kinds["invoice.pay"].approveNumbers && i < 200; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(core.settings.kinds["invoice.pay"].approveNumbers, true);

  const { "invoice.pay": now, ...kinds } = core.settings.kinds;
  core.changeSettings(OWNER, { ...core.settings, kinds: { ...kinds, "invoice.pay": { ...rule, noAnswer: "approve", afterSeconds: 0 } } }, "test");
  await ask({ kind: "invoice.pay", why: "The bakery sent its invoice.", content: { type: "fields", title: "Pay the bakery", fields: [{ label: "Amount", value: "five thousand" }] } });
  await load();
  await browser.sees("It isn't approved by itself, because it has a digit or an app's own fields, which could be an amount of money. It waits for a person.");
  assert.deepEqual(browser.errors, []);
});

test("no single key answers; j, k and g move between requests and / goes to the filter", { skip }, async (t) => {
  const { browser, ask, load } = await signedIn(t);
  await ask(message());
  await ask(message({ content: { to: ["ben@example.com"] } }));
  await ask(message({ content: { to: ["cleo@example.com"] } }));
  await load();
  await browser.until(`!!document.querySelector(".actions .primary")`);
  const press = (key: string) => browser.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "${key}", bubbles: true }))`);
  const title = () => browser.run(`document.querySelector("main h1").innerText`);
  const first = await title();
  for (const key of ["a", "r", "y", "n", "Enter", " "]) await press(key);
  assert.deepEqual(await browser.run(`[document.querySelectorAll(".actions form, .actions [aria-busy]").length, document.querySelector("#notice").innerText, scrollY]`), [0, "", 0]);
  await press("j");
  await browser.until(`document.querySelector("main h1").innerText !== ${JSON.stringify(first)}`);
  await press("k");
  await browser.until(`document.querySelector("main h1").innerText === ${JSON.stringify(first)}`);
  await press("j");
  await browser.sees("2 of 3");
  await press("j");
  await browser.sees("3 of 3");
  await press("g");
  await browser.sees("1 of 3");
  assert.equal(await title(), first);
  await press("/");
  await browser.until(`document.activeElement?.name === "app" && document.querySelector(".waiting").open`, "the filter open, with the focus in it");
});

test("the waiting list filters by app, kind and warning, and says what it leaves out", { skip }, async (t) => {
  const kit = await signedIn(t);
  const { browser, ask, load, core, call } = kit;
  const { token } = core.addApp(OWNER, { name: "Merger", kinds: ["pull-request.merge"] }, "test");
  await ask(message());
  await ask(message({ content: { to: ["ben@example.com"], body: "Hi Ben,\u200B the menu is attached." } }));
  await call("POST", "/v1/requests", action("pull-request.merge"), { Authorization: `Bearer ${token}` });
  await browser.resize(1280, 900);
  await load();
  await browser.sees("3 waiting");
  const choose = (name: string, value: string) => browser.run(`((select) => { select.value = ${JSON.stringify(value)}; select.dispatchEvent(new Event("change")); })(document.querySelector('.waiting [name="${name}"]'))`);
  const rail = (...titles: string[]) => browser.until(`JSON.stringify([...document.querySelectorAll(".rail li .what")].map((node) => node.innerText)) === ${JSON.stringify(JSON.stringify(titles))}`, `the list showing ${titles}`);

  await browser.run(`document.querySelector(".waiting summary").click()`);
  await choose("app", "Merger");
  await browser.sees("1 of 3 waiting");
  await browser.sees("Filter: 1 of 3 shown");
  await rail("Merge pull request 12");
  assert.equal(await browser.run(`document.querySelector("main h1").innerText`), "Merge pull request 12");
  await browser.until(`document.activeElement?.name === "app"`, "the focus stays in the filter");

  await choose("app", "");
  await choose("kind", "message.send");
  await browser.sees("2 of 3 waiting");
  await choose("warning", "hidden-characters");
  await browser.sees("1 of 3 waiting");
  await rail("Email to ben@example.com");
  await choose("warning", "-");
  await rail("Email to priya@example.com");
  await choose("app", "Merger");
  await browser.sees("Nothing waiting matches");
  await browser.sees("3 waiting requests don't match the filter.");
  await browser.click("Show all");
  await rail("Email to priya@example.com", "Email to ben@example.com", "Merge pull request 12");
  assert.equal(await browser.run(`document.querySelector(".waiting").open`), false, "folded again");
  assert.deepEqual(browser.errors, []);
});

test("after an answer comes the next request in the list, and each one is read on its own", { skip }, async (t) => {
  const { browser, ask, load, state } = await signedIn(t);
  const asked = [];
  for (const to of ["ana@example.com", "ben@example.com", "cleo@example.com", "dan@example.com"]) asked.push(await ask(message({ content: { to: [to] } })));
  await browser.resize(1280, 900);
  await load();
  await browser.sees("4 waiting");
  const title = () => browser.run(`document.querySelector("main h1").innerText`);
  await browser.run(`document.querySelector('.rail a[href="/r/${asked[1].requestId}"]').click()`);
  await browser.until(`document.querySelector("main h1").innerText === "Email to ben@example.com"`);
  await browser.approve();
  await browser.sees("Approved.");
  assert.equal(state(asked[1]), "approved");
  await browser.until(`document.querySelector("main h1")?.innerText === "Email to cleo@example.com"`, "the one after it, not the first");
  assert.equal(await browser.run("location.pathname"), `/r/${asked[2].requestId}`, "its own address, so news can't swap it");
  await browser.click("Refuse");
  await browser.type("[name=reason]", "Not today.");
  await browser.click("Refuse");
  await browser.sees("Refused.");
  await browser.until(`document.querySelector("main h1")?.innerText === "Email to dan@example.com"`);
  await browser.approve();
  await browser.until(`document.querySelector("main h1")?.innerText === "Email to ana@example.com"`, "from the last, back to the one before");
  assert.equal(await title(), "Email to ana@example.com");
  assert.deepEqual(browser.errors, []);
});

test("a slow list that is out of date changes neither the address nor what comes next", { skip }, async (t) => {
  const { browser, ask, load } = await signedIn(t);
  const asked = [];
  for (const to of ["ana@example.com", "ben@example.com", "cleo@example.com"]) asked.push(await ask(message({ content: { to: [to] } })));
  await load();
  await browser.click("Next");
  await browser.until(`document.querySelector("main h1")?.innerText === "Email to ben@example.com"`);
  await browser.run(`{ const real = fetch; window.fetch = async (url, ...rest) => { if (String(url).endsWith("/api/queue")) await new Promise((resolve) => setTimeout(resolve, 1000)); return real(url, ...rest); }; }`);
  await browser.approve();
  await browser.until(`location.pathname === "/"`);
  await browser.click("Waiting");
  await browser.until(`document.querySelector("main h1")?.innerText === "Email to cleo@example.com"`);
  assert.equal(await browser.run("location.pathname"), `/r/${asked[2].requestId}`);
  await browser.approve();
  await browser.until(`location.pathname === "/"`);
  await browser.click("History");
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(await browser.run("location.pathname"), "/history");
  assert.deepEqual(browser.errors, []);
});

test("while nothing is waiting, looking for news leaves the focus alone", { skip }, async (t) => {
  const { browser, ask, load } = await signedIn(t);
  await load();
  await browser.sees("Nothing is waiting");
  await browser.run(`document.querySelector('a[href="/history"]').focus(); window.tab = document.activeElement`);
  await browser.run(`document.dispatchEvent(new Event("visibilitychange"))`);
  await new Promise((resolve) => setTimeout(resolve, 6000));
  assert.equal(await browser.run("tab === document.activeElement"), true);
  await ask(message());
  await browser.sees("Email to priya@example.com");
  assert.equal(await browser.run(`document.activeElement === document.querySelector("main")`), true, "not lost when the page changes");
});

test("#26: an early press reads on by itself, other held keys still scroll, and the first moment of Approve doesn't count", { skip }, async (t) => {
  const { browser, ask, state, load } = await signedIn(t);
  const asked = await ask(message({ content: { body: Array.from({ length: 80 }, (_, i) => `Line ${i}`).join("\n") } }));
  await browser.resize(1280, 900);
  await load();
  // In the same moment the button appears, so nothing has counted yet.
  await browser.until(`((next) => next && (next.click(), true))(document.querySelector(".actions .primary"))`);
  await browser.until("scrollY > 0", "the early press reads on");
  assert.equal(state(asked), "pending");
  const stopped = (key: string) => browser.run(`!document.querySelector(".actions .primary").dispatchEvent(new KeyboardEvent("keydown", { key: "${key}", repeat: true, bubbles: true, cancelable: true }))`);
  assert.deepEqual([await stopped("Enter"), await stopped("PageDown"), await stopped("Tab")], [true, false, false]);
  // Presses the button in the frame in which it becomes "Approve".
  await browser.run(`new Promise((done) => { const button = document.querySelector(".actions .primary"); new MutationObserver(() => { if (button.innerText === "Approve") { button.click(); done(); } }).observe(button, { childList: true }); const next = () => { if (button.innerText !== "Approve") { button.click(); setTimeout(next, 100); } }; next(); })`);
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(state(asked), "pending");
  assert.equal(await browser.run(`document.querySelector(".actions .primary").getAttribute("aria-busy")`), null);
  await browser.approve();
  await browser.sees("Approved.");
  assert.equal(state(asked), "approved");
  assert.deepEqual(browser.errors, []);
});

test("#27: titles, names, errors at their field, focus after Back, and the keys can be switched off", { skip }, async (t) => {
  const { browser, ask, load, origin } = await signedIn(t);
  const title = (text: string) => browser.until(`document.title === ${JSON.stringify(`${text} · Human Review`)}`);
  const focused = (text: string) => browser.until(`document.activeElement.innerText === ${JSON.stringify(text)}`, `the focus on "${text}"`);
  await title("Waiting");
  // Looking for news without any, as every few seconds, leaves the title alone.
  await browser.run(`document.dispatchEvent(new Event("visibilitychange"))`);
  await new Promise((resolve) => setTimeout(resolve, 500));
  await title("Waiting");
  await ask(message({ thread: { ...message().thread, unanswered: true } }));
  await ask(message({ content: { to: ["ben@example.com"] } }));
  await load();
  await browser.click("Refuse");
  await browser.click("Back");
  await focused("Refuse");
  await browser.click("Edit");
  await browser.click("Back");
  await focused("Edit");
  assert.equal(await browser.run(`document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true, cancelable: true }))`), false, "an Enter still held from Back doesn't press Edit");
  assert.equal(await browser.run(`(() => {
    const key = (repeat) => document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", repeat, bubbles: true, cancelable: true }));
    const refuse = [...document.querySelectorAll(".actions button")].find((button) => button.innerText === "Refuse");
    refuse.focus(); key(false); refuse.click();
    return document.activeElement.name + key(true) + key(false) + key(true);
  })()`), "reasonfalsetruetrue", "an Enter held on Refuse writes nothing into the reason, and one pressed there does");
  await browser.click("Back");

  await browser.click("Settings");
  await title("Settings");
  await browser.click("Add a person");
  await browser.type(".inline [name=person]", SAM);
  await browser.until(`((form) => (form.requestSubmit(), true))(document.querySelector(".inline [name=person]").form)`);
  await browser.until(`!!document.querySelector('[aria-label="Remove ${SAM}"]')`);
  await browser.click("Add a kind");
  await browser.type("[name=kind]", "message.send");
  await browser.until(`((form) => (form.requestSubmit(), true))(document.querySelector("[name=kind]").form)`);
  await browser.until(`((input) => input.getAttribute("aria-invalid") === "true" && document.getElementById(input.getAttribute("aria-describedby")).innerText.includes("already listed") && document.activeElement === input)(document.querySelector("[name=kind]"))`);
  assert.equal(await browser.run(`document.querySelector(".inline .wrong").getBoundingClientRect().top >= document.querySelector("[name=kind]").getBoundingClientRect().bottom`), true, "the error stands under its field");

  await browser.run(`document.querySelector('[aria-label="Remove ${SAM}"]').scrollIntoView()`);
  await browser.run(`[...document.querySelectorAll("label")].find((label) => label.innerText.includes("keys j, k, g and /")).querySelector("input").click()`);
  await browser.click("Waiting");
  await browser.sees("1 of 2");
  const before = await browser.run(`document.querySelector("main h1").innerText`);
  await browser.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }))`);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.deepEqual(await browser.run(`[document.querySelector("main h1").innerText, document.querySelectorAll(".keys").length]`), [before, 0]);

  await browser.open(`${origin}/enrol`);
  await title("Set up a passkey");
  await browser.type("[name=code]", "WRONG");
  await browser.click("Create passkey");
  await browser.until(`document.querySelector("[name=code]").getAttribute("aria-invalid") === "true" && document.querySelector("label + .wrong").innerText.includes("wrong or too old")`);
  assert.deepEqual(browser.errors, []);
});

test("Read on: every line of a long title was on the screen before Approve, for Human Review's and Votum's requests", { skip }, async (t) => {
  const fake = await fakeVotum(t);
  const { browser, ask, load } = await signedIn(t, { votum: fake.votum });
  const title = Array.from({ length: 38 }, (_, i) => `word${i}`).join(" ");
  const read = async (what: string) => {
    await browser.sees("word37");
    await browser.until(still);
    // Which lines of the title were whole above the answers, in any frame.
    await browser.run(`(() => { const range = document.createRange(); range.selectNodeContents(document.querySelector("main h1")); window.seen = new Set();
      const look = () => { const tops = [...new Set([...range.getClientRects()].map((r) => Math.round(r.top)))]; window.lines = tops.length; const height = range.getClientRects()[0].height; const low = document.querySelector(".actions").getBoundingClientRect().top;
        tops.forEach((top, i) => { if (top >= -2 && top + height <= low + 2) window.seen.add(i); }); window.watching = requestAnimationFrame(look); }; look(); })()`);
    await browser.until(`((next) => { if (next.innerText.startsWith("Read on")) next.click(); return next.innerText === "Approve"; })(document.querySelector(".actions .primary"))`);
    const [seen, lines] = await browser.run("[window.seen.size, window.lines]");
    assert.ok(lines > 3, `${what}: the title is long enough, ${lines} lines`);
    assert.equal(seen, lines, `${what}: all lines of the title were on the screen`);
  };
  await browser.resize(667, 320, true);
  const asked = await ask(action("pull-request.merge", { content: { type: "action", title, target: "example/cafe#12", revision: "a".repeat(40) } }));
  assert.ok(asked.requestId, JSON.stringify(asked));
  await load();
  await read("own");
  const item = fake.add(votumRequest({ title }));
  await browser.open(`${await browser.run("location.origin")}/votum/${item.requestHash}`);
  await read("Votum");
  assert.deepEqual(browser.errors, []);
});

test("an error page goes away by itself when the service answers again", { skip }, async (t) => {
  const { browser, ask } = await signedIn(t);
  await ask(message());
  await browser.click("History");
  await browser.click("Waiting");
  await browser.sees("Email to priya@example.com");
  await browser.click("History");
  await browser.sees("More filters");
  await browser.run(`(() => { const real = window.fetch; window.fetch = (path, ...rest) => String(path).startsWith("/api/queue") ? Promise.reject(new TypeError("offline")) : real(path, ...rest); window.back = () => { window.fetch = real; }; })()`);
  await browser.click("Waiting");
  await browser.sees("This didn't load");
  await browser.run("window.back()");
  await browser.until(`!!document.querySelector(".actions")`, "the list came back without a press");
});

test("Back can't be pressed while the passkey is asked for Approve anyway", { skip }, async (t) => {
  const { browser, ask, state, load } = await signedIn(t);
  const asked = await ask(message({ thread: { ...message().thread, unanswered: true } }));
  await load();
  await browser.run(`(() => { const real = window.fetch; window.fetch = async (path, ...rest) => { if (String(path).endsWith("/challenge")) await new Promise((done) => { window.goOn = done; }); return real(path, ...rest); }; })()`);
  await browser.approveAnyway();
  await browser.until("!!window.goOn");
  assert.equal(await browser.run(`[...document.querySelectorAll(".actions button")].find((button) => button.innerText === "Back").disabled`), true);
  await browser.run("window.goOn()");
  await browser.sees("Approved.");
  assert.equal(state(asked), "approved");
});

test("First steps: the list stays until every step is done, then it goes away", { skip }, async (t) => {
  const { browser, load, core, push, call } = await signedIn(t, { mobile: true });
  const steps = () => browser.run(`[...document.querySelectorAll(".setup li")].map((step) => [step.firstChild.textContent, step.classList.contains("done")])`);
  for (const id of [...core.apps.keys()]) core.removeApp(OWNER, id, "test");
  await load();
  await browser.sees("First steps");
  assert.deepEqual(await steps(), [["A passkey on this device", true], ["Notifications on this device", false], ["An app that wants to send", false], ["A first request", false]]);
  await browser.sees("Add it in Settings");
  assert.equal(await browser.run(`!!document.querySelector(".setup button")`), true, "notifications turn on right here");

  const { token } = core.addApp(OWNER, { name: "Mailer", kinds: ["message.send"] }, "test");
  push.subscribe(OWNER, "https://fcm.googleapis.com/fcm/send/a-phone");
  await load();
  await browser.until(`document.querySelectorAll(".setup .done").length === 3`);
  assert.equal(await browser.run(`document.body.innerText.includes("When an agent wants to send something")`), false);

  await call("POST", "/v1/requests", message(), { Authorization: `Bearer ${token}` });
  await load();
  await browser.click("Refuse");
  await browser.type("[name=reason]", "Not yet");
  await browser.click("Refuse");
  await browser.sees("When an agent wants to send something, it shows up here.");
  assert.equal(await browser.run(`!!document.querySelector(".setup")`), false);
  assert.equal(await browser.run("document.documentElement.scrollWidth <= innerWidth"), true, "nothing sticks out sideways");
  assert.deepEqual(browser.errors, []);
});

/** Signed in, with one press for the kinds that allow it out of the box, and every email caught. */
async function fromEmail(t: any) {
  const sent: { text: string }[] = [];
  const kit = await signedIn(t, { press: true, mail: async (_to: string, mail: { text: string }) => { sent.push(mail); } });
  /** The button of the last email for this request, as the person opens it. */
  const link = async (asked: any) => {
    await kit.mailer.flush();
    const found = sent.flatMap(({ text }) => [...text.matchAll(/Review and approve: (\S+)/g)].map(([, url]) => url)).filter((url) => url.includes(`/r/${asked.requestId}?`)).at(-1);
    assert.ok(found, `an email for ${asked.requestId}`);
    return found;
  };
  return { ...kit, link, mailOf: (url: string) => new URL(url).searchParams.get("email") };
}

test("Email: the button opens the request, one press answers it, the reading still counts, and the log says it came from the email", { skip }, async (t) => {
  const { browser, ask, core, link, mailOf } = await fromEmail(t);
  const asked = await ask(message({ why: long(60, "Reason") }));
  const url = await link(asked);
  // The passkey can't answer here: if the page asked for it, nothing would happen.
  await browser.verified(false);
  await browser.open(url);
  await browser.sees("One press answers this, because you are signed in here.");
  assert.equal(await browser.run(`document.querySelector(".actions .primary").innerText`), "Read on to approve", "one press replaces the passkey, not the reading");
  await browser.approve();
  await browser.sees("Approved.");
  const { state, answers } = core.get(asked.requestId);
  assert.deepEqual([state, answers[0].press, answers[0].email], ["approved", true, mailOf(url)]);
  assert.deepEqual(browser.errors, []);
});

test("Email: the button opens a request whose kind needs the passkey, and the passkey answers it", { skip }, async (t) => {
  const { browser, ask, core, link, mailOf } = await fromEmail(t);
  const { answer, ...rule } = core.settings.kinds["message.send"];
  core.changeSettings(OWNER, { ...core.settings, kinds: { ...core.settings.kinds, "message.send": rule } }, "test");
  const asked = await ask(message());
  const url = await link(asked);
  await browser.open(url);
  await browser.sees("Your passkey is needed for this answer.");
  await browser.approve();
  await browser.sees("Approved.");
  const { state, answers } = core.get(asked.requestId);
  assert.deepEqual([state, answers[0].press, answers[0].email], ["approved", undefined, mailOf(url)]);
  assert.deepEqual(browser.errors, []);
});

test("Email: an old email says it is out of date, for an answered and for a changed request, and answers nothing", { skip }, async (t) => {
  const { browser, ask, core, link } = await fromEmail(t);
  const answered = await ask(message());
  const first = await link(answered);
  await browser.open(first);
  await browser.approve();
  await browser.sees("Approved.");
  await browser.open("about:blank");
  await browser.open(first);
  await browser.sees("The email you came from is out of date: this request isn't waiting any more. Nothing was answered from it.");
  assert.equal(await browser.run(`document.querySelectorAll(".actions").length`), 0, "nothing to answer");
  assert.equal(core.get(answered.requestId).answers.length, 1);

  const changed = await ask(message());
  const second = await link(changed);
  const edited = core.edit(changed.requestId, OWNER, { requestHash: changed.requestHash, subject: "Menu", body: "Hi Priya, the new menu is attached." });
  await browser.open(second);
  await browser.sees("The email you came from is out of date: this request was changed. Nothing was answered from it. Read the new version.");
  assert.equal(core.get(changed.requestId).answers.length, 0);
  assert.equal(core.get(edited.request.requestId).state, "pending", "the new version waits for its own answer");
  assert.deepEqual(browser.errors, []);
});

test("Email: in a browser that isn't signed in, the button asks for the passkey sign-in, then shows the request and the answer still comes from the email", { skip }, async (t) => {
  const { browser, ask, core, link, mailOf, state } = await fromEmail(t);
  const asked = await ask(message());
  const url = await link(asked);
  await browser.call("Network.clearBrowserCookies");
  await browser.open(url);
  await browser.sees("Sign in");
  assert.equal(await browser.run(`document.body.innerText.includes("Hi Priya")`), false, "nothing of the request before the sign-in");
  assert.equal(state(asked), "pending", "opening the link answered nothing");
  await browser.click("Sign in with passkey");
  await browser.sees("One press answers this, because you are signed in here.");
  assert.equal(await browser.run("location.pathname + location.search"), new URL(url).pathname + new URL(url).search);
  await browser.approve();
  await browser.sees("Approved.");
  const { answers } = core.get(asked.requestId);
  assert.deepEqual([state(asked), answers[0].press, answers[0].email], ["approved", true, mailOf(url)]);
  assert.deepEqual(browser.errors, []);
});
