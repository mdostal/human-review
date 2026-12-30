import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

/**
 * Human Review starts when the person logs in, so that agents never find it gone. `start` turns this on and says so in
 * one line; `human-review login off` turns it off and leaves a note, so that the next `start` doesn't turn it on again.
 * Each system has its own place for this, and none of them needs administrator rights.
 */
export type Login = { platform?: NodeJS.Platform; home: string; user?: string; env?: NodeJS.ProcessEnv };

const LABEL = "io.github.mdostal.human-review";
const OFF = "login-off";

/** Where the entry goes on this system. */
export function loginFile({ platform = process.platform, user = homedir(), env = process.env }: Login): string {
  // For tests, and for a person who keeps it somewhere else.
  if (env.HUMAN_REVIEW_LOGIN_FILE) return env.HUMAN_REVIEW_LOGIN_FILE;
  if (platform === "darwin") return join(user, "Library", "LaunchAgents", `${LABEL}.plist`);
  if (platform === "win32") return join(env.APPDATA ?? join(user, "AppData", "Roaming"), "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "human-review.cmd");
  return join(env.XDG_CONFIG_HOME || join(user, ".config"), "autostart", "human-review.desktop");
}

/**
 * The node to run. A version manager or Homebrew puts each version in its own folder, which goes away with the next
 * update; the name on the PATH stays, so it is used when it leads to this same node.
 */
export function nodePath(env: NodeJS.ProcessEnv = process.env): string {
  const self = realpathSync(process.execPath);
  for (const folder of (env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const name of process.platform === "win32" ? ["node.exe"] : ["node"]) {
      const candidate = join(folder, name);
      try {
        if (realpathSync(candidate) === self) return candidate;
      } catch {}
    }
  }
  return process.execPath;
}

const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** A desktop entry quotes each argument. A backslash is read twice, once for the file and once for the quotes. */
const desktop = (text: string) => `"${text.replace(/\\/g, "\\\\\\\\").replace(/["`$]/g, (c) => `\\${c}`).replace(/%/g, "%%")}"`;

/** What the entry says: run `serve` on this port with these files. */
export function loginEntry({ platform = process.platform, home }: Login, port: number, node = nodePath(), cli = join(import.meta.dirname, "cli.ts")): string {
  const args = [node, cli, "serve", "--port", String(port)];
  if (platform === "darwin") {
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((arg) => `    <string>${xml(arg)}</string>`).join("\n")}
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>HUMAN_REVIEW_HOME</key><string>${xml(home)}</string></dict>
  <key>WorkingDirectory</key><string>${xml(home)}</string>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${xml(join(home, "service.log"))}</string>
  <key>StandardErrorPath</key><string>${xml(join(home, "service.log"))}</string>
</dict>
</plist>
`;
  }
  if (platform === "win32") {
    // A path with " or % can't be written safely in a .cmd file; Windows doesn't allow " in names anyway.
    if (args.concat(home).some((arg) => /["%\r\n]/.test(arg))) throw new Error("A path has \" or % in it, so Human Review can't start at login. Start it with human-review start.");
    return `@echo off\r\nset "HUMAN_REVIEW_HOME=${home}"\r\nstart "Human Review" /min ${args.map((arg) => `"${arg}"`).join(" ")}\r\n`;
  }
  return `[Desktop Entry]
Type=Application
Name=Human Review
Comment=Holds what agents want to do until you approve it
Exec=env ${desktop(`HUMAN_REVIEW_HOME=${home}`)} ${args.map(desktop).join(" ")}
Terminal=false
X-GNOME-Autostart-enabled=true
`;
}

/** Turns starting at login on, unless the person turned it off. Returns where it wrote, or null. */
export function loginOn(login: Login, port: number, { force = false } = {}): string | null {
  if (!force && existsSync(join(login.home, OFF))) return null;
  const file = loginFile(login);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, loginEntry(login, port), { mode: 0o644 });
  rmSync(join(login.home, OFF), { force: true });
  return file;
}

export function loginOff(login: Login): string {
  const file = loginFile(login);
  rmSync(file, { force: true });
  mkdirSync(login.home, { recursive: true, mode: 0o700 });
  writeFileSync(join(login.home, OFF), "Turned off with human-review login off. human-review login on turns it on again.\n", { mode: 0o600 });
  return file;
}
