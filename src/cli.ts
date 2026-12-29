#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { HumanReview } from "./client.ts";
import { DEFAULT_PORT, checkConfig, homeDir, linkPath, readConfig, replaceConfig, writeConfig } from "./config.ts";
import { Engine } from "./engine.ts";
import { createService } from "./http.ts";
import { DAMAGED_LOG_ADVICE, Log, checkLog } from "./log.ts";
import { serveMcp } from "./mcp.ts";
import { Mailer, onlyHere } from "./mail.ts";
import { Push } from "./push.ts";
import { SignedInPresses, askService, serveChecks } from "./signedin.ts";
import { loadProofVerifier, loadVerifier } from "./verifier.ts";
import { Portunus } from "./portunus.ts";
import { Votum } from "./votum.ts";

const HELP = `human-review: hold an action until a person has approved it

  init --owner <name> --origin <https://...> [--portunus <path>]
                        Write the config. Without --portunus, Human Review checks passkeys
                        itself. --port changes the port (${DEFAULT_PORT})
  serve                 Start the service on 127.0.0.1
  move --origin <https://...>
                        Change the address the page is opened at, for example from
                        localhost to Tailscale. The log stays; passkeys need setting up
                        again at the new address. See guide/devices.md
  check-log [file] [--last-hash <hash>] [--entries <n>]
                        Check that nobody changed the log, or an export of it, without the
                        service. With the last hash or the number of entries you noted,
                        it also finds entries that are missing at the end. Exit code 0 only if intact

For a sending app. The token is read from HUMAN_REVIEW_TOKEN, never from an argument,
or from the file that link writes.
  link <https://...> < token
                        On another computer: keep the address and the token that
                        Settings, Link another computer gave, and check them. Without a
                        token on standard input, it keeps the one it has, for a new address
  ask < request.json    File a request
  wait <id> [--timeout <seconds>]
                        Wait for the answer. Exit code 0 only if it is approved
  use <id> [--thread-state <state>]
                        Use the approval, once. Prints the approved content: send exactly that,
                        because the person may have edited it. Without this, don't send
  result <id> sent|failed|unknown
                        Record what happened
  stop                  Block every send

For Votum. It checks a press with this, once.
  verify --json < check.json
                        Answer a human-review.proof-verify/1 check for the method signed-in
                        on the channel page, from the running service. Never for another method
  mcp                   An MCP server on stdin and stdout, for an agent. It can ask, wait, use
                        and report, and nothing else
  --url <address>       Default: HUMAN_REVIEW_URL, the linked address, or http://127.0.0.1:${DEFAULT_PORT}

Files are in ${homeDir()}. Set HUMAN_REVIEW_HOME to change that.`;

const { positionals: [command, ...args], values } = parseArgs({
  allowPositionals: true,
  options: {
    owner: { type: "string" }, origin: { type: "string" }, portunus: { type: "string" }, port: { type: "string" },
    url: { type: "string" }, "last-hash": { type: "string" }, entries: { type: "string" }, "thread-state": { type: "string" }, timeout: { type: "string" }, json: { type: "boolean" }, help: { type: "boolean", short: "h" },
  },
});

const logPath = join(homeDir(), "log.jsonl");
const checksPath = join(homeDir(), "verify.sock");

