import assert from "node:assert/strict";
import { test } from "node:test";
import { create } from "../examples/local-verifier.ts";
import { openBrowser, skipWithoutBrowser } from "./browser.ts";
import { OWNER, engine, refuses } from "./helpers.ts";
import { service } from "./service.ts";

export const invoice = (over: any = {}) => ({
  kind: "new.kind", why: "The bakery sent its invoice for March.", ...over,
  content: {
    type: "fields", title: "Pay the bakery's invoice for March",
    fields: [
      { label: "Pay to", value: "Rye & Co, example.com" },
      { label: "Amount", value: "412.50 EUR" },
      { label: "IBAN", value: "DE00 0000 0000 0000 0000 00", format: "code" },
      { label: "Note", value: "Invoice 2026-03\nThank you for the bread." },
    ],
    ...over.content,
  },
});

test("an app's own kind: its fields are checked, signed and given back exactly", (t) => {
  const { ask, approve, use } = engine(t);
  const entry = approve(ask(invoice()));
  assert.deepEqual(entry.request.warnings, []);
  assert.deepEqual(use(entry, {}).content, invoice().content);
});

test("an app's own kind refuses what could mislead", (t) => {
  const { ask, core } = engine(t);
  const field = (fields: object[]) => invoice({ content: { fields } });
  assert.throws(() => ask(field([])), refuses("invalid-input"), "no fields");
  assert.throws(() => ask(field([{ label: "Amount", value: "1" }, { label: "amount ", value: "1000" }])), refuses("invalid-input"), "a label twice");
  assert.throws(() => ask(field([{ label: "Amount", value: "1", format: "html" }])), refuses("invalid-input"), "an unknown format");
  assert.throws(() => ask(field([{ label: "Amount", value: "1", extra: true }])), refuses("invalid-input"), "an unknown field");
  assert.throws(() => ask(field([{ label: "Two\nlines", value: "1" }])), refuses("invalid-input"), "a label over two lines");
  assert.throws(() => ask(field([{ label: "Pay to", value: "{{company_name}}" }])), refuses("unfilled-placeholder"));
  assert.throws(() => ask(invoice({ kind: "message.send" })), refuses("invalid-input"), "a message kind needs a message");
  assert.equal(core.entries.size, 0);
  assert.equal(ask(field([{ label: "Template", value: "Hi {{name}}", format: "code" }])).state, "pending", "code is meant exactly");
  assert.deepEqual(ask(field([{ label: "Pay to", value: "Rye‮oc &" }])).request.warnings, ["hidden-characters"]);
  assert.deepEqual(ask(field([{ label: "Pay to", value: "[Supplier] TBD" }])).request.warnings, ["placeholder"]);
});

test("an app's own kind uses the default settings until the owner sets its own", (t) => {
  const { ask } = engine(t, { "new.kind": { approvals: 2, approvers: [OWNER, "sam@example.com"] } });
  assert.equal(ask(invoice()).request.rule.approvals, 2);
  const plain = engine(t);
  assert.equal(plain.ask(invoice()).request.rule.noAnswer, "wait");
});

test("the page shows every field of an app's own kind, and Approve waits for all of them", { skip: skipWithoutBrowser }, async (t) => {
  const kit = await service(t, { verifier: (origin) => create({ origin }), kinds: ["invoice.pay"] });
  const browser = await openBrowser(t, { mobile: true });
  await browser.open(`${kit.origin}/enrol`);
  await browser.type("[name=person]", OWNER);
  await browser.type("[name=code]", "DEMO");
  await browser.click("Create passkey");
  await browser.sees("has a passkey now");
  await browser.click("Sign in with passkey");
  await browser.sees("Nothing is waiting");
  const long = invoice({ kind: "invoice.pay" });
  long.content.fields.push({ label: "Lines", value: "One loaf of rye, 4.50 EUR\n".repeat(60) });
  const asked = (await kit.app("POST", "/v1/requests", long)).body;
  await browser.open("about:blank");
  await browser.open(kit.origin);
  await browser.sees("Pay the bakery's invoice for March");
  for (const text of ["Pay to", "Rye & Co, example.com", "412.50 EUR", "DE00 0000 0000 0000 0000 00", "Thank you for the bread."]) await browser.sees(text);
  assert.equal(await browser.run(`document.querySelector(".actions .primary").innerText`), "Read on");
  assert.equal(await browser.run(`[...document.querySelectorAll("dd code.exact")].map((n) => n.innerText).join()`), "DE00 0000 0000 0000 0000 00");
  assert.equal(await browser.run("document.documentElement.scrollWidth <= innerWidth"), true, "nothing sticks out sideways");
  assert.equal(kit.core.get(asked.requestId).state, "pending");
  assert.deepEqual(browser.errors, []);
});
