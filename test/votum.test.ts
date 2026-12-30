import assert from "node:assert/strict";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { HIDDEN, warningsFor } from "../src/content.ts";
import { hashOf } from "../src/canonical.ts";
import { Votum } from "../src/votum.ts";
import { fakeVotum, votumComment, votumMessage, votumRequest } from "./fake-votum.ts";
import { OWNER, SAM, message } from "./helpers.ts";
import { service } from "./service.ts";

test("Votum: every optional field may be missing, and null stands only where Votum's own types have it", async (t) => {
  const fake = await fakeVotum(t);
  const { rules } = votumRequest();
  for (const make of [votumRequest, votumMessage]) for (const deadlineAt of [null, undefined, "2026-02-01T00:00:00.000Z"]) {
    fake.add(make({ rules: { ...rules, ...(deadlineAt !== undefined && { deadlineAt }) }, askedBy: undefined, links: undefined, why: undefined, what: undefined }));
  }
  assert.deepEqual((await fake.votum.list()).map(({ problem }) => problem), Array(6).fill(undefined));
  fake.items.length = 0;
  fake.add(votumRequest({ rules: { ...rules, round: null } }));
  assert.match((await fake.votum.list())[0].problem!, /round/);
});

const code = ({ status, body }: any) => [status, body.error?.code];

test("Votum: a warning must be accepted, and the accepted ones are signed and passed on", async (t) => {
  const fake = await fakeVotum(t);
  const { signIn, verifier } = await service(t, { votum: fake.votum });
  const { requestHash } = fake.add(votumMessage({ warnings: ["offer", "placeholder", "unanswered", "hidden-characters"] }));
  const olive = await signIn();
  assert.deepEqual((await olive.call("GET", "/api/queue")).body.votum.requests[0].mustAccept, ["placeholder", "unanswered"]);
  const path = `/api/votum/${requestHash}`;
  for (const acknowledged of [undefined, ["placeholder"], ["placeholder", "offer"]]) {
    assert.deepEqual(code(await olive.call("POST", `${path}/challenge`, { choice: "approve", acknowledged })), [422, "warning-not-accepted"]);
  }
  const body = { choice: "approve", acknowledged: ["unanswered", "placeholder"] };
  const { proof } = await olive.proofFor(`${path}/challenge`, body);
  assert.equal((verifier as any).seen.at(-1), hashOf({ requestHash, choice: "approve", person: OWNER, acknowledged: ["placeholder", "unanswered"] }));
  assert.equal((await olive.call("POST", `${path}/answer`, { ...body, proof })).body.recorded, true);
  const sent = fake.calls.find(({ path }) => path === "POST /v1/human-decisions")!.body;
  assert.deepEqual([sent.format, sent.choice, sent.acknowledged], ["votum.human-decision/1", "approve", ["placeholder", "unanswered"]]);
  const plain = fake.add(votumRequest());
  await olive.proofFor(`/api/votum/${plain.requestHash}/challenge`, { choice: "approve" });
  assert.equal((verifier as any).seen.at(-1), hashOf({ requestHash: plain.requestHash, choice: "approve", person: OWNER }), "the first format is signed as before");
});

test("Votum: a check that failed since stops an approval with a clear message, but not a refusal", async (t) => {
  const fake = await fakeVotum(t);
  const { signIn } = await service(t, { votum: fake.votum });
  const path = `/api/votum/${fake.add(votumMessage()).requestHash}`;
  const olive = await signIn();
  fake.checkFailed = true;
  const answer = async (body: object) => olive.call("POST", `${path}/answer`, { ...body, proof: (await olive.proofFor(`${path}/challenge`, body)).proof });
  const refused = await answer({ choice: "approve" });
  assert.deepEqual(code(refused), [409, "check-failed"]);
  assert.match(refused.body.error.message, /A check failed since you were asked.*new request/);
  assert.equal((await answer({ choice: "reject", reason: "The check failed" })).body.recorded, true);
});

