import { execFile } from "node:child_process";
import { lookup } from "node:dns/promises";
import { existsSync } from "node:fs";
import { BlockList, isIP } from "node:net";

/**
 * Who can open the page at the configured address. The service itself listens only on 127.0.0.1; this looks at
 * what stands in front of it, by the address's name. See guide/devices.md.
 */
export type Reach = {
  who: "this-computer" | "tailnet" | "network" | "public" | "unknown";
  /** What the name points at, as this computer sees it. */
  addresses: string[];
  /** Why it is public, or why nobody knows. */
  problem?: string;
};
export type ReachTools = {
  lookup?: (host: string) => Promise<string[]>;
  /** Whether Tailscale Funnel shares this host and port with the internet. `undefined` when Tailscale can't say. */
  funnel?: (hostPort: string) => Promise<boolean | undefined>;
};

const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8);
loopback.addAddress("::1", "ipv6");
const tailnet = new BlockList();
tailnet.addSubnet("100.64.0.0", 10);
tailnet.addSubnet("fd7a:115c:a1e0::", 48, "ipv6");
const private_ = new BlockList();
for (const [net, bits] of [["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["169.254.0.0", 16]] as const) private_.addSubnet(net, bits);
private_.addSubnet("fc00::", 7, "ipv6");
private_.addSubnet("fe80::", 10, "ipv6");

const kindOf = (address: string) => {
  const type = isIP(address) === 6 ? "ipv6" : "ipv4";
  if (loopback.check(address, type)) return "loopback";
  if (tailnet.check(address, type)) return "tailnet";
  if (private_.check(address, type)) return "private";
  return "public";
};

export async function reachOf(origin: string, tools: ReachTools = {}): Promise<Reach> {
  const url = new URL(origin);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost") return { who: "this-computer", addresses: [] };
  let addresses: string[];
  try {
    addresses = isIP(host) ? [host] : await (tools.lookup ?? lookupAll)(host);
  } catch {
    return { who: "unknown", addresses: [], problem: `This computer can't look up ${host}.` };
  }
  const kinds = addresses.map(kindOf);
  if (kinds.length && kinds.every((kind) => kind === "loopback")) return { who: "this-computer", addresses };
  if (host.endsWith(".ts.net")) {
    const port = url.port || "443";
    const funnel = await (tools.funnel ?? funnelOn)(`${host}:${port}`).catch(() => undefined);
    if (funnel) return { who: "public", addresses, problem: "Tailscale Funnel is on for this address, so anyone on the internet can open the page." };
    return { who: "tailnet", addresses, ...funnel === undefined && { problem: "Tailscale didn't say whether Funnel is on. Run tailscale funnel status to check." } };
  }
  const open = addresses.filter((_, index) => kinds[index] === "public");
  if (open.length) return { who: "public", addresses, problem: `${host} points at ${open.join(", ")}, which is on the internet. Anyone may be able to open the page, unless a firewall stops them.` };
  if (kinds.includes("tailnet")) return { who: "tailnet", addresses };
  return { who: "network", addresses };
}

const lookupAll = async (host: string) => (await lookup(host, { all: true })).map(({ address }) => address);

const TAILSCALE = ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/bin/tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale"];
let asked: { at: number; status: Promise<any> } | undefined;

/** Asks the Tailscale on this computer, at most once a minute. */
function funnelOn(hostPort: string): Promise<boolean | undefined> {
  const binary = TAILSCALE.find((path) => existsSync(path));
  if (!binary) return Promise.resolve(undefined);
  if (!asked || asked.at < Date.now() - 60_000) {
    asked = {
      at: Date.now(),
      status: new Promise((resolve) => {
        execFile(binary, ["funnel", "status", "--json"], { timeout: 3000, env: {} }, (error, stdout) => {
          try {
            resolve(error ? undefined : JSON.parse(stdout));
          } catch {
            resolve(undefined);
          }
        });
      }),
    };
  }
  return asked.status.then((status) => status ? status.AllowFunnel?.[hostPort] === true : undefined);
}
