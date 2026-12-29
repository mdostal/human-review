import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { Log, readLog } from "../src/log.ts";
import { MINUTE, OWNER, SAM, action, engine, merge, message, refuses } from "./helpers.ts";

const HOUR = 60 * MINUTE;

test("R4: seven requests in five minutes all wait, and none can be used", (t) => {
  const { ask, use, pass } = engine(t);
  const seven = Array.from({ length: 7 }, () => { pass(40_000); return ask(); });
  for (const entry of seven) {
    assert.equal(entry.state, "pending");
    assert.throws(() => use(entry), refuses("not-approved"));
  }
});

test("R2: a message without a reason, contact type or conversation, or with a placeholder, never gets in", (t) => {
  const { ask, core } = engine(t);
  assert.throws(() => ask(message({ why: undefined })), refuses("missing-reason"));
  assert.throws(() => ask(message({ contactType: undefined })), refuses("missing-contact-type"));
  assert.throws(() => ask(message({ thread: undefined })), refuses("missing-conversation"));
  for (const body of ["Hi {{first_name}}", "Hi [Name],", "Hi <your name>", "Dear [Company Name]", "Hi ${name}"]) {
    assert.throws(() => ask(message({ content: { body } })), refuses("unfilled-placeholder"), body);
  }
  assert.equal(core.entries.size, 0);
  assert.equal(ask(message({ content: { body: "Hay de todo en el menú [1] <3" } })).state, "pending");
});

test("R3: an app only asks for its own kinds; a kind without settings uses the default", (t) => {
  const { ask } = engine(t);
  assert.throws(() => ask(action("payment.send")), refuses("kind-not-allowed"));
  assert.throws(() => ask(action("New Kind")), refuses("invalid-input"));
  assert.equal(ask(action("new.kind")).request.rule.noAnswer, "wait");
});

test("R13: an approval works once, for the same content and conversation, and expires", (t) => {
  const { ask, approve, use, pass, core } = engine(t);
  const good = approve(ask());
  assert.throws(() => use({ ...good, requestHash: "0".repeat(64) }), refuses("hash-mismatch"));
  assert.throws(() => use(good, {}), refuses("invalid-input"));
  assert.equal((use(good).content as any).body, "Hi Priya, the menu is attached.");
  assert.throws(() => use(good), refuses("not-approved"));

  const moved = approve(ask());
  assert.throws(() => use(moved, { threadState: "s2" }), refuses("thread-changed"));
  assert.throws(() => use(moved), refuses("not-approved"), "a changed conversation ends the approval for good");

  const late = approve(ask());
  pass(24 * HOUR);
  assert.throws(() => use(late), refuses("not-approved"));
  assert.equal(core.get(late.request.requestId).state, "expired");
});

test("R7: an unanswered message needs its own yes", (t) => {
  const { ask, approve } = engine(t);
  const entry = ask(message({ thread: { id: "t1", state: "s1", unanswered: true, messages: [] } }));
  assert.throws(() => approve(entry), refuses("warning-not-accepted"));
  assert.equal(approve(entry, OWNER, { acknowledged: ["unanswered"] }).state, "approved");
});

test("R8: an offer needs the owner and is never automatic", (t) => {
  const { ask, approve } = engine(t, { "message.send": { approvers: [OWNER, SAM], noAnswer: "approve", afterSeconds: 0 } });
  assert.equal(ask().state, "approved", "a plain message is automatic here");
  for (const body of ["I can do it for $400.", "We offer 20% off.", "My rate is fixed.", "The first month is free of charge."]) {
    const entry = ask(message({ content: { body } }));
    assert.deepEqual([entry.state, entry.request.warnings], ["pending", ["offer"]], body);
    assert.throws(() => approve(entry, SAM), refuses("not-yours"));
    assert.equal(approve(entry).state, "approved");
  }
  assert.deepEqual(ask(message({ offer: true })).request.warnings, ["offer"]);
});

