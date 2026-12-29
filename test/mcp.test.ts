import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { openapi } from "../src/openapi.ts";
import { OWNER, invoice, message } from "./helpers.ts";
import { misfits } from "./schema.ts";
import { service } from "./service.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

/** Starts `human-review mcp` as an agent would, and talks JSON-RPC to it over stdio. */
function agent(t: TestContext, url: string, token: string) {
  const child = spawn(process.execPath, [cli, "mcp", "--url", url], { env: { ...process.env, HUMAN_REVIEW_TOKEN: token }, stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => { child.kill(); });
  const waiting = new Map<number, (message: any) => void>();
  createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
  });
  let next = 0;
  const send = (method: string, params?: object) => {
    const id = ++next;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    return new Promise<any>((resolve) => waiting.set(id, resolve));
  };
  const tool = async (name: string, args: object) => (await send("tools/call", { name, arguments: args })).result;
  return { child, send, tool };
}

test("an agent asks over MCP, waits, uses the approval once and reports, and can do nothing else", async (t) => {
  const { origin, token, core } = await service(t, { kinds: ["new.kind"] });
  const { send, tool, child } = agent(t, origin, token);

  const hello = await send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
  assert.equal(hello.result.protocolVersion, "2025-06-18");
  assert.equal(hello.result.serverInfo.version, openapi.info.version);
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

  const { tools } = (await send("tools/list")).result;
  assert.deepEqual(tools.map((one: any) => one.name), ["ask_for_approval", "wait_for_answer", "use_approval", "report_result"]);
  assert.doesNotMatch(JSON.stringify(tools.map((one: any) => one.name)), /approve\b|answer_request|resume|setting|stop|edit/);
  for (const one of tools) assert.doesNotMatch(JSON.stringify(one.inputSchema), /\$ref/, `${one.name} stands alone`);

  const asked = await tool("ask_for_approval", invoice());
  assert.equal(asked.isError, undefined);
  assert.equal(asked.structuredContent.state, "pending");
  assert.deepEqual(misfits(tools[0].outputSchema, asked.structuredContent), []);
  const { requestId, requestHash } = asked.structuredContent;

  const nobodyYet = await tool("wait_for_answer", { requestId, timeoutSeconds: 0 });
  assert.equal(nobodyYet.structuredContent.state, "pending");

  const answer = tool("wait_for_answer", { requestId, timeoutSeconds: 20 });
  assert.deepEqual(await send("ping"), { jsonrpc: "2.0", id: 6, result: {} }, "a long wait doesn't hold up other calls");
  core.answer(requestId, OWNER, { requestHash, choice: "approve" }, "p");
  assert.equal((await answer).structuredContent.state, "approved");

  const used = await tool("use_approval", { requestId, requestHash });
  assert.deepEqual(used.structuredContent.content, invoice().content);
  const again = await tool("use_approval", { requestId, requestHash });
  assert.equal(again.isError, true);
  assert.match(again.content[0].text, /^Don't send\. not-approved/);

  const reported = await tool("report_result", { requestId, outcome: "sent", note: "Paid" });
  assert.deepEqual([reported.structuredContent.state, reported.structuredContent.result], ["used", "sent"]);
  assert.equal(core.get(requestId).result!.outcome, "sent");

  const unknown = await send("tools/call", { name: "answer_request", arguments: { requestId, choice: "approve" } });
  assert.equal(unknown.error.code, -32602);
  assert.equal((await send("settings/change", {})).error.code, -32601);
});

test("over MCP, a line that isn't a request, or is a batch, gets an error and the server goes on", async (t) => {
  const { origin, token } = await service(t);
  const { send, child } = agent(t, origin, token);
  const errors: any[] = [];
  createInterface({ input: child.stdout }).on("line", (line) => { const { id, error } = JSON.parse(line); if (id === null) errors.push(error); });
  for (const line of ["null", "7", '"ping"', "[]", '[{"jsonrpc":"2.0","id":1,"method":"ping"}]', "{"]) child.stdin.write(`${line}\n`);
  assert.deepEqual((await send("ping")).result, {});
  assert.deepEqual(errors.map(({ code }) => code), [-32600, -32600, -32600, -32600, -32600, -32700]);
  assert.match(errors[4].message, /not a batch/);
  // That version has batches, so it isn't offered.
  assert.equal((await send("initialize", { protocolVersion: "2025-03-26" })).result.protocolVersion, "2025-06-18");
});

test("over MCP, a refusal and an unreachable service both say don't send", async (t) => {
  const { origin, token, core } = await service(t);
  const { tool } = agent(t, origin, token);
  const missing = await tool("ask_for_approval", { ...message(), contactType: undefined });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /^Don't send\. missing-contact-type/);

  const asked = (await tool("ask_for_approval", message())).structuredContent;
  core.answer(asked.requestId, OWNER, { requestHash: asked.requestHash, choice: "reject", reason: "Not this week" }, "p");
  const denied = await tool("wait_for_answer", { requestId: asked.requestId });
  assert.deepEqual([denied.structuredContent.state, denied.structuredContent.reason], ["denied", "Not this week"]);

  const down = agent(t, "http://127.0.0.1:9", token);
  const unreachable = await down.tool("ask_for_approval", message());
  assert.match(unreachable.content[0].text, /^Don't send\. unreachable/);
});
