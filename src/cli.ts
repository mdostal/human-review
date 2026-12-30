#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { HumanReview } from "./client.ts";
import { type Config, DEFAULT_PORT, checkConfig, homeDir, linkPath, readConfig, replaceConfig, writeConfig } from "./config.ts";
import { Engine } from "./engine.ts";
import { type Session, createService } from "./http.ts";
import { DAMAGED_LOG_ADVICE, Log, checkLog } from "./log.ts";
import { serveMcp } from "./mcp.ts";
import { Mailer, onlyHere } from "./mail.ts";
import { Passkeys, makeCode, readPasskeys } from "./passkeys.ts";
import { Push } from "./push.ts";
import { setupHandler } from "./setup.ts";
import { SignedInPresses, askService, serveChecks } from "./signedin.ts";
import { AGENT_ADVICE, agentTerminal, openBrowser, portTaken, running, startService, stopService } from "./start.ts";
import { loginOff, loginOn } from "./login.ts";
import { type Verifier, loadProofVerifier, loadVerifier } from "./verifier.ts";
import { Portunus } from "./portunus.ts";
import { Votum } from "./votum.ts";

const HELP = `human-review: hold an action until a person has approved it

  start                 Start Human Review and open the setup page in your browser: your name,
                        a passkey, a sample approval. Run it yourself, not through an agent.
                        --port changes the port (${DEFAULT_PORT}). It also starts it when you log in
  login on|off          Start Human Review when you log in, or stop doing that
  setup-link            Print the setup link instead, to open it in another browser on this
                        computer. It works for 10 minutes, once
  reset                 Set Human Review up again. The old files move to a folder, nothing is deleted
  init --owner <name> --origin <https://...> [--portunus <path>]
                        Write the config. Without --portunus, Human Review checks passkeys
                        itself. --port changes the port (${DEFAULT_PORT})
  serve                 Run the service on 127.0.0.1, in this terminal. Before setup it shows
                        only the setup page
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
const configPath = join(homeDir(), "config.json");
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
    case "start": {
      const marker = agentTerminal();
      if (marker) {
        console.error(AGENT_ADVICE.replace("%s", marker));
        return 3;
      }
      const config = existsSync(configPath) ? readConfig() : null;
      const port = config?.port ?? Number(values.port ?? DEFAULT_PORT);
      const origin = config?.origin ?? `http://localhost:${port}`;
      if (!await running(port)) {
        if (await portTaken(port)) throw new Error(`Port ${port} is in use by another program. Run human-review start --port ${port + 1}.`);
        await startService(homeDir(), port);
        console.log(`Started Human Review on ${origin}. It writes what it does to ${join(homeDir(), "service.log")}.`);
      }
      try {
        if (loginOn({ home: homeDir() }, port)) console.log("It starts when you log in. To stop that: human-review login off");
      } catch (error) {
        console.log(`It doesn't start when you log in: ${(error as Error).message}`);
      }
      const link = await setupLink(config, origin);
      if (!link) {
        await openBrowser(origin);
        console.log(`Human Review is set up. Opened ${origin}`);
        return 0;
      }
      // The link holds the setup code, so it goes to the browser and never to this terminal.
      const finish = config ? `make your passkey for ${origin}` : "your name, a passkey, a sample approval";
      if (await openBrowser(link)) console.log(`Your browser opened the setup page. Finish there: ${finish}.`);
      else console.log("No browser opened. Run human-review setup-link and open the link yourself.");
      console.log("The setup page works for 10 minutes, once, on this computer.");
      return 0;
    }
    case "login": {
      const port = existsSync(configPath) ? readConfig().port : Number(values.port ?? DEFAULT_PORT);
      if (args[0] === "on") console.log(`Human Review starts when you log in, from ${loginOn({ home: homeDir() }, port, { force: true })}.`);
      else if (args[0] === "off") console.log(`Human Review doesn't start when you log in any more. Removed ${loginOff({ home: homeDir() })}.`);
      else throw new Error("Say login on or login off.");
      return 0;
    }
    case "setup-link": {
      const marker = agentTerminal();
      if (marker || !process.stdin.isTTY) {
        console.error(marker ? AGENT_ADVICE.replace("%s", marker) : "Run this in a terminal of your own: the link makes whoever opens it the owner.");
        return 3;
      }
      const config = existsSync(configPath) ? readConfig() : null;
      const origin = config?.origin ?? `http://localhost:${config?.port ?? Number(values.port ?? DEFAULT_PORT)}`;
      const link = await setupLink(config, origin);
      if (!link) {
        console.log(`Human Review is set up. Open ${origin} and sign in with your passkey.`);
        return 0;
      }
      console.log(`Whoever opens this link in the next 10 minutes ${config ? `gets a passkey as ${config.owner}` : "becomes the owner"}. Don't paste it into a chat, an agent or a ticket.\n\n${link}\n`);
      return 0;
    }
    case "reset": {
      const marker = agentTerminal();
      if (marker || !process.stdin.isTTY) {
        console.error(marker ? AGENT_ADVICE.replace("%s", marker).replace("human-review start", "human-review reset") : "Run this in a terminal of your own.");
        return 3;
      }
      const port = existsSync(configPath) ? readConfig().port : Number(values.port ?? DEFAULT_PORT);
      const asked = createInterface({ input: process.stdin, output: process.stdout });
      const typed = await asked.question("This starts over: a new owner, new passkeys, a new log. The old files move to a folder. Type reset to go on: ");
      asked.close();
      if (typed.trim() !== "reset") return 1;
      // The service keeps its files open, so it stops first. Only the one serve noted in service.pid is stopped.
      if (await running(port)) {
        if (!await stopService(homeDir(), port)) throw new Error(`Human Review is running on port ${port}, and it isn't one that reset can stop. Stop it yourself: press Ctrl+C where it runs, or end the program that listens on port ${port}. Then run human-review reset again.`);
        console.log(`Stopped Human Review on port ${port}.`);
      }
      const folder = join(homeDir(), `reset-${new Date().toISOString().replace(/[:.]/g, "-")}`);
      mkdirSync(folder, { mode: 0o700 });
      for (const file of ["config.json", "passkeys.json", "enrol-codes.json", "log.jsonl"]) {
        if (existsSync(join(homeDir(), file))) renameSync(join(homeDir(), file), join(folder, file));
      }
      console.log(`Moved the old files to ${folder}. Next: human-review start`);
      return 0;
    }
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
      const builtIn = !(config.verifier.command || config.verifier.module);
      console.log([
        `Wrote ${path}: the page is now at ${config.origin}, no longer at ${before.origin}.`,
        "The log stays as it is, and the move is written into it when the service starts.",
        "",
        `Passkeys belong to one address, so the ones for ${new URL(before.origin).hostname} don't work at ${host}. Next:`,
        ...builtIn ? [
          "  1. Restart human-review serve.",
          `  2. Run human-review start. It opens ${config.origin}, where ${config.owner} makes a passkey for the new address.`,
          "  3. For everyone else, make a link for their passkey in Settings. Each person needs their own link.",
        ] : [
          `  1. In ~/.portunus/passkey-config.json, set rp_id to "${host}" and origins to ["${config.origin}"].`,
          "  2. Restart human-review serve.",
          `  3. Open ${config.origin} on each device, choose Set up a passkey on this device, and type the code from`,
          `     portunus passkey enroll-code --person ${config.owner}. Each person needs their own code.`,
        ],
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

/**
 * The link that makes the first passkey. Before setup it opens the setup page; after `init` with the built-in check and
 * no passkey yet, or after a move, the page that adds the owner's passkey. Null once there is a passkey at this address, or
 * with another check.
 */
async function setupLink(config: Config | null, origin: string): Promise<string | null> {
  if (config && (config.verifier.command || config.verifier.module)) return null;
  // After a move, the owner makes a passkey at the new address the same way.
  const keys = readPasskeys(homeDir());
  if (keys.some((key) => key.origin === origin) || (keys.length && !keys.some((key) => key.person === config?.owner))) return null;
  const code = makeCode(homeDir(), { purpose: "setup", person: keys.length ? config!.owner : null, origin });
  return config
    ? `${origin}/enrol#${new URLSearchParams({ person: config.owner, code })}`
    : `${origin}/setup#${new URLSearchParams({ code })}`;
}

/** Without a config, a passkey from an earlier setup means that setup stopped just before it wrote the config. */
function configOrRecovered(port: number): Config | null {
  if (existsSync(configPath)) return readConfig();
  const people = [...new Set(readPasskeys(homeDir()).map((key) => key.person))];
  if (people.length !== 1) {
    if (people.length) throw new Error(`There are passkeys but no config at ${configPath}. Run human-review reset.`);
    return null;
  }
  writeConfig({ owner: people[0], origin: `http://localhost:${port}`, port, verifier: {} });
  console.log(`Finished the setup of ${people[0]}, which had stopped before it wrote the config.`);
  return readConfig();
}

async function serve(): Promise<number> {
  const closing: (() => void)[] = [];
  const server = createServer();
  let config = configOrRecovered(Number(values.port ?? DEFAULT_PORT));
  if (config) {
    await runService(server, config, closing);
  } else {
    const port = Number(values.port ?? DEFAULT_PORT);
    const origin = `http://localhost:${port}`;
    const passkeys = new Passkeys({ home: homeDir(), origins: [origin] });
    server.on("request", setupHandler({
      origin, passkeys,
      finished: (owner, welcome) => {
        writeConfig({ owner, origin, port, verifier: {} });
        config = readConfig();
        // The setup page keeps answering until the service has taken over this server.
        runService(server, config, closing, { verifier: passkeys, welcome }).then(
          () => console.log(`${owner} finished setup. Human Review is on ${origin}`),
          (error) => { console.error(`human-review: ${error.message}`); process.exit(1); },
        );
      },
    }));
    server.headersTimeout = 5000;
    server.requestTimeout = 15_000;
  }
  const port = config?.port ?? Number(values.port ?? DEFAULT_PORT);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject).listen(port, "127.0.0.1", resolve);
  }).catch((error) => { for (const close of closing) close(); throw error; });
  // So that reset can stop this service. Only this process writes it, also when it starts at login.
  const pidFile = join(homeDir(), "service.pid");
  mkdirSync(homeDir(), { recursive: true, mode: 0o700 });
  writeFileSync(pidFile, `${process.pid}\n`, { mode: 0o600 });
  closing.push(() => {
    try {
      if (readFileSync(pidFile, "utf8").trim() === String(process.pid)) rmSync(pidFile);
    } catch {}
  });
  console.log(config ? `Human Review is on 127.0.0.1:${port}. Open ${config.origin}` : `Human Review isn't set up yet. Run human-review start, or open http://localhost:${port}/setup with the setup link.`);
  return new Promise((resolve) => {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.once(signal, () => {
        server.close();
        server.closeAllConnections();
        for (const close of closing) close();
        resolve(0);
      });
    }
  });
}

