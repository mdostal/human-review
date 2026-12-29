// Makes the release file for the install scripts and writes its version and SHA-256 into them.
//   node scripts/release.mjs 0.4.0 [commit] [folder]
// Then commit the scripts, and attach dist/human-review-<version>.tar.gz to the GitHub release v<version>.
// The file holds only what runs. It leaves out the install scripts, so the sum written into them doesn't change the file
// it describes.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const [version, commit = "HEAD", out = "dist"] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
  console.error("Usage: node scripts/release.mjs <version> [commit]");
  process.exit(1);
}
const PARTS = ["src", "web", "guard", "docs", "package.json", "LICENSE", "README.md", "CHANGELOG.md", "SECURITY.md", ":(exclude)docs/install.*"];

mkdirSync(out, { recursive: true });
const file = `${out}/human-review-${version}.tar.gz`;
execFileSync("git", ["archive", "--format=tar.gz", `--prefix=human-review-${version}/`, "-o", file, commit, "--", ...PARTS]);
const sum = createHash("sha256").update(readFileSync(file)).digest("hex");

for (const [script, versionLine, sumLine] of [
  ["docs/install.sh", (v) => `HR_VERSION="${v}"`, (s) => `HR_SHA256="${s}"`],
  ["docs/install.ps1", (v) => `$HrVersion = "${v}"`, (s) => `$HrSha256 = "${s}"`],
]) {
  const before = readFileSync(script, "utf8");
  const after = before
    .replace(new RegExp(`^${versionLine("[^\"]*").replace(/[$]/g, "\\$&")}$`, "m"), () => versionLine(version))
    .replace(new RegExp(`^${sumLine("[^\"]*").replace(/[$]/g, "\\$&")}$`, "m"), () => sumLine(sum));
  if (!after.includes(versionLine(version)) || !after.includes(sumLine(sum))) throw new Error(`${script} has no version or sum line.`);
  writeFileSync(script, after);
}
console.log(`${file}\n${sum}`);