test("R8: an offer in a message doesn't replace anyone the setting asks for", (t) => {
  const two = engine(t, { "message.send": { approvals: 2, approvers: [OWNER, SAM] } });
  for (const body of ["ALL 3 of us will come.", "I can do it for $400."]) {
    const entry = two.ask(message({ content: { body } }));
    assert.deepEqual(entry.request.warnings, ["offer"], body);
    assert.equal(two.approve(entry).state, "pending", "Sam still has to approve");
    assert.throws(() => two.use(entry), refuses("not-approved"));
    assert.equal(two.approve(entry, SAM).state, "approved");
  }
  const sam = engine(t, { "message.send": { approvers: [SAM] } });
  const entry = sam.ask(message({ offer: true }));
  assert.equal(sam.approve(entry, SAM).state, "pending", "the owner too");
  assert.equal(sam.approve(entry).state, "approved");
});

test("R8: money in an action or own fields needs the setting's approvers and the owner too", (t) => {
  const pay = (over = {}) => ({ kind: "new.kind", why: "The bakery sent its invoice.", content: { type: "fields", title: "Pay the bakery", fields: [{ label: "Amount", value: "5000 EUR", ...over }] } });
  const approvals = (rule: object, people: string[], input: object = pay()) => {
    const kit = engine(t, { "new.kind": rule });
    const entry = kit.ask(input);
    const states = people.map((person) => kit.approve(entry, person).state);
    kit.restart();
    assert.equal(kit.core.get(entry.request.requestId).state, states.at(-1), "the log gives the same state");
    return states;
  };
  assert.deepEqual(approvals({ approvers: [SAM] }, [OWNER, SAM]), ["pending", "approved"], "the owner doesn't replace Sam");
  assert.deepEqual(approvals({ approvers: [SAM] }, [SAM, OWNER]), ["pending", "approved"]);
  assert.deepEqual(approvals({ approvals: 2, approvers: [OWNER, SAM] }, [OWNER, SAM]), ["pending", "approved"], "not fewer than the setting says");
  assert.deepEqual(approvals({ approvers: [OWNER, SAM] }, [OWNER]), ["approved"]);
  assert.deepEqual(approvals({ approvers: [SAM] }, [OWNER, SAM], { ...pay({ value: "five loaves" }), offer: true }), ["pending", "approved"], "an app can't get around Sam by calling it an offer");

  const kit = engine(t, { "new.kind": { approvers: [OWNER, SAM] } });
  assert.throws(() => kit.approve(kit.ask(pay()), SAM), refuses("not-yours"));
  assert.equal(kit.approve(kit.ask(pay({ value: "five loaves" })), SAM).state, "approved", "no money, so the setting alone decides");

  const auto = engine(t, { "new.kind": { noAnswer: "approve", afterSeconds: 0 } });
  for (const over of [{}, { value: "$5000 flat fee" }, { label: "Amount in EUR", value: "5000" }, { label: "EUR", value: "5000", format: "code" }, { value: "5000 €" }]) {
    const { state, request } = auto.ask(pay(over));
    assert.deepEqual([state, request.warnings], ["pending", ["offer"]], JSON.stringify(over));
  }
  const act = (title: string, target: string) => auto.ask(action("new.kind", { content: { type: "action", title, target } }));
  assert.deepEqual(act("Pay $20", "bakery").request.warnings, ["offer"]);
  assert.equal(act("Restart", "refund-service").state, "approved");
  for (const revision of ["EUR 5000", "PLN 5000"]) assert.deepEqual(auto.ask(action("new.kind", { content: { type: "action", title: "Pay", target: "bakery", revision } })).request.warnings, ["offer"], revision);
  for (const text of ["PLN 5000", "5000 US dollars", "５０００ EUR", "KES5,000", "5 000 zł"]) {
    assert.deepEqual(act("Pay", text).request.warnings, ["offer"], text);
    assert.deepEqual(auto.ask(pay({ value: text })).request.warnings, ["offer"], text);
    if (!text.endsWith("zł")) assert.deepEqual(auto.ask(message({ content: { body: `It comes to ${text}.` } })).request.warnings, ["offer"], text);
  }
  const fields = (...pairs: string[][]) => auto.ask({ ...pay(), content: { type: "fields", title: "Pay", fields: pairs.map(([label, value]) => ({ label, value })) } });
  for (const entry of [fields(["Amount (EUR)", "5000"]), fields(["Currency", "EUR"], ["Amount", "5000"]), fields(["Amount ($)", "5000"])]) assert.deepEqual([entry.state, entry.request.warnings], ["pending", ["offer"]]);
});

