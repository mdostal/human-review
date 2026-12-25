import { closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import { hashOf } from "./canonical.ts";

export type LogEvent = { seq: number; at: number; type: string; prev: string; hash: string; [field: string]: any };

const NEWLINE = 10;
const START = "0".repeat(64);

/** Checks the chain and returns the events. Throws on any damage: a log that can't be trusted approves nothing. */
export function readLog(path: string): LogEvent[] {
  if (!existsSync(path)) return [];
  const data = readFileSync(path);
  if (data.length === 0) return [];
  if (data.at(-1) !== NEWLINE) throw new Error(`${path}: the last line is cut off.`);
  let prev = START;
  const events: LogEvent[] = [];
  // Line by line, because one string can't hold a very large log.
  for (let start = 0; start < data.length;) {
    const end = data.indexOf(NEWLINE, start);
    const index = events.length;
    let event: LogEvent;
    try {
      event = JSON.parse(data.toString("utf8", start, end));
    } catch {
      throw new Error(`${path}: line ${index + 1} can't be read.`);
    }
    const { hash, ...rest } = event;
    if (event.seq !== index + 1 || event.prev !== prev || hashOf(rest) !== hash) {
      throw new Error(`${path}: line ${index + 1} was changed.`);
    }
    prev = hash;
    events.push(event);
    start = end + 1;
  }
  return events;
}

/** The append-only log. One process owns it at a time. */
export class Log {
  readonly events: LogEvent[];
  #fd: number;
  #size: number;
  #lock: string;
  #broken = false;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.#lock = `${path}.lock`;
    takeLock(this.#lock);
    try {
      this.events = readLog(path);
      this.#fd = openSync(path, "a", 0o600);
      this.#size = fstatSync(this.#fd).size;
    } catch (error) {
      unlinkSync(this.#lock);
      throw error;
    }
  }

  /** The event is on disk when this returns. After any failure the log takes nothing more until a restart. */
  append(type: string, at: number, fields: object): LogEvent {
    if (this.#broken) throw new Error("The log is broken. Restart the service.");
    const last = this.events.at(-1);
    const body = { ...fields, seq: (last?.seq ?? 0) + 1, at, type, prev: last?.hash ?? START };
    const event = JSON.parse(JSON.stringify({ ...body, hash: hashOf(body) })) as LogEvent;
    const line = Buffer.from(`${JSON.stringify(event)}\n`);
    this.#broken = true;
    if (fstatSync(this.#fd).size !== this.#size) throw new Error("Something else wrote to the log.");
    if (writeSync(this.#fd, line) !== line.length) throw new Error("The log line was cut off.");
    fsyncSync(this.#fd);
    this.#size += line.length;
    this.#broken = false;
    this.events.push(event);
    return event;
  }

  get healthy(): boolean {
    return !this.#broken && fstatSync(this.#fd).size === this.#size;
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
