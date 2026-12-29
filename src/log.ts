import { type BigIntStats, closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { hashOf } from "./canonical.ts";

export type LogEvent = { seq: number; at: number; type: string; prev: string; hash: string; [field: string]: any };

const DAY = 24 * 60 * 60 * 1000;
/** Which file it is, its size and its change time. A program can't set the change time back, as it can the modification time. */
const lookAt = ({ dev, ino, size, ctimeNs }: BigIntStats) => `${dev}:${ino} ${size} ${ctimeNs}`;
const fileOf = (seen: string) => seen.split(" ")[0];
const look = (path: string) => {
  const stats = statSync(path, { bigint: true, throwIfNoEntry: false });
  return stats && lookAt(stats);
};
const NEWLINE = 10;
const START = "0".repeat(64);

/** What to do about a damaged log. The page and the command line say the same. */
export const DAMAGED_LOG_ADVICE = [
  "Nothing is approved or used until the log is fixed.",
  "Stop the service and keep the damaged file as it is, so that you can find out what changed it.",
  "Then move it aside and start again with an empty log, or put back an export that `human-review check-log` passes.",
  "Everything after that export is lost. An approval in it that was used later counts as unused again, so revoke the apps' tokens or wait until those approvals expired.",
];

export type LogCheck = {
  intact: boolean;
  entries: number;
  lastHash: string | null;
  checkedAt: number;
  /** The first entry that can't be trusted, counted from 1, and what is wrong with it. */
  broken?: { entry: number; problem: string };
};

/** Checks the chain and returns the events. Throws on any damage: a log that can't be trusted approves nothing. */
export function readLog(path: string): LogEvent[] {
  const { events, broken } = scan(path);
  if (broken) throw new Error(`${path}: entry ${broken.entry} ${broken.problem}.`);
  return events;
}

/**
 * The same check, as a report instead of an error. With what an earlier check saw (`expected`),
 * it also finds entries that were cut off the end, which a chain can't show by itself.
 */
export function checkLog(path: string, at: number, expected?: { entries?: number; lastHash?: string }): LogCheck {
  const { events, broken } = scan(path);
  return report(events, broken ?? missing(events, expected), at);
}

function report(events: LogEvent[], broken: LogCheck["broken"], at: number): LogCheck {
  return { intact: !broken, entries: events.length, lastHash: events.at(-1)?.hash ?? null, checkedAt: at, ...broken && { broken } };
}

function missing(events: LogEvent[], expected?: { entries?: number; lastHash?: string }): LogCheck["broken"] {
  // A log only grows, so the hash seen earlier is still in it, wherever it ends now.
  if (expected?.lastHash !== undefined && !events.some(({ hash }) => hash === expected.lastHash)) {
    return { entry: events.length + 1, problem: "is missing: no entry has the expected last hash" };
  }
  if (expected?.entries !== undefined && events.length < expected.entries) return { entry: events.length + 1, problem: "is missing" };
}

function scan(path: string): { events: LogEvent[]; broken?: { entry: number; problem: string } } {
  const events: LogEvent[] = [];
  if (!existsSync(path)) return { events };
  const data = readFileSync(path);
  let prev = START;
  // Line by line, because one string can't hold a very large log.
  for (let start = 0; start < data.length;) {
    const end = data.indexOf(NEWLINE, start);
    const entry = events.length + 1;
    if (end === -1) return { events, broken: { entry, problem: "is cut off" } };
    let event: LogEvent;
    try {
      event = JSON.parse(data.toString("utf8", start, end));
    } catch {
      return { events, broken: { entry, problem: "can't be read" } };
    }
    const { hash, ...rest } = event ?? {};
    if (event?.seq !== entry || event.prev !== prev || hashOf(rest) !== hash) return { events, broken: { entry, problem: "was changed" } };
    prev = hash;
    events.push(event);
    start = end + 1;
  }
  return { events };
}

/** The append-only log. One process owns it at a time. */
export class Log {
  readonly events: LogEvent[];
  #fd: number;
  #size: number;
  /** What our file looked like after the last full read or own write. */
  #seen: string;
  #checkedAt: number;
  #lock: string;
  readonly path: string;
  #broken = false;
  #damage?: { entry: number; problem: string };

  constructor(path: string, at = Date.now()) {
    this.path = path;
    this.#checkedAt = at;
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.#lock = `${path}.lock`;
    takeLock(this.#lock);
    try {
      this.#fd = openSync(path, "a", 0o600);
      // Taken before reading, so that a change while reading leads to a new check.
      this.#seen = this.#look();
      this.events = readLog(path);
      this.#size = fstatSync(this.#fd).size;
    } catch (error) {
      unlinkSync(this.#lock);
      throw error;
    }
  }

  /** The event is on disk when this returns. After any failure the log takes nothing more until a restart. */
  append(type: string, at: number, fields: object): LogEvent {
    if (!this.isHealthy(at)) throw new Error("The log is broken. Restart the service.");
    const last = this.events.at(-1);
    const body = { ...fields, seq: (last?.seq ?? 0) + 1, at, type, prev: last?.hash ?? START };
    const event = JSON.parse(JSON.stringify({ ...body, hash: hashOf(body) })) as LogEvent;
    const line = Buffer.from(`${JSON.stringify(event)}\n`);
    this.#broken = true;
    if (writeSync(this.#fd, line) !== line.length) throw new Error("The log line was cut off.");
    this.#size += line.length;
    if (fstatSync(this.#fd).size !== this.#size) throw new Error("Something else wrote to the log.");
    this.#seen = this.#look();
    fsyncSync(this.#fd);
    this.#broken = false;
    this.events.push(event);
    return event;
  }

  /**
   * Reads the file again and holds it against what this process wrote. Damage of any kind,
   * including entries that went missing at the end, breaks the log: nothing more is written,
   * so nothing more is approved or used, until someone fixes it and restarts.
   */
  check(at: number): LogCheck {
    if (this.#damage) return report(this.events.slice(0, this.#damage.entry - 1), this.#damage, at);
    const seen = look(this.path);
    // It may only be out of reach for a moment, so this doesn't stay. Nothing is approved meanwhile.
    if (!seen) return report([], { entry: 1, problem: "can't be read, because the file isn't there" }, at);
    const { events, broken } = scan(this.path);
    let damage = broken;
    const differs = events.findIndex((event, index) => event.hash !== this.events[index]?.hash);
    if (differs !== -1 && (!damage || differs + 1 < damage.entry)) {
      damage = { entry: differs + 1, problem: differs < this.events.length ? "was replaced" : "was added by something else" };
    }
    if (!damage && events.length < this.events.length) damage = { entry: events.length + 1, problem: "is missing" };
    // The same text in another file: what is written from now on would go to the old one and be lost.
    if (!damage && fileOf(seen) !== fileOf(this.#look())) damage = { entry: 1, problem: "is in another file than the one the service writes" };
    if (!damage) {
      this.#seen = seen;
      this.#checkedAt = at;
      return report(this.events, undefined, at);
    }
    this.#broken = true;
    this.#damage = damage;
    return report(this.events.slice(0, damage.entry - 1), damage, at);
  }

  /** The last check, while the file is untouched since and the check is less than a day old. Otherwise a new one. */
  status(at: number): LogCheck {
    return !this.#broken && this.#fresh(at) ? report(this.events, undefined, this.#checkedAt) : this.check(at);
  }

  isHealthy(at: number): boolean {
    return !this.#broken && (this.#fresh(at) || this.check(at).intact);
  }

  #look() {
    return lookAt(fstatSync(this.#fd, { bigint: true }));
  }

  #fresh(at: number): boolean {
    return at - this.#checkedAt < DAY && look(this.path) === this.#seen;
  }

  close() {
    this.#broken = true;
    closeSync(this.#fd);
    unlinkSync(this.#lock);
  }
}

function takeLock(path: string) {
  const mine = JSON.stringify({ pid: process.pid, started: startOf(process.pid) });
  try {
    writeFileSync(path, mine, { flag: "wx", mode: 0o600 });
  } catch (error: any) {
    if (error.code !== "EEXIST") throw error;
    let owner: { pid?: number; started?: string | null } = {};
    try {
      owner = JSON.parse(readFileSync(path, "utf8"));
    } catch {}
    // After a power cut another program can have the old number, but not the old start time.
    if (owner.pid && isRunning(owner.pid) && startOf(owner.pid) === owner.started) throw new Error(`Human Review is already running (process ${owner.pid}).`);
    unlinkSync(path);
    writeFileSync(path, mine, { flag: "wx", mode: 0o600 });
  }
}

/** When a process started, in clock ticks since boot plus the boot's own id. Null where /proc doesn't exist. */
function startOf(pid: number): string | null {
  try {
    const ticks = readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1)!.split(" ")[19];
    return `${readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()}/${ticks}`;
  } catch {
    return null;
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: any) {
    return error.code === "EPERM";
  }
}