/** The service itself, on a server that may be listening already. */
async function runService(server: Server, config: Config, closing: (() => void)[], from: { verifier?: Verifier; welcome?: Session & { token: string } } = {}) {
  const verifier = from.verifier ?? await loadVerifier(config.verifier, { home: homeDir(), origins: [config.origin] });
  const push = new Push(homeDir(), config.pushContact ?? "https://github.com/mdostal/human-review");
  const votum = config.votum && new Votum(config.votum);
  const portunus = config.portunus && new Portunus(config.portunus);
  const proofs = config.proofs && await loadProofVerifier(config.proofs);
  const log = new Log(logPath);
  closing.push(() => log.close());
  const core = new Engine(log, config.owner);
  core.noteAddress(config.origin);
  const mailer = config.mail && new Mailer({ core, config: config.mail, origin: config.origin });
  const presses = new SignedInPresses();
  // First the socket, so the service never runs half started when it can't be made.
  const checks = votum && await serveChecks(presses, checksPath).catch((error) => { log.close(); throw error; });
  if (checks) closing.push(() => checks.close());
  server.removeAllListeners("request");
  createService({ core, verifier, push, mailer, votum, portunus, proofs, origin: config.origin, presses, server, welcome: from.welcome });
  const listening = () => {
    mailer?.catchUp();
    if (mailer && onlyHere(config.origin)) console.log(`Emails link to ${config.origin}, which opens only on this computer. Use an address your other devices can reach to answer from them.`);
  };
  if (server.listening) listening();
  else server.once("listening", listening);
  // An altered request only gets a push: its words can't be trusted, so no email repeats them.
  votum?.watch(join(homeDir(), "votum-seen.json"), (item) => { void push.notify([item.request.person]); if (!item.altered) mailer?.votum(item); });
  portunus?.watch(join(homeDir(), "portunus-seen.json"), (item) => { void push.notify(item.request.approvers); mailer?.portunus(item); });
}

run().then((code) => { process.exitCode = code; }, (error) => {
  console.error(`human-review: ${error.message}`);
  process.exitCode = 1;
});