test("Votum: what can't be shown in full is listed, but can't be answered", async (t) => {
  const fake = await fakeVotum(t);
  const { signIn } = await service(t, { votum: fake.votum });
  const good = fake.add(votumRequest({ findings: [{ seat: "owner", voter: "a", title: "Odd", score: 10, detail: "Two\nlines", location: "a.ts:1" }], seat: null, asks: "overrule" }));
  const bad = [
    votumRequest({ format: "votum.human-request/9" }), votumMessage({ note: "nobody would see this" }), votumMessage({ message: { bcc: ["sam@example.com"] } }),
    ...[votumMessage, votumRequest].flatMap((make) => [
      make({ extra: 1 }), make({ askedBy: { name: "menu-agent", verified: false, note: "x" } }), make({ links: [{ label: "Mail", url: "https://mail.example.com", note: "x" }] }),
      make({ findings: [{ seat: "owner", voter: "a", title: "Odd", score: 10, note: "x" }] }), make({ subject: { action: "a", id: "b", revision: "1", note: "x" } }),
      make({ rules: { policy: { id: "p", version: 1, hash: "a".repeat(64), note: "x" }, mode: "live", round: 1 } }), make({ rules: { policy: { id: "p", version: 1, hash: "a".repeat(64) }, mode: "live", round: 1, note: "x" } }),
    ]),
    votumMessage({ thread: undefined }), votumMessage({ message: { to: [] } }), votumMessage({ warnings: undefined }),
  ].map((request) => fake.add(request));
  bad.push(fake.add(votumMessage(), { requestHash: "b".repeat(64) }));
  const olive = await signIn();
  const { requests } = (await olive.call("GET", "/api/queue")).body.votum;
  assert.deepEqual(requests.map(({ requestHash, problem }: any) => [requestHash, !!problem]), [[good.requestHash, false], ...bad.map(({ requestHash }) => [requestHash, true])]);
  assert.match(requests[1].problem, /format that this version doesn't know \(votum\.human-request\/9\)/);
  for (const { requestHash } of bad) {
    for (const choice of ["approve", "reject"]) assert.deepEqual(code(await olive.call("POST", `/api/votum/${requestHash}/challenge`, { choice, reason: "x" })), [409, "unknown-format"]);
  }
});

test("Votum: a public comment that breaks a rule, or comes in another format, can't be answered", async (t) => {
  const fake = await fakeVotum(t);
  const { signIn } = await service(t, { votum: fake.votum });
  const comment = (over: object) => votumComment({ comment: over });
  const post = (over: object) => votumComment({ comment: { post: over } });
  const good = [
    comment({ channel: "c".repeat(60), account: "a".repeat(200), body: "b".repeat(20_000) }),
    post({ url: `http://example.com/${"p".repeat(1981)}`, author: "s".repeat(320), text: "t".repeat(40_000), state: "s".repeat(200) }),
    // Hidden characters in what the person reads only give a warning.
    comment({ body: "Happy to help\u200b." }), post({ author: "Sam\u202eLee", text: "We are hiring\u2060." }),
    votumComment({ warnings: ["offer", "placeholder", "hidden-characters", "failed-check"] }), votumComment({ asks: "overrule", seat: null }),
  ].map((request) => fake.add(request));
  const withoutPost = votumComment();
  delete withoutPost.comment.post;
  const withoutComment = votumComment();
  delete withoutComment.comment;
  const bad = [
    comment({ channel: "c".repeat(61) }), comment({ channel: "linked\nin" }), comment({ channel: "linked\u200bin" }), comment({ channel: "" }),
    comment({ account: "a".repeat(201) }), comment({ account: "olive\u2028" }), comment({ account: "ol\u00adive" }),
    comment({ body: "" }), comment({ body: "   " }), comment({ body: "b".repeat(20_001) }),
    post({ url: "ftp://example.com/posts/1" }), post({ url: "javascript:alert(1)" }), post({ url: "www.example.com/posts/1" }), post({ url: `https://example.com/${"p".repeat(1981)}` }),
    post({ url: "https://example.com/\nposts" }), post({ url: "https://exa\u200bmple.com/posts" }), post({ url: "HTTPS://example.com/posts" }),
    post({ author: "s".repeat(321) }), post({ author: "Sam\nLee" }), post({ author: "" }),
    post({ text: "" }), post({ text: "t".repeat(40_001) }),
    post({ state: "none" }), post({ state: "s".repeat(201) }), post({ state: "e4\n1c" }), post({ state: undefined }),
    withoutPost, comment({ to: ["priya@example.com"] }), comment({ subject: "Hi" }), post({ id: "9312" }),
    // A comment has none of a message's fields, and a message has no comment.
    votumComment({ message: votumMessage().message }), votumComment({ thread: votumMessage().thread }), votumComment({ newConversation: true }), votumComment({ contactType: "lead" }),
    votumMessage({ comment: votumComment().comment }),
    votumComment({ warnings: ["unanswered"] }), votumComment({ warnings: undefined }), withoutComment,
    // Only format 3 publishes a comment, and it does nothing else.
    votumComment({ format: "votum.human-request/2" }), votumComment({ format: "votum.human-request/1" }), votumComment({ format: "votum.human-request/4" }),
    votumComment({ subject: { action: "message.send", id: "x", revision: "r1", attributes: {} } }),
    votumMessage({ subject: { action: "comment.publish", id: "x", revision: "r1", attributes: {} } }),
    votumRequest({ subject: { action: "comment.publish", id: "x", revision: "r1", attributes: {} } }),
  ].map((request) => fake.add(request));
  const olive = await signIn();
  const { requests } = (await olive.call("GET", "/api/queue")).body.votum;
  assert.deepEqual(requests.map(({ requestHash }: any) => requestHash), [...good, ...bad].map(({ requestHash }) => requestHash));
  for (const [index, { problem }] of requests.slice(0, good.length).entries()) assert.equal(problem, undefined, `good ${index} is shown`);
  for (const [index, { problem }] of requests.slice(good.length).entries()) assert.ok(problem, `bad ${index} is refused`);
  assert.match(requests.find(({ problem }: any) => /human-request\/4/.test(problem)).problem, /format that this version doesn't know \(votum\.human-request\/4\)/);
  for (const { requestHash } of bad) {
    for (const choice of ["approve", "reject"]) assert.deepEqual(code(await olive.call("POST", `/api/votum/${requestHash}/challenge`, { choice, reason: "x" })), [409, "unknown-format"]);
  }
});

test("Votum: a public comment is answered as a message is, with its warnings accepted and signed", async (t) => {
  const fake = await fakeVotum(t);
  const { signIn, verifier } = await service(t, { votum: fake.votum });
  const { requestHash } = fake.add(votumComment({ warnings: ["offer", "placeholder", "hidden-characters", "failed-check"] }));
  const olive = await signIn();
  assert.deepEqual((await olive.call("GET", "/api/queue")).body.votum.requests[0].mustAccept, ["placeholder", "failed-check"]);
  const path = `/api/votum/${requestHash}`;
  for (const acknowledged of [undefined, ["placeholder"], ["failed-check", "offer", "hidden-characters"]]) {
    assert.deepEqual(code(await olive.call("POST", `${path}/challenge`, { choice: "approve", acknowledged })), [422, "warning-not-accepted"]);
  }
  const body = { choice: "approve", acknowledged: ["placeholder", "failed-check"] };
  const { proof } = await olive.proofFor(`${path}/challenge`, body);
  assert.equal((verifier as any).seen.at(-1), hashOf({ requestHash, choice: "approve", person: OWNER, acknowledged: ["failed-check", "placeholder"] }));
  assert.equal((await olive.call("POST", `${path}/answer`, { ...body, proof })).body.recorded, true);
  const sent = fake.calls.find(({ path }) => path === "POST /v1/human-decisions")!.body;
  assert.deepEqual([sent.format, sent.requestHash, sent.choice, sent.acknowledged], ["votum.human-decision/1", requestHash, "approve", ["failed-check", "placeholder"]]);
  const plain = fake.add(votumComment());
  await olive.proofFor(`/api/votum/${plain.requestHash}/challenge`, { choice: "approve" });
  assert.equal((verifier as any).seen.at(-1), hashOf({ requestHash: plain.requestHash, choice: "approve", person: OWNER }), "without warnings there is nothing to accept");
});

test("Votum: an answer that it doesn't confirm may count, and one that never reached it doesn't", async (t) => {
  const fake = await fakeVotum(t);
  const { signIn } = await service(t, { votum: fake.votum });
  const olive = await signIn();
  const answer = async (before: () => void) => {
    const path = `/api/votum/${fake.add(votumMessage()).requestHash}`;
    const { proof } = await olive.proofFor(`${path}/challenge`, { choice: "approve" });
    const decide = fake.votum.decide;
    fake.votum.decide = async (decision) => { fake.votum.decide = decide; before(); return decide.call(fake.votum, decision); };
    const { status, body } = await olive.call("POST", `${path}/answer`, { choice: "approve", proof });
    Object.assign(fake, { loses: false, down: false });
    return [status, body.error.code];
  };
  assert.deepEqual(await answer(() => { fake.loses = true; }), [502, "outcome-unknown"]);
  assert.equal(fake.items[0].state, "approved");
  assert.deepEqual(await answer(() => { fake.down = true; }), [502, "outcome-unknown"]);
  assert.deepEqual(await answer(() => { rmSync(fake.config.socket); }), [502, "votum-not-reached"]);
});

const all = async (person: any, query: Record<string, string> = {}) => {
  const rows: any[] = [];
  let before: string | null = null;
  do {
    const { body }: any = await person.call("GET", `/api/history?${new URLSearchParams({ ...query, ...(before && { before }) })}`);
    assert.ok(body.rows.length <= 50);
    rows.push(...body.rows);
    before = body.next;
  } while (before);
  return rows;
};

test("Votum: an altered request is listed with whom it asks and what was changed, and takes only a no", async (t) => {
  const fake = await fakeVotum(t);
  const { signIn } = await service(t, { votum: fake.votum });
  const kept = fake.add(votumRequest());
  const altered = fake.alter(votumRequest({ title: "Changed in the log" }), ["rules", "title"]);
  const olive = await signIn();
  const { requests } = (await olive.call("GET", "/api/queue")).body.votum;
  assert.deepEqual(requests.map(({ requestHash, altered }: any) => [requestHash, altered]), [[kept.requestHash, undefined], [altered.requestHash, ["rules", "title"]]]);
  const [, notice] = requests;
  assert.deepEqual([notice.request.person, notice.request.ballotId, notice.request.seat, notice.request.title, notice.mustAccept], [OWNER, "b1", "owner", undefined, []], "only whom it asks, never what it says");
  assert.deepEqual(requests[0].askersWords, ["why", "what", "ifRefused", "links", "askedBy"]);
  const path = `/api/votum/${altered.requestHash}`;
  for (const choice of ["approve", "abstain"]) {
    const refused = await olive.call("POST", `${path}/challenge`, { choice, reason: "x" });
    assert.deepEqual(code(refused), [409, "request-altered"]);
    assert.equal(refused.body.error.message, "This request was changed in the log. A yes to it doesn't count. Ask again, and check who can write the log.");
  }
  const body = { choice: "reject", reason: "Somebody changed it" };
  const { proof } = await olive.proofFor(`${path}/challenge`, body);
  assert.equal((await olive.call("POST", `${path}/answer`, { ...body, proof })).body.recorded, true);
  assert.equal(fake.calls.filter(({ path }) => path === "POST /v1/human-decisions").at(-1)!.body.choice, "reject");
  const page = (await olive.call("GET", path)).body;
  assert.deepEqual(page.altered, ["rules", "title"]);
});

test("Votum: an older one, without altered requests or the asker's words, works as before", async (t) => {
  const fake = await fakeVotum(t);
  fake.old = true;
  const { signIn } = await service(t, { votum: fake.votum });
  const { requestHash } = fake.add(votumRequest());
  const olive = await signIn();
  const { requests } = (await olive.call("GET", "/api/queue")).body.votum;
  assert.deepEqual(requests.map((item: any) => [item.requestHash, item.altered]), [[requestHash, undefined]]);
  assert.deepEqual(requests[0].askersWords, ["why", "what", "ifRefused", "links", "askedBy"], "what Votum always meant by them");
  fake.old = false;
  fake.askersWords = ["why"];
  assert.deepEqual((await olive.call("GET", "/api/queue")).body.votum.requests[0].askersWords, ["why"], "a newer Votum says which they are");
});

test("history: both kinds in time order, page by page, with search, state and a detail page", async (t) => {
  const fake = await fakeVotum(t);
  fake.pageSize = 7;
  const { signIn, core, app } = await service(t, { votum: fake.votum });
  const start = Date.now() - 1000 * 3600_000;
  for (let i = 0; i < 70; i += 1) {
    const { body } = await app("POST", "/v1/requests", message({ content: { subject: `Own ${i}` } }));
    core.get(body.requestId).request.createdAt = start + i * 3600_000;
    // Some at the very same moment as others.
    fake.add(votumMessage({ createdAt: new Date(start + Math.floor(i / 2) * 2 * 3600_000 + 1).toISOString(), message: { body: `Votum text ${i}` }, person: i === 5 ? SAM : OWNER }));
  }
  Object.assign(fake.items[3], { state: "used", decision: { choice: "approve", person: OWNER, at: "2026-01-06T10:00:00.000Z", reason: "Looks right" }, use: { at: "2026-01-06T10:01:00.000Z" },
    result: { outcome: "sent", reference: "mail-1", at: "2026-01-06T10:02:00.000Z" }, refusedUses: [{ code: "already-used", at: "2026-01-06T10:03:00.000Z" }] });
  const olive = await signIn();
  const rows = await all(olive);
  assert.equal(rows.length, 140);
  assert.equal(new Set(rows.map(({ href }) => href)).size, 140, "nothing twice");
  assert.deepEqual(rows.map(({ at }) => at), rows.map(({ at }) => at).sort((a, b) => b - a));
  assert.equal(rows.filter(({ votum }) => votum).length, 70);
  assert.doesNotMatch(JSON.stringify(rows), /Votum text/, "the list doesn't carry the texts");

  assert.deepEqual((await all(olive, { search: "votum TEXT 33" })).length, 1);
  assert.deepEqual((await all(olive, { search: "looks right" })).map(({ href }) => href), [`/votum/${fake.items[3].requestHash}`]);
  assert.equal((await all(olive, { state: "used" })).length, 1);
  assert.equal((await all(olive, { state: "pending" })).length, 139);
  assert.equal((await all(await signIn(SAM))).filter(({ votum }) => votum).length, 1, "others see only what they were asked");
  assert.equal((await olive.call("GET", "/api/history?before=nonsense")).status, 400);

  const path = `/api/votum/${fake.items[3].requestHash}`;
  const { body } = await olive.call("GET", path);
  assert.deepEqual([body.request.message.body, body.usedAt, body.result.reference, body.refusedUses[0].code], ["Votum text 3", Date.parse("2026-01-06T10:01:00.000Z"), "mail-1", "already-used"]);
  assert.equal((await (await signIn(SAM)).call("GET", path)).status, 404);
  assert.equal((await olive.call("GET", `/api/votum/${"c".repeat(64)}`)).status, 404);
});

test("history: a public comment is a line of its own, without its text, and its page says what became of it", async (t) => {
  const fake = await fakeVotum(t);
  const { signIn } = await service(t, { votum: fake.votum });
  const used = fake.add(votumComment());
  const changed = fake.add(votumComment({ comment: { body: "Glad to help.", post: { author: "Kim Park" } } }));
  Object.assign(fake.items[0], { state: "used", decision: { choice: "approve", person: OWNER, at: "2026-01-06T10:00:00.000Z" }, use: { at: "2026-01-06T10:01:00.000Z" },
    result: { outcome: "sent", reference: "comment-1", at: "2026-01-06T10:02:00.000Z" }, refusedUses: [{ code: "post-changed", at: "2026-01-06T10:03:00.000Z" }] });
  Object.assign(fake.items[1], { state: "cancelled", decision: { choice: "approve", person: OWNER, at: "2026-01-06T11:00:00.000Z" } });
  const olive = await signIn();
  const rows = await all(olive);
  const row = (hash: string) => rows.find(({ href }) => href === `/votum/${hash}`);
  assert.deepEqual([row(used.requestHash).kind, row(used.requestHash).content, row(used.requestHash).state], ["comment.publish", { type: "comment", channel: "linkedin", author: "Sam Lee" }, "used"]);
  assert.deepEqual([row(changed.requestHash).content.author, row(changed.requestHash).state], ["Kim Park", "cancelled"]);
  assert.doesNotMatch(JSON.stringify(rows), /happy to help|glad to help|hiring|posts\/9312/i, "the list doesn't carry the comment, nor the post");
  assert.deepEqual((await all(olive, { search: "glad to HELP" })).map(({ href }) => href), [`/votum/${changed.requestHash}`]);
  assert.deepEqual((await all(olive, { state: "cancelled" })).length, 1);
  const { body } = await olive.call("GET", `/api/votum/${used.requestHash}`);
  assert.deepEqual([body.request.comment.post.url, body.result.reference, body.refusedUses[0].code], ["https://www.example.com/posts/9312", "comment-1", "post-changed"]);
});

test("history: a request that arrives between two pages moves nothing", async (t) => {
  const fake = await fakeVotum(t);
  const { signIn } = await service(t, { votum: fake.votum });
  const add = (i: number) => fake.add(votumMessage({ createdAt: new Date(Date.now() - 1e8 + i * 1000).toISOString() }));
  const old = Array.from({ length: 60 }, (_, i) => add(i));
  const olive = await signIn();
  const first = (await olive.call("GET", "/api/history")).body;
  add(100);
  const second = (await olive.call("GET", `/api/history?before=${first.next}`)).body;
  assert.deepEqual([...first.rows, ...second.rows].map(({ href }: any) => href), old.reverse().map(({ requestHash }) => `/votum/${requestHash}`));
});

test("history: without Votum, or with an older one, the own requests stay and a notice says what is missing", async (t) => {
  const fake = await fakeVotum(t);
  const { signIn, app } = await service(t, { votum: fake.votum });
  for (let i = 0; i < 55; i += 1) await app("POST", "/v1/requests", message());
  fake.add(votumMessage());
  const olive = await signIn();
  const notices = [];
  for (const state of [{ old: true }, { old: false, down: true }]) {
    Object.assign(fake, state);
    const { body } = await olive.call("GET", "/api/history");
    assert.equal(body.rows.length, 50);
    notices.push(body.problem);
    fake.down = false;
    const second = (await olive.call("GET", `/api/history?before=${body.next}`)).body;
    assert.deepEqual([second.rows.length, second.rows.some(({ votum }: any) => votum), second.problem], [5, false, body.problem], "a Votum that is back doesn't put newer items on an older page");
  }
  assert.match(notices[0], /no history to show.*update/);
  assert.match(notices[1], /can't|broken/i);
});

test("Stop all: Votum stops too, a failure is said plainly, and it can be tried again", async (t) => {
  const fake = await fakeVotum(t);
  const { signIn, core, app, dir } = await service(t, { votum: fake.votum });
  const olive = await signIn();
  fake.down = true;
  const failed = (await olive.call("POST", "/api/stop", {})).body;
  assert.ok(core.stopped && failed.stopped, "Human Review itself is stopped");
  assert.equal(failed.votumStop.stopped, false);
  assert.match(failed.votumStop.problem, /Votum/);
  assert.equal((await olive.call("GET", "/api/me")).body.votumStop.stopped, false, "it is still said after a reload");
  fake.down = false;
  fake.old = true;
  assert.match((await app("POST", "/v1/stop", {})).body.votum.problem, /can't be stopped from here/);
  fake.old = false;
  assert.deepEqual((await olive.call("POST", "/api/stop", {})).body.votumStop, { stopped: true });
  assert.deepEqual((await app("POST", "/v1/stop", {})).body, { stopped: true, votum: { stopped: true } });
  assert.deepEqual((await olive.call("GET", "/api/stops")).body.votumStop, { stopped: true });
  fake.stopped = null;
  assert.deepEqual((await olive.call("GET", "/api/queue")).body.votumStop, { stopped: false }, "votum resume shows");
  fake.down = true;
  assert.equal((await olive.call("GET", "/api/stops")).body.votumStop.stopped, null, "nobody knows");
  fake.down = false;
  core.resume(OWNER, "test");
  assert.equal((await olive.call("GET", "/api/stops")).body.votumStop, undefined);
  const before = fake.calls.length;
  appendFileSync(`${dir}/log.jsonl`, "x");
  assert.equal((await olive.call("POST", "/api/stop", {})).status, 500);
  assert.equal(fake.calls.slice(before).filter(({ path }) => path === "POST /v1/stop").length, 1, "Votum is stopped even when the own log is broken");
});

test("one push for each request of Votum, also for one that came while Human Review was off", async (t) => {
  const fake = await fakeVotum(t);
  const pushed: string[] = [];
  const during = async (work: () => void = () => {}) => {
    const end = new Votum(fake.config).watch(fake.seen, ({ requestHash }) => pushed.push(requestHash), 0.02);
    await sleep(100);
    work();
    await sleep(150);
    end();
    await sleep(50);
  };
  const first = fake.add(votumRequest()).requestHash;
  let second = "";
  await during(() => { second = fake.add(votumMessage()).requestHash; });
  assert.deepEqual(pushed, [first, second]);
  const whileOff = fake.add(votumMessage()).requestHash;
  await during();
  await during();
  fake.down = true;
  await during(() => { fake.down = false; });
  assert.deepEqual(pushed, [first, second, whileOff]);
  assert.doesNotMatch(readFileSync(fake.seen, "utf8"), /priya|menu/i);
  const comment = fake.add(votumComment()).requestHash;
  await during();
  assert.deepEqual(pushed, [first, second, whileOff, comment]);
  assert.doesNotMatch(readFileSync(fake.seen, "utf8"), /happy|hiring|sam|example\.com/i, "a push never carries a comment");
  const altered = fake.alter(votumRequest(), ["body"]).requestHash;
  await during();
  await during();
  assert.deepEqual(pushed, [first, second, whileOff, comment, altered], "an altered request is pushed once, too");
});

test("hidden characters: the service, the page and Votum find the same ones", () => {
  const { pattern, flags, cases } = JSON.parse(readFileSync(new URL("hidden-characters.json", import.meta.url), "utf8"));
  assert.deepEqual([HIDDEN.source, HIDDEN.flags], [pattern, flags]);
  assert.ok(readFileSync(new URL("../web/app.js", import.meta.url), "utf8").includes(`const HIDDEN = /${pattern}/gu;`), "the page writes out what the service warns about");
  for (const { text, warns, what } of cases) {
    assert.equal(warningsFor(message({ content: { body: text } }) as any).includes("hidden-characters"), warns, what);
  }
});
