import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { API_VERSION, openapi } from "../src/openapi.ts";
import { OWNER, action, invoice, merge, message } from "./helpers.ts";
import { misfits } from "./schema.ts";
import { service } from "./service.ts";

const spec: any = openapi;
const schema = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const fits = (name: string, value: unknown) => misfits(schema(name), value, spec);

/** Every call an app can make, as the service itself lists them. Channels' calls are a proposal, outside the description for now. */
const appRoutes = () => [...readFileSync(new URL("../src/http.ts", import.meta.url), "utf8")
  .matchAll(/method: "(\w+)", path: "(\/v1\/[^"]*|\/health)", who: "(app|anyone)"/g)]
  .map(([, method, path]) => `${method} ${path.replace(/:/, "{id}")}`).sort();

test("the description lists exactly the calls the service has for apps", () => {
  const described = Object.entries(spec.paths).flatMap(([path, operations]: any) => Object.keys(operations).map((method) => `${method.toUpperCase()} ${path}`)).sort();
  assert.deepEqual(described, appRoutes());
  assert.equal(spec.info.version, API_VERSION);
  assert.match(API_VERSION, /^1\.\d+\.\d+$/, "the paths start with /v1");
});

test("the validator itself says no", () => {
  assert.deepEqual(fits("Ask", message()), []);
  assert.notDeepEqual(fits("Ask", { ...message(), extra: 1 }), []);
  assert.notDeepEqual(fits("Ask", { ...message(), why: "short" }), []);
  assert.notDeepEqual(fits("Content", { type: "fields", title: "x", fields: [] }), []);
  assert.notDeepEqual(fits("Status", { requestId: "x", requestHash: "x", state: "maybe", kind: "k", warnings: [] }), []);
});

test("every answer of the running service fits its description", async (t) => {
  const { app, call, core, origin } = await service(t, { kinds: ["invoice.pay"] });
  const seen = new Set<string>();
  const check = async (method: string, path: string, template: string, body?: unknown, caller = app) => {
    const response = await caller(method, path, body);
    const operation = spec.paths[template]?.[method.toLowerCase()];
    assert.ok(operation, `${method} ${template} is described`);
    const described = operation.responses[response.status];
    assert.ok(described, `${method} ${template} answered ${response.status}, which isn't described: ${JSON.stringify(response.body)}`);
    assert.deepEqual(misfits(described.content["application/json"].schema, response.body, spec), [], `${method} ${template} ${response.status}`);
    assert.equal(response.headers.get("human-review-api"), API_VERSION);
    if (operation.requestBody && response.status < 300) assert.deepEqual(misfits(operation.requestBody.content["application/json"].schema, body, spec), [], `what the test sent to ${template}`);
    seen.add(`${method} ${template}`);
    return response.body;
  };

  assert.deepEqual(await check("GET", "/v1/openapi.json", "/v1/openapi.json", undefined, call), spec);
  await check("GET", "/health", "/health", undefined, call);
  const asks = [message({ key: "m1" }), action("pull-request.merge"), merge(), invoice({ kind: "invoice.pay" })];
  for (const ask of asks) {
    const asked = await check("POST", "/v1/requests", "/v1/requests", ask);
    const path = `/v1/requests/${asked.requestId}`;
    await check("GET", `${path}?wait=0`, "/v1/requests/{id}");
    core.answer(asked.requestId, OWNER, { requestHash: asked.requestHash, choice: "approve" }, "test");
    const use = { requestHash: asked.requestHash, ...ask.content.type === "message" && { threadState: "s1" } };
    const used = await check("POST", `${path}/use`, "/v1/requests/{id}/use", use);
    assert.deepEqual(used.content, ask.content);
    await check("POST", `${path}/use`, "/v1/requests/{id}/use", use);
    await check("POST", `${path}/result`, "/v1/requests/{id}/result", { outcome: "sent" });
    await check("POST", `${path}/result`, "/v1/requests/{id}/result", { outcome: "sent" });
  }
  const refused = await check("POST", "/v1/requests", "/v1/requests", message({ key: "m2" }));
  core.answer(refused.requestId, OWNER, { requestHash: refused.requestHash, choice: "reject", reason: "Not to Priya." }, "test");
  assert.equal((await check("GET", `/v1/requests/${refused.requestId}`, "/v1/requests/{id}")).reason, "Not to Priya.");

  await check("POST", "/v1/requests", "/v1/requests", { ...message(), extra: 1 });
  await check("POST", "/v1/requests", "/v1/requests", message({ why: undefined }));
  await check("POST", "/v1/requests", "/v1/requests", action("payment.send"));
  await check("POST", "/v1/requests", "/v1/requests", { ...message({ key: "m1" }), content: { ...message().content, body: "Other" } });
  await check("POST", "/v1/requests", "/v1/requests", message(), (method: string, path: string, body?: unknown) => call(method, path, body, { Authorization: "Bearer hr_nonsense" }));
  await check("GET", "/v1/requests/nothing", "/v1/requests/{id}");
  await check("GET", "/v1/me", "/v1/me");
  await check("POST", "/v1/stop", "/v1/stop", {});
  assert.ok(core.stopped);
  assert.deepEqual([...seen].sort(), appRoutes(), "the test called every call");
  assert.ok(origin);
});
