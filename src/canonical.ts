import { createHash } from "node:crypto";
import { invalid } from "./errors.ts";

const MAX_LEVELS = 64;

/**
 * One exact text for one JSON value. The rules are Votum's (docs/contracts/human-decision.md there), so both
 * give the same hash: keys sorted by UTF-16 code unit, no spaces, undefined members dropped, whole numbers only.
 */
export function canonicalJson(value: unknown, level = 0): string {
  if (level > MAX_LEVELS) throw invalid("The value is nested too deeply.");
  if (value === null || typeof value === "boolean") return String(value);
  if (typeof value === "string") {
    if (!value.isWellFormed()) throw invalid("Text has a broken surrogate pair.");
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw invalid("Only whole numbers are allowed.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item, level + 1)).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const members = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${canonicalJson(key, level)}:${canonicalJson(record[key], level + 1)}`);
    return `{${members.join(",")}}`;
  }
  throw invalid(`Can't hash a ${typeof value}.`);
}

export const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
export const hashOf = (value: unknown) => sha256(canonicalJson(value));