async function run(): Promise<number> {
  switch (values.help ? "help" : command) {
    case "init": {
      if (!values.owner || !values.origin) throw new Error("init needs --owner and --origin.");
      const path = writeConfig({
        owner: values.owner, origin: values.origin, port: Number(values.port ?? DEFAULT_PORT),
        verifier: values.portunus ? { command: [values.portunus, "passkey"] } : {},
      });
      console.log(`Wrote ${path}. Next: human-review serve`);
      return 0;
    }
    case "serve": return serve();
    case "move": {
      if (!values.origin) throw new Error("move needs --origin, such as https://computer.tailnet.ts.net");
      const before = readConfig();
      const config = checkConfig({ ...before, origin: values.origin });
      if (config.origin === before.origin) {
        console.log(`The address is already ${config.origin}.`);
        return 0;
      }
      const path = replaceConfig(config);
      const host = new URL(config.origin).hostname;
      console.log([
        `Wrote ${path}: the page is now at ${config.origin}, no longer at ${before.origin}.`,
        "The log stays as it is, and the move is written into it when the service starts.",
        "",
        `Passkeys belong to one address, so the ones for ${new URL(before.origin).hostname} don't work at ${host}. Next:`,
        `  1. In ~/.portunus/passkey-config.json, set rp_id to "${host}" and origins to ["${config.origin}"].`,
        "  2. Restart human-review serve.",
        `  3. Open ${config.origin} on each device, choose Set up a passkey on this device, and type the code from`,
        `     portunus passkey enroll-code --person ${config.owner}. Each person needs their own code.`,
        "  4. Turn notifications on again on each device.",
        host === "localhost"
          ? "Apps on this computer go on working. Other devices and linked computers can't reach localhost."
          : `Apps on this computer go on working. On each linked computer, run human-review link ${config.origin}: it keeps its token.`,
      ].join("\n"));
      return 0;
    }
    case "link": {
      const url = args[0];
      if (!url) throw new Error("link needs the address, such as human-review link https://computer.tailnet.ts.net");
      // After a move, the token stays the same: only the address changes.
      const saved = process.stdin.isTTY && existsSync(linkPath()) ? JSON.parse(readFileSync(linkPath(), "utf8")).token : undefined;
      if (process.stdin.isTTY && !saved) console.error("Paste the token, then press Enter and Ctrl-D.");
      const token = saved ?? readFileSync(0, "utf8").trim();
      if (!/^hr_\S+$/.test(token)) throw new Error("That isn't a token. It starts with hr_.");
      const origin = new URL(url).origin;
      const me = await new HumanReview({ url: origin, token }).me();
      mkdirSync(homeDir(), { recursive: true, mode: 0o700 });
      writeFileSync(linkPath(), `${JSON.stringify({ url: origin, token }, null, 2)}\n`, { mode: 0o600 });
      console.log(`Linked as ${me.computer ?? me.name}, to ${origin}. It may ask for: ${me.kinds.join(", ")}.`);
      console.log(`The token is in ${linkPath()}. human-review ask, wait, use, result, stop and mcp use it.`);
      return 0;
    }
    case "check-log": {
      const file = args[0] ?? logPath;
      if (!existsSync(file)) throw new Error(`${file} doesn't exist.`);
      const entries = values.entries === undefined ? undefined : Number(values.entries);
      if (entries !== undefined && !(Number.isInteger(entries) && entries >= 0)) throw new Error("--entries needs a whole number.");
      const check = checkLog(file, Date.now(), { lastHash: values["last-hash"], entries });
      console.log(`${file}\nChecked ${new Date(check.checkedAt).toISOString()}.`);
      if (check.broken) {
        console.log(`DAMAGED from entry ${check.broken.entry}: it ${check.broken.problem}. The ${check.entries} entries before it are intact.\n`);
        console.log(DAMAGED_LOG_ADVICE.join("\n"));
        return 1;
      }
      console.log(`Intact: ${check.entries} ${check.entries === 1 ? "entry" : "entries"}. Last hash: ${check.lastHash ?? "none, the log is empty"}`);
      return 0;
    }
    case "verify": {
      if (!values.json) throw new Error("verify needs --json.");
      return print(await askService(readFileSync(0, "utf8"), checksPath));
    }
    case "ask": return print(await client().ask(JSON.parse(readFileSync(0, "utf8"))));
    case "wait": {
      const status = await client().wait(args[0], values.timeout ? Number(values.timeout) : Infinity);
      print(status);
      if (status.state === "approved") console.error(`Approved. Next: human-review use ${status.requestId}`);
      return status.state === "approved" ? 0 : 4;
    }
    case "use": {
      const latest = await client().wait(args[0], 0);
      return print({ requestId: latest.requestId, ...await client().use(latest, values["thread-state"]) });
    }
    case "result": return print(await client().result(args[0], args[1] as "sent"));
    case "mcp": {
      await serveMcp({ review: client(), input: process.stdin, output: process.stdout });
      return 0;
    }
    case "stop": {
      const { votum, ...own } = await client().stop();
      print({ ...own, votum });
      if (votum && !votum.stopped) console.error(`human-review: Votum is NOT stopped. ${votum.problem}`);
      return votum && !votum.stopped ? 1 : 0;
    }
    default:
      console.log(HELP);
      return command === undefined || values.help ? 0 : 2;
  }
}

function print(value: unknown): number {
  console.log(JSON.stringify(value, null, 2));
  return 0;
}

function client() {
  const linked = !process.env.HUMAN_REVIEW_TOKEN && existsSync(linkPath()) ? JSON.parse(readFileSync(linkPath(), "utf8")) : undefined;
  const token = process.env.HUMAN_REVIEW_TOKEN ?? linked?.token;
  if (!token) throw new Error("Set HUMAN_REVIEW_TOKEN to the app's token, or run human-review link on this computer.");
  return new HumanReview({ url: values.url ?? process.env.HUMAN_REVIEW_URL ?? linked?.url, token });
}

async function serve(): Promise<number> {
  const config = readConfig();
  const verifier = await loadVerifier(config.verifier, { home: homeDir(), origins: [config.origin] });
  const log = new Log(logPath);
  const core = new Engine(log, config.owner);
  core.noteAddress(config.origin);
  const push = new Push(homeDir(), config.pushContact ?? "https://github.com/mdostal/human-review");
  const votum = config.votum && new Votum(config.votum);
  const portunus = config.portunus && new Portunus(config.portunus);
  const proofs = config.proofs && await loadProofVerifier(config.proofs);
  const mailer = config.mail && new Mailer({ core, config: config.mail, origin: config.origin });
  const presses = new SignedInPresses();
  const server = createService({ core, verifier, push, mailer, votum, portunus, proofs, origin: config.origin, presses });
  // First the socket, so the service never runs half started when it can't be made.
  const checks = votum && await serveChecks(presses, checksPath).catch((error) => { log.close(); throw error; });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(config.port, "127.0.0.1", resolve);
  }).catch((error) => { checks?.close(); log.close(); throw error; });
  mailer?.catchUp();
  votum?.watch(join(homeDir(), "votum-seen.json"), (item) => { void push.notify([item.request.person]); mailer?.votum(item); });
  portunus?.watch(join(homeDir(), "portunus-seen.json"), (item) => { void push.notify(item.request.approvers); mailer?.portunus(item); });
  console.log(`Human Review is on 127.0.0.1:${config.port}. Open ${config.origin}`);
  if (mailer && onlyHere(config.origin)) console.log(`Emails link to ${config.origin}, which opens only on this computer. Use an address your other devices can reach to answer from them.`);
  return new Promise((resolve) => {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.once(signal, () => {
        server.close();
        server.closeAllConnections();
        checks?.close();
        log.close();
        resolve(0);
      });
    }
  });
}

run().then((code) => { process.exitCode = code; }, (error) => {
  console.error(`human-review: ${error.message}`);
  process.exitCode = 1;
});