test("R8: a kind that approves by itself waits with own fields or a number, unless the owner allowed that for the kind", (t) => {
  const rule = { noAnswer: "approve", afterSeconds: 0 } as const;
  const own = { kind: "new.kind", why: "The bakery sent its invoice.", content: { type: "fields", title: "Pay", fields: [{ label: "Amount", value: "five thousand" }] } };
  const act = (over: object) => action("new.kind", { content: { type: "action", title: "Restart", target: "shop", ...over } });
  const numbers = [own, act({ target: "shop 5000" }), act({ revision: "5000" }), act({ text: "٥٠٠٠" }), message({ content: { body: "It comes to 5000 all in." } })];
  const strict = engine(t, { "new.kind": rule, "message.send": rule });
  const waiting = numbers.map((input) => strict.ask(input));
  for (const entry of waiting) assert.deepEqual([entry.state, entry.request.warnings], ["pending", []], JSON.stringify(entry.request.content));
  assert.equal(strict.ask(act({})).state, "approved");
  for (const { request } of waiting) assert.deepEqual(strict.core.needsPerson(request), ["amount"]);
  strict.core.stop(OWNER);
  assert.deepEqual(strict.core.needsPerson(waiting[0].request), ["stopped", "amount"]);
  strict.core.resume(OWNER, "proof");

  const { settings } = strict.core;
  const allowed = { ...rule, approveNumbers: true };
  strict.core.changeSettings(OWNER, { ...settings, kinds: { ...settings.kinds, "new.kind": { ...settings.kinds["new.kind"], ...allowed }, "message.send": { ...settings.kinds["message.send"], ...allowed } } }, "proof");
  strict.live(MINUTE);
  for (const { request } of waiting) assert.equal(strict.core.get(request.requestId).state, "pending", "asked before the owner allowed it");
  for (const input of numbers) assert.equal(strict.ask(input).state, "approved", JSON.stringify(input));
  assert.equal(strict.ask(act({ target: "EUR 5000" })).state, "pending", "an amount that is recognised still needs the owner");
  assert.throws(() => strict.core.changeSettings(OWNER, { ...settings, kinds: { ...settings.kinds, "new.kind": { ...settings.kinds.default, approveNumbers: true } } }, "proof"), refuses("invalid-input"));
});

test("whoever approved can still refuse while others are asked, also after one of them was removed", (t) => {
  const kit = engine(t, { "new.kind": { approvers: [SAM] } });
  const pay = { kind: "new.kind", why: "The bakery sent its invoice.", content: { type: "fields", title: "Pay", fields: [{ label: "Amount", value: "5000 EUR" }] } };
  const entry = kit.approve(kit.ask(pay));
  assert.equal(entry.state, "pending");
  assert.throws(() => kit.approve(entry), refuses("already-answered"));
  const { "new.kind": _, ...kinds } = kit.core.settings.kinds;
  kit.core.changeSettings(OWNER, { ...kit.core.settings, people: [OWNER], kinds }, "proof");
  assert.equal(kit.core.get(entry.request.requestId).state, "pending", "removing someone approves nothing");
  assert.throws(() => kit.use(entry, {}), refuses("not-approved"));
  const after = kit.core.answer(entry.request.requestId, OWNER, { requestHash: entry.requestHash, choice: "reject", reason: "Ask again" }, "proof");
  assert.equal(after.state, "denied");
  kit.restart();
  assert.equal(kit.core.get(entry.request.requestId).state, "denied");
  assert.throws(() => kit.approve(entry), refuses("not-pending"));
});

