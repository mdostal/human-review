import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { integer, line, list, object, optional, text } from "./validate.ts";
import { parseMailConfig, type MailConfig } from "./mail.ts";
import { Portunus, type PortunusConfig } from "./portunus.ts";
import type { VerifierConfig } from "./verifier.ts";

export type Config = {
  owner: string;
  /** The address the page is opened at, such as https://review.example.com. Passkeys belong to its host. */
  origin: string;
  port: number;
  verifier: VerifierConfig;
  /** Checks the proofs that channels bring. Without it, every answer is given on the page. */
  proofs?: VerifierConfig;
  /** Where push services can reach the operator: a mailto: or https: address. */
  pushContact?: string;
  votum?: { socket: string; tokenFile: string };
  /** Shows Portunus's requests, through its command line. See guide/portunus.md. */
  portunus?: PortunusConfig;
  /** Emails each waiting request. Its key comes from the environment or a command, never from this file. See guide/setup.md. */
  mail?: MailConfig;
};

export const homeDir = () => resolve(process.env.HUMAN_REVIEW_HOME ?? join(homedir(), ".human-review"));
export const DEFAULT_PORT = 7806;

const strings: any = (value: unknown, name: string) => {
  const entries = Object.entries(object(Object.fromEntries(Object.keys((value as object) ?? {}).map((k) => [k, text(4000)])))(value, name));
  return Object.fromEntries(entries);
};
const parse = object<Config>({
  owner: line(200),
  origin: line(300),
  port: integer(1, 65535),
  verifier: object({
    command: optional(list(line(1000), 20, 1)), env: optional(strings), proofType: optional(line(60)),
    timeoutSeconds: optional(integer(1, 60)), module: optional(line(1000)), options: (value) => value,
  }),
  proofs: optional(object({
    command: optional(list(line(1000), 20, 1)), env: optional(strings),
    timeoutSeconds: optional(integer(1, 60)), module: optional(line(1000)), options: (value) => value,
  })),
  pushContact: optional(line(300)),
  votum: optional(object({ socket: line(200), tokenFile: line(1000) })),
  portunus: optional(object({ command: list(line(1000), 20, 1), env: strings, timeoutSeconds: optional(integer(1, 60)), proofType: optional(line(60)) })),
  mail: optional(parseMailConfig),
});

export function checkConfig(value: unknown): Config {
  const config = parse(value, "config");
  const url = new URL(config.origin);
  if (url.origin !== config.origin) throw new Error(`config.origin must look like ${url.origin}, without a path.`);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "localhost")) {
    throw new Error("config.origin must be https, or http://localhost. Passkeys work nowhere else.");
  }
  if (config.portunus) new Portunus(config.portunus);
  if (config.pushContact && !/^(mailto:|https:)/.test(config.pushContact)) throw new Error("config.pushContact must start with mailto: or https:");
  return config;
}

export function readConfig(home = homeDir()): Config {
  const path = join(home, "config.json");
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    throw new Error(`There is no config at ${path}. Run: human-review init --owner you@example.com --origin https://...`);
  }
  return checkConfig(JSON.parse(raw));
}

export function writeConfig(config: Config, home = homeDir()): string {
  checkConfig(config);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const path = join(home, "config.json");
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { flag: "wx", mode: 0o600 });
  return path;
}

/** Writes a changed config over the old one, in one step. */
export function replaceConfig(config: Config, home = homeDir()): string {
  checkConfig(config);
  const path = join(home, "config.json");
  writeFileSync(`${path}.new`, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  renameSync(`${path}.new`, path);
  return path;
}

/** Where `human-review link` keeps the address and token of the computer that holds the page. */
export const linkPath = (home = homeDir()) => join(home, "link.json");

/** An app's token and address: HUMAN_REVIEW_TOKEN and HUMAN_REVIEW_URL, or else the link file. An empty value counts as unset. */
export function appAccess(env: NodeJS.ProcessEnv = process.env, home = homeDir()): { token?: string; url?: string } {
  const token = env.HUMAN_REVIEW_TOKEN || undefined;
  const linked = !token && existsSync(linkPath(home)) ? JSON.parse(readFileSync(linkPath(home), "utf8")) : undefined;
  return { token: token ?? linked?.token, url: env.HUMAN_REVIEW_URL || linked?.url };
}
