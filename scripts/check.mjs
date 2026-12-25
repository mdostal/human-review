// Syntax check of every source file. Node strips the types itself, so there is no type checker here.
import { spawnSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

process.removeAllListeners("warning").on("warning", () => {});
let failed = 0;
for (const file of globSync("{src,test,web,guard,examples,scripts}/**/*.{ts,js,mjs}")) {
  try {
    const source = readFileSync(file, "utf8").replace(/^#!.*/, "");
    const code = file.endsWith(".ts") ? stripTypeScriptTypes(source) : source;
    // `node --check` on a .ts file misses errors that the same code has as JavaScript.
    const { status, stderr } = spawnSync(process.execPath, ["--check", "--input-type=module", "-"], { input: code, encoding: "utf8" });
    if (status !== 0) throw new Error(stderr);
  } catch (error) {
    failed += 1;
    console.error(`${file}: ${error.message}`);
  }
}
process.exit(failed ? 1 : 0);