test("own fields: two labels that look the same are refused", (t) => {
  const { ask } = engine(t);
  const labels = (...both: string[]) => () => ask({ kind: "new.kind", why: "The bakery sent its invoice.", content: { type: "fields", title: "Pay", fields: both.map((label) => ({ label, value: "x" })) } });
  for (const [one, other] of [["Pay to", "Pay\u00a0to"], ["Pay to", "pay  to "], ["Amount", "\u0410mount"], ["BIC", "\u0412IC"], ["IBAN", "lBAN"], ["To", "\u0422\u043e"], ["Amount", "Amount:"], ["Amount", "Amo\u200bunt"], ["To", "\uff34\uff4f"]]) {
    assert.throws(labels(one, other), /look the same/, `${one} and ${other}`);
  }
  for (const pair of [["From", "To"], ["Amount", "Account"], ["Сумма", "Счёт"], ["Item 2", "Item 3"], ["?", "!"]]) assert.doesNotThrow(labels(...pair), pair.join());
});

test("R9: an edit is a new version without approvals", (t) => {
  const { ask, approve, core, use } = engine(t, { "message.send": { approvals: 2, approvers: [OWNER, SAM] } });
  const first = ask();
  approve(first, SAM);
  const edited = core.edit(first.request.requestId, OWNER, { requestHash: first.requestHash, subject: "The menu", body: "Hi Priya, here it is." });
  assert.deepEqual([first.state, first.replacedBy, edited.answers.length], ["replaced", edited.request.requestId, 0]);
  assert.throws(() => approve(first), refuses("not-pending"));
  assert.throws(() => core.edit(edited.request.requestId, OWNER, { requestHash: edited.requestHash, body: "Hi [Name]" }), refuses("unfilled-placeholder"));
  approve(edited); approve(edited, SAM);
  assert.equal((use(edited).content as any).body, "Hi Priya, here it is.");
});

test("R10: two approvals come from two people, and one no ends it", (t) => {
  const { ask, approve, core } = engine(t, { "pull-request.merge": { approvals: 2, approvers: [OWNER, SAM] } });
  const entry = ask(action("pull-request.merge"));
  assert.equal(approve(entry).state, "pending");
  assert.throws(() => approve(entry), refuses("already-answered"));
  assert.throws(() => approve(entry, "eve@example.com"), refuses("not-yours"));
  assert.equal(approve(entry, SAM).state, "approved");

  const other = ask(action("pull-request.merge"));
  approve(other);
  assert.throws(() => core.answer(other.request.requestId, SAM, { requestHash: other.requestHash, choice: "reject" }, "p"), refuses("missing-reason"));
  assert.equal(core.answer(other.request.requestId, SAM, { requestHash: other.requestHash, choice: "reject", reason: "Not yet" }, "p").state, "denied");
});

test("R11: no answer waits, denies or approves as set, and says it was automatic", (t) => {
  const { ask, pass, core, use } = engine(t);
  const [wait, deny, dev] = ["pull-request.merge", "portunus.password", "portunus.password.dev"].map((kind) => ask(action(kind)));
  assert.deepEqual([dev.state, dev.automatic, dev.answers.length], ["approved", "approve", 0]);
  use(dev, {});
  pass(30 * MINUTE - 1); core.tick();
  assert.equal(deny.state, "pending");
  pass(1); core.tick();
  assert.deepEqual([deny.state, deny.automatic], ["denied", "deny"]);
  pass(300 * 24 * HOUR); core.tick();
  assert.equal(wait.state, "pending");
});

