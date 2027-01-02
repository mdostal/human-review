import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { tempDir } from "./helpers.ts";

const run = promisify(execFile);
const ROOT = join(import.meta.dirname, "..");
const script = readFileSync(join(ROOT, "docs/install.sh"), "utf8");
/** The script as it is before scripts/release.mjs writes a sum into it. */
const unreleased = script.replace(/^HR_SHA256="[^"]*"$/m, 'HR_SHA256=""');

/** The release file as scripts/release.mjs makes it, but into a folder of its own and without touching the scripts. */
async function release(dir: string, version: string) {
  const file = join(dir, `human-review-${version}.tar.gz`);
  await run("git", ["archive", "--format=tar.gz", `--prefix=human-review-${version}/`, "-o", file, "HEAD", "--", "src", "web", "docs", "package.json", ":(exclude)docs/install.*"], { cwd: ROOT });
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

test("install.sh refuses a download whose sum is wrong, and installs a command that runs", { skip: process.platform === "win32" }, async (t) => {
  const version = script.match(/^HR_VERSION="(.+)"$/m)![1];
  const files = tempDir(t);
  const sum = await release(files, version);
  const prefix = tempDir(t);
  const bin = join(tempDir(t), "bin");
  const env = { PATH: `${join(process.execPath, "..")}:/usr/bin:/bin`, HOME: tempDir(t), HR_BASE_URL: `file://${files}`, HR_PREFIX: prefix, HR_BIN: bin, HR_NO_START: "1" };
  const installer = (withSum: string) => {
    const path = join(files, `install-${withSum.slice(0, 8)}.sh`);
    writeFileSync(path, unreleased.replace(/^HR_SHA256=""$/m, `HR_SHA256="${withSum}"`));
    return run("sh", [path], { env }).catch((error) => error);
  };

  const none = await installer("");
  assert.equal(none.code, 1);
  assert.match(none.stderr, /no checksum for Human Review/);
  assert.ok(!existsSync(join(bin, "human-review")));

  const wrong = await installer("0".repeat(64));
  assert.equal(wrong.code, 1);
  assert.match(wrong.stderr, /isn't the one this script expects.*Nothing was installed/);
  assert.ok(!existsSync(join(bin, "human-review")));

  const done = await installer(sum);
  assert.equal(done.code ?? 0, 0, done.stderr);
  assert.match(done.stdout, /Using your Node/);
  assert.match(done.stdout, /Next: human-review start/);
  const help = await run(join(bin, "human-review"), ["--help"], { env });
  assert.match(help.stdout, /^  start /m);
});

test("install scripts: the same Node version, and sums only where nodejs.org gave them", () => {
  const ps1 = readFileSync(join(ROOT, "docs/install.ps1"), "utf8");
  assert.equal(script.match(/^NODE_VERSION="(.+)"$/m)![1], ps1.match(/^\$NodeVersion = "(.+)"$/m)![1]);
  assert.equal(script.match(/^HR_VERSION="(.+)"$/m)![1], ps1.match(/^\$HrVersion = "(.+)"$/m)![1]);
  for (const sum of [...script.matchAll(/echo ([0-9a-f]+) ;;/g), ...ps1.matchAll(/= "([0-9a-f]{64})"/g)]) assert.match(sum[1], /^[0-9a-f]{64}$/);
  assert.equal(script.match(/^HR_SHA256="(.*)"$/m)![1], ps1.match(/^\$HrSha256 = "(.*)"$/m)![1]);
  assert.match(script.match(/^HR_SHA256="(.*)"$/m)![1], /^([0-9a-f]{64})?$/);
});
