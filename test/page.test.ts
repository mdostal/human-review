import assert from "node:assert/strict";
import { test } from "node:test";
import { create } from "../examples/local-verifier.ts";
import { openBrowser, skipWithoutBrowser } from "./browser.ts";
import { OWNER, action, message } from "./helpers.ts";
import { service } from "./service.ts";

const skip = skipWithoutBrowser;

async function signedIn(t: any, options = {}) {
  const kit = await service(t, { verifier: (origin) => create({ origin }) });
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
  await browser.run(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }))`);
  await browser.until(`document.querySelector(".actions .primary").innerText === "Approve"`);
  assert.equal(state(asked), "pending", "the first press only scrolled");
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
  await browser.click("message.send1 approval; no answer: keeps waiting").catch(() => browser.run(`document.querySelectorAll("details")[1].open = true`));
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
    content: { type: "action", title: "<img src=x onerror=alert(1)>", target: "example/cafe#12", text: "safe" + String.fromCharCode(0x202e) + "live" },
    links: [{ label: "Our bank", url: "https://evil.example/login" }],
  }));
  await load();
  await browser.sees("<img src=x onerror=alert(1)>");
  await browser.sees("U+202E");
  await browser.sees("evil.example");
  await browser.sees("holds hidden characters");
  assert.equal(await browser.run(`document.querySelectorAll("main img").length`), 0);
  assert.deepEqual(browser.errors, []);
});