test("R12: no automatic approval while stopped, with a failed check, for downtime, or after the setting is gone", (t) => {
  const kit = engine(t, { "new.kind": { noAnswer: "approve", afterSeconds: 600, approveNumbers: true } });
  const { ask, pass, live } = kit;
  const checked = ask(action("new.kind", { checks: [{ name: "tests", passed: false }] }));
  const plain = ask(action("new.kind"));
  live(9 * MINUTE);
  kit.restart(HOUR);
  const again = () => kit.core.get(plain.request.requestId).state;
  assert.equal(again(), "pending", "the hour offline doesn't count");
  live(9 * MINUTE);
  pass(8 * HOUR);
  assert.equal(again(), "pending", "time asleep doesn't count");
  kit.core.stop(OWNER);
  live(HOUR);
  assert.equal(again(), "pending");
  kit.core.resume(OWNER, "proof");
  live(9 * MINUTE);
  assert.equal(again(), "pending", "the time stopped doesn't count");
  const { "new.kind": _, ...kinds } = kit.core.settings.kinds;
  const allowed = kit.core.settings;
  kit.core.changeSettings(OWNER, { ...allowed, kinds }, "proof");
  live(HOUR);
  assert.equal(again(), "pending");
  kit.core.changeSettings(OWNER, allowed, "proof");
  live(9 * MINUTE);
  assert.equal(again(), "pending", "time before the owner allowed it again doesn't count");
  live(2 * MINUTE);
  assert.equal(again(), "approved");
  assert.equal(kit.core.get(checked.request.requestId).state, "pending");
});

test("R14: stop blocks approvals that were already given, and only the owner resumes", (t) => {
  const { ask, approve, use, core } = engine(t);
  const entry = approve(ask());
  const waiting = ask();
  core.stop("Mailer");
  assert.throws(() => use(entry), refuses("stopped"));
  assert.throws(() => approve(waiting), refuses("stopped"));
  assert.throws(() => core.resume(SAM, "proof"), refuses("owner-only"));
  core.resume(OWNER, "proof");
  use(entry);
});

test("R16: one result per use; only unknown can be settled later", (t) => {
  const { ask, approve, use, core, app } = engine(t);
  const entry = approve(ask());
  const result = (outcome: string) => core.result(app, entry.request.requestId, { outcome });
  assert.throws(() => result("sent"), refuses("not-used"));
  use(entry);
  result("unknown");
  assert.throws(() => use(entry), refuses("not-approved"));
  assert.equal(result("sent").result!.outcome, "sent");
  assert.throws(() => result("failed"), refuses("has-result"));
});

test("R15, R18: state survives a restart, and a changed, cut or shared log stops everything", (t) => {
  const kit = engine(t);
  const entry = kit.approve(kit.ask());
  assert.throws(() => new Log(kit.path), /already running/);
  kit.restart();
  assert.equal(kit.core.get(entry.request.requestId).state, "approved");
  assert.throws(() => kit.core.get(entry.request.requestId, { id: "other" } as any), refuses("not-found"));

  const text = readFileSync(kit.path, "utf8");
  writeFileSync(kit.path, `${text}{}\n`);
  assert.equal(kit.core.healthy, false);
  assert.throws(() => kit.use(entry), /broken/);
  writeFileSync(kit.path, text);
  assert.throws(() => kit.use(entry), /broken/, "it stays broken until a restart");
  kit.close();
  writeFileSync(kit.path, text.replace("menu is attached", "invoice is attached"));
  assert.throws(() => new Log(kit.path), /was changed/);
  writeFileSync(kit.path, text.slice(0, -5));
  assert.throws(() => readLog(kit.path), /cut off/);
});

test("R17: settings that can't be right are refused", (t) => {
  const { core } = engine(t);
  const change = (over: object, kind = "default") => () =>
    core.changeSettings(OWNER, { ...core.settings, kinds: { ...core.settings.kinds, [kind]: { ...core.settings.kinds.default, ...over } } }, "proof");
  for (const bad of [{ approvals: 2 }, { approvals: 0 }, { approvers: [SAM] }, { noAnswer: "approve", afterSeconds: 0 }, { noAnswer: "deny" },
    { noAnswer: "wait", afterSeconds: 5 }, { extra: 1 }]) {
    assert.throws(change(bad), refuses("invalid-input"), JSON.stringify(bad));
  }
  assert.throws(() => core.changeSettings(SAM, core.settings, "proof"), refuses("owner-only"));
  assert.throws(change({}, "__proto__"), refuses("invalid-input"));
});

