import assert from "node:assert/strict";
import { test } from "node:test";
import { HumanReview } from "../src/client.ts";
import { reachOf } from "../src/reach.ts";
import { engine, message } from "./helpers.ts";
import { service } from "./service.ts";

const names = (map: Record<string, string[]>) => ({ lookup: async (host: string) => { if (!map[host]) throw new Error("ENOTFOUND"); return map[host]; } });

test("who can open the page, by the address", async () => {
  const funnel = (on: Record<string, boolean>) => async (hostPort: string) => on[hostPort] ?? false;
  const lookup = names({
    "box.tail1.ts.net": ["100.101.102.103", "fd7a:115c:a1e0::1"], "review.office.lan": ["192.168.1.20"], "review.example.com": ["93.184.216.34"],
    "funnel.tail1.ts.net": ["209.177.145.120"], "back.home": ["127.0.0.1"],
  });
  assert.equal((await reachOf("http://localhost:7806")).who, "this-computer");
  assert.equal((await reachOf("https://back.home", lookup)).who, "this-computer");
  assert.equal((await reachOf("https://box.tail1.ts.net", { ...lookup, funnel: funnel({}) })).who, "tailnet");
  assert.equal((await reachOf("https://review.office.lan", lookup)).who, "network");
  assert.equal((await reachOf("https://10.0.0.5")).who, "network", "a bare address isn't looked up");
  const open = await reachOf("https://review.example.com", lookup);
  assert.equal(open.who, "public");
  assert.match(open.problem!, /93\.184\.216\.34/);
  // Funnel's relays have public addresses, so only Tailscale itself can say whether it shares the page.
  const funnelled = await reachOf("https://funnel.tail1.ts.net", { ...lookup, funnel: funnel({ "funnel.tail1.ts.net:443": true }) });
  assert.deepEqual([funnelled.who, /Funnel is on/.test(funnelled.problem!)], ["public", true]);
  assert.equal((await reachOf("https://funnel.tail1.ts.net:8443", { ...lookup, funnel: funnel({ "funnel.tail1.ts.net:443": true }) })).who, "tailnet", "Funnel on another port");
  const silent = await reachOf("https://box.tail1.ts.net", { ...lookup, funnel: async () => undefined });
  assert.deepEqual([silent.who, /didn't say/.test(silent.problem!)], ["tailnet", true]);
  assert.equal((await reachOf("https://nowhere.invalid", lookup)).who, "unknown");
});

test("a linked computer asks, its requests say which computer, and once removed its token is refused", async (t) => {
  const { origin, call, signIn } = await service(t);
  const olive = await signIn();
  const app = { name: "Build server", computer: "Build server", kinds: ["message.send"] };
  const { nonce, proof } = await olive.proofFor("/api/apps/challenge", { app });
  const added = await olive.call("POST", "/api/apps", { app, nonce, proof });
  assert.match(added.body.token, /^hr_/);
  assert.equal((await olive.call("POST", "/api/apps/challenge", { app: { ...app, name: "Other" } })).status, 409, "two computers can't share a name");

  const before = await olive.call("GET", "/api/devices");
  assert.deepEqual([before.body.origin, before.body.reach.who, before.body.computers.length, before.body.computers[0].lastSeenAt], [origin, "this-computer", 1, undefined]);
  assert.deepEqual((await olive.call("GET", "/api/settings")).body.apps.map((one: any) => one.name), ["Mailer"], "Apps lists apps, not computers");

  const client = new HumanReview({ url: origin, token: added.body.token });
  assert.deepEqual(await client.me(), { name: "Build server", computer: "Build server", kinds: ["message.send"] });
  const asked = await client.ask(message());
  const seen = (await olive.call("GET", "/api/devices")).body.computers[0];
  assert.ok(seen.lastSeenAt > 0, "the call counts as seen");
  const shown = await olive.call("GET", `/api/requests/${asked.requestId}`);
  assert.deepEqual([shown.body.app, shown.body.request.computer], ["Build server", "Build server"]);
  assert.equal((await call("POST", "/api/stop", {}, { Authorization: `Bearer ${added.body.token}`, Origin: origin })).status, 401, "it can't use the page's calls");

  const removal = await olive.proofFor(`/api/apps/${added.body.id}/remove/challenge`, {});
  assert.equal((await olive.call("POST", `/api/apps/${added.body.id}/remove`, { proof: removal.proof })).status, 200);
  await assert.rejects(client.ask(message({ key: "later" })), /token/i);
  await assert.rejects(client.me(), /token/i);
  const after = await olive.call("GET", `/api/requests/${asked.requestId}`);
  assert.deepEqual([after.body.app, after.body.request.computer], ["removed app", "Build server"], "the request still says where it came from");
  const { events } = (await olive.call("GET", "/api/history")).body;
  assert.deepEqual(events.filter((event: any) => event.type.startsWith("computer-")).map((event: any) => [event.type, event.app]),
    [["computer-removed", "Build server"], ["computer-added", "Build server"]]);
});

test("a new address is written into the log once, and the log stays", (t) => {
  const kit = engine(t);
  const asked = kit.ask();
  kit.core.noteAddress("http://localhost:7806");
  kit.restart();
  kit.core.noteAddress("http://localhost:7806");
  kit.core.noteAddress("https://box.tail1.ts.net");
  kit.restart();
  const moves = kit.core.history.filter((event: any) => event.type === "address");
  assert.deepEqual(moves.map((event: any) => [event.before, event.origin]), [[undefined, "http://localhost:7806"], ["http://localhost:7806", "https://box.tail1.ts.net"]]);
  assert.equal(kit.core.address, "https://box.tail1.ts.net");
  assert.ok(kit.core.get(asked.request.requestId), "requests from before the move are still there");
  assert.equal(kit.core.checkLog().broken, undefined);
  kit.close();
});
