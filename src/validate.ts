import { invalid } from "./errors.ts";

type Check<T> = (value: unknown, name: string) => T;
type Shape = Record<string, Check<any>>;

/** Checks an object against a shape. Unknown fields are errors, so a typo never goes unnoticed. */
export function object<T = any>(shape: Shape): Check<T> {
  return (value, name) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid(`${name} must be an object.`);
    const input = value as Record<string, unknown>;
    for (const key of Object.keys(input)) {
      if (!Object.hasOwn(shape, key)) throw invalid(`${name} has an unknown field "${key.slice(0, 40)}".`);
    }
    const result: Record<string, unknown> = {};
    for (const [key, check] of Object.entries(shape)) {
      const checked = check(input[key], `${name}.${key}`);
      if (checked !== undefined) result[key] = checked;
    }
    return result as T;
  };
}

export const optional = <T>(check: Check<T>): Check<T | undefined> => (value, name) =>
  value === undefined ? undefined : check(value, name);

export const text = (max: number, min = 1): Check<string> => (value, name) => {
  if (typeof value !== "string" || !value.isWellFormed()) throw invalid(`${name} must be text.`);
  if (value.trim().length < min) throw invalid(min === 1 ? `${name} is empty.` : `${name} needs at least ${min} characters.`);
  if (value.length > max) throw invalid(`${name} is over ${max} characters.`);
  return value;
};

export const line = (max: number, min = 1): Check<string> => (value, name) => {
  const result = text(max, min)(value, name);
  if (/[\p{Cc}\u2028\u2029]/u.test(result)) throw invalid(`${name} must be one line.`);
  return result;
};

export const list = <T>(check: Check<T>, max: number, min = 0): Check<T[]> => (value, name) => {
  if (!Array.isArray(value)) throw invalid(`${name} must be a list.`);
  if (value.length < min) throw invalid(`${name} needs at least ${min}.`);
  if (value.length > max) throw invalid(`${name} has over ${max} entries.`);
  return value.map((item, index) => check(item, `${name}[${index}]`));
};

export const integer = (min: number, max: number): Check<number> => (value, name) => {
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) {
    throw invalid(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return value as number;
};

export const boolean: Check<boolean> = (value, name) => {
  if (typeof value !== "boolean") throw invalid(`${name} must be true or false.`);
  return value;
};

export const oneOf = <T extends string>(...values: T[]): Check<T> => (value, name) => {
  if (!values.includes(value as T)) throw invalid(`${name} must be one of: ${values.join(", ")}.`);
  return value as T;
};

export const sha256Hex: Check<string> = (value, name) => {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) throw invalid(`${name} must be a SHA-256 in lowercase hex.`);
  return value;
};

export const webLink: Check<string> = (value, name) => {
  const url = URL.canParse(String(value)) ? new URL(String(value)) : null;
  if (typeof value !== "string" || value.length > 2000 || !url) throw invalid(`${name} must be a web address.`);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw invalid(`${name} must use https.`);
  if (url.username || url.password) throw invalid(`${name} can't contain a user name.`);
  return url.href;
};