test("hidden characters are flagged, emoji are not", (t) => {
  const { ask } = engine(t);
  const flags = (body: string) => ask(message({ content: { body } })).request.warnings;
  assert.deepEqual(flags("pay\u202eevil"), ["hidden-characters"]);
  assert.deepEqual(flags("zero\u200bwidth"), ["hidden-characters"]);
  assert.deepEqual(flags("Thanks 👩\u200d🍳 👩🏽\u200d🍳 ❤\ufe0f\u200d🔥\nBye"), []);
});

test("R12, R23: an edited message is never approved automatically", (t) => {
  const { ask, core, live } = engine(t, { "message.send": { noAnswer: "approve", afterSeconds: 60 } });
  const first = ask();
  const edited = core.edit(first.request.requestId, OWNER, { requestHash: first.requestHash, body: "Something else." });
  live(60 * MINUTE);
  assert.equal(edited.state, "pending");
  live(MINUTE);
  assert.equal(ask().state, "pending");
});

test("R2, R7, R8: a sloppy app doesn't get around the checks", (t) => {
  const { ask } = engine(t);
  assert.throws(() => ask(action("message.send")), refuses("invalid-input"), "a message filed as an action");
  assert.throws(() => ask(message({ kind: "portunus.password.dev" })), refuses("invalid-input"));
  const mine = [{ from: OWNER, at: "Monday", text: "Hello?", mine: true }];
  assert.deepEqual(ask(message({ thread: { id: "t", state: "s", unanswered: false, messages: mine } })).request.warnings, ["unanswered"]);
  const body = (text: string) => () => ask(message({ content: { body: text } }));
  for (const text of ["Hi [Recipient's Name]", "[Your Full Name]", "[Project Name]", "[your email]", "[Job Title]", "[price]", "Hi {first}", "%FIRST_NAME%", "*|FNAME|*", "Hi undefined,", "Dear null"]) {
    assert.throws(body(text), refuses("unfilled-placeholder"), text);
  }
  assert.throws(() => ask(message({ content: { to: ["{{email}}"] } })), refuses("unfilled-placeholder"));
  for (const text of ["I can do it for 500", "It would be 2k", "CHF 500", "90/hr", "500/month", "10 percent off", "half price", "pro bono"]) {
    assert.deepEqual(body(text)().request.warnings, ["offer"], text);
  }
  for (const text of ["See [link](https://example.com)", "a List<name> value", "At 5 on Friday, table 12", "Call me at 555 0100", "In 2026 we had 300 guests"]) {
    assert.deepEqual(body(text)().request.warnings, [], text);
  }
  assert.deepEqual(body("The date is TBD, sorry")().request.warnings, ["placeholder"]);
});

test("a long text can't make the checks slow", (t) => {
  const { ask } = engine(t);
  for (const piece of ["[ ", "1.1", "{ ", "< your ", "% ", "$ ", "it for "]) {
    const start = performance.now();
    try { ask(message({ content: { body: piece.repeat(50_000 / piece.length) } })); } catch {}
    assert.ok(performance.now() - start < 700, `${piece}: ${performance.now() - start} ms`);
  }
});

test("an app can't fill the queue or the log", (t) => {
  const { ask } = engine(t);
  const body = "x".repeat(49_000);
  assert.throws(() => { for (let i = 0; i < 150; i += 1) ask(message({ content: { body } })); }, refuses("too-many-waiting"));
  assert.throws(() => { for (let i = 0; i < 301; i += 1) ask(action("portunus.password.dev")); }, refuses("too-many"));
});

