import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commandVerifier, loadVerifier } from "../src/verifier.ts";
import { OWNER, tempDir } from "./helpers.ts";

const HASH = "a".repeat(64);
const program = (code: string, timeoutSeconds = 5) => commandVerifier({ command: [process.execPath, "-e", code, "--"], timeoutSeconds });
const good = { verified: true, userVerified: true, payloadHash: HASH, person: OWNER };

test("R19: a command decides, and only its exact yes counts", async () => {
  const says = (answer: object, exit = 0) => program(`console.log(${JSON.stringify(JSON.stringify(answer))}); process.exitCode = ${exit}`);
  const verify = (verifier: ReturnType<typeof program>) => verifier.verify({ payloadHash: HASH, person: OWNER, proof: {} });
  await verify(says(good));
  for (const bad of [{ ...good, verified: "true" }, { ...good, userVerified: false }, { ...good, payloadHash: "b".repeat(64) }, { ...good, person: "eve@example.com" }, {}]) {
    await assert.rejects(verify(says(bad)), { code: "proof-refused" }, JSON.stringify(bad));
  }
  await assert.rejects(verify(says(good, 1)), { code: "proof-refused" });
  await assert.rejects(verify(program("process.exit(0)")), { code: "verifier-unavailable" });
  await assert.rejects(verify(program("console.log('{}{}')")), { code: "verifier-unavailable" });
  await assert.rejects(verify(program("setTimeout(() => {}, 60000)", 1)), { code: "verifier-unavailable" });
  await assert.rejects(verify(commandVerifier({ command: ["/nonexistent"] })), { code: "verifier-unavailable" });
  assert.throws(() => commandVerifier({ command: ["portunus"] }), /absolute path/);
});

test("a wrong code for a new passkey says so in words", async () => {
  const says = (error: string) => program(`console.log(${JSON.stringify(JSON.stringify({ error }))}); process.exitCode = 1`).registerBegin({ person: OWNER, code: "x" });
  await assert.rejects(says("bad_enrolment_code"), { message: "This code is wrong or too old. Get a new one." });
  await assert.rejects(says("busy"), { message: "The passkey check said no: busy." });
});

test("R19: the command doesn't get this service's environment", async () => {
  process.env.PORTUNUS_HOME = "/evil";
  const verifier = program(`console.log(JSON.stringify(process.env.PORTUNUS_HOME ? {} : ${JSON.stringify(good)}))`);
  await verifier.verify({ payloadHash: HASH, person: OWNER, proof: {} });
  delete process.env.PORTUNUS_HOME;
});

test("R19: another verifier can be a module", async (t) => {
  const file = join(tempDir(t), "mine.mjs");
  writeFileSync(file, `const f = async () => ({}); export const create = (o) => ({ proofType: o.name, registerBegin: f, registerFinish: f, challenge: f, verify: f });`);
  assert.equal((await loadVerifier({ module: file, options: { name: "mine" } })).proofType, "mine");
  writeFileSync(file.replace("mine", "half"), `export const create = () => ({ proofType: "x" });`);
  await assert.rejects(loadVerifier({ module: file.replace("mine", "half") }), /registerBegin is missing/);
});