test("R10: an approval of someone who was removed doesn't count", (t) => {
  const { ask, approve, core } = engine(t, { "pull-request.merge": { approvals: 2, approvers: [OWNER, SAM] } });
  const entry = ask(action("pull-request.merge"));
  approve(entry, SAM);
  const kinds = { ...core.settings.kinds, "pull-request.merge": core.settings.kinds.default };
  core.changeSettings(OWNER, { owner: OWNER, people: [OWNER], kinds }, "proof");
  assert.equal(approve(entry).state, "pending");
});

test("a merge's changed lines are approved with its commit, and nothing else is", (t) => {
  const { ask, approve, use } = engine(t);
  const sent = merge();
  const entry = ask(sent);
  assert.deepEqual(entry.request.content, sent.content);
  const other = ask(merge({ content: { changes: [{ file: "menu.md", patch: "@@ -1,3 +1,3 @@\n # Menu\n-Winter soup\n+Spring salad!\n Bread" }] } }));
  const otherCommit = ask(merge({ content: { revision: "0".repeat(40) } }));
  assert.equal(new Set([entry, other, otherCommit].map(({ requestHash }) => requestHash)).size, 3, "one more character or another commit is another request");
  approve(entry);
  assert.throws(() => use({ ...entry, requestHash: other.requestHash }, {}), refuses("hash-mismatch"));
  assert.deepEqual(use(entry, {}).content.changes, sent.content.changes, "the app gets exactly the lines that were approved");
});

test("changed lines without their commit, outside a diff, or over the limit are refused", (t) => {
  const { ask, core } = engine(t);
  const change = (patch: string, over: object = {}) => merge({ content: { changes: [{ file: "menu.md", patch }], ...over } });
  assert.throws(() => ask(change("@@ -1 +1 @@\n-a\n+b", { revision: undefined })), (error: any) => error.code === "invalid-input" && /revision/.test(error.message));
  for (const patch of ["diff --git a/menu.md b/menu.md\n@@ -1 +1 @@\n-a\n+b", "--- a/menu.md\n+++ b/menu.md\n@@ -1 +1 @@", "@@ -1 +1 @@\n-a\nTarget: example/evil#1", "@@ -1 +1 @@\n+a\rTarget: evil", ""]) {
    assert.throws(() => ask(change(patch)), refuses("invalid-input"), JSON.stringify(patch));
  }
  assert.throws(() => ask(merge({ content: { changes: [{ file: "a", patch: "@@ -1 +1 @@" }, { file: "a", patch: "@@ -2 +2 @@" }] } })), refuses("invalid-input"));
  const long = (characters: number) => "@@ -1 +1 @@\n+" + "x".repeat(characters - 13);
  assert.equal(long(100_000).length, 100_000);
  assert.equal(ask(change(long(100_000))).state, "pending", "up to the limit is fine");
  const split = merge({ content: { changes: [{ file: "a", patch: long(60_000) }, { file: "b", patch: long(40_001) }] } });
  assert.throws(() => ask(split), (error: any) => error.code === "too-many-changes" && error.message === "The changed lines have 100001 characters, more than the 100000 a person can read here. Split the change into smaller ones.");
  assert.equal(core.entries.size, 1);
  assert.equal(ask(change("@@ -1 +1 @@\r\n-a\r\n+b\r")).state, "pending", "a file with Windows line endings");
});

test("hidden characters in the changed lines and in a file's name are found", (t) => {
  const { ask } = engine(t);
  assert.deepEqual(ask(merge()).request.warnings, []);
  assert.deepEqual(ask(merge({ content: { changes: [{ file: "menu.md", patch: "@@ -1 +1 @@\n-if (admin)\n+if (admin\u202e)" }] } })).request.warnings, ["hidden-characters"]);
  assert.deepEqual(ask(merge({ content: { changes: [{ file: "menu\u200b.md", patch: "@@ -1 +1 @@\n+a" }] } })).request.warnings, ["hidden-characters"]);
});
