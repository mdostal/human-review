import { randomInt } from "node:crypto";
import { createServer } from "node:net";
import type { TestContext } from "node:test";
import { create } from "../examples/local-verifier.ts";
import { Refusal } from "../src/errors.ts";
import { Engine } from "../src/engine.ts";
import { createService } from "../src/http.ts";
import { Log } from "../src/log.ts";
import { Mailer, type Send as SendMail } from "../src/mail.ts";
import { Push, type Send } from "../src/push.ts";
import type { SignedInPresses } from "../src/signedin.ts";
import type { ProofVerifier, Verifier } from "../src/verifier.ts";
import type { Portunus } from "../src/portunus.ts";
import type { Votum } from "../src/votum.ts";
import { OWNER, SAM, tempDir } from "./helpers.ts";

export const KINDS = ["message.send", "pull-request.merge", "portunus.password", "portunus.password.dev"];

/** Says yes to the proof { ok: payload hash }. It lets the HTTP tests see exactly what was signed. */
export const fakeVerifier = (): Verifier & { seen: string[] } => {
  const seen: string[] = [];
  return {
    proofType: "fake", seen,
    registerBegin: async () => ({ registrationId: "r", publicKey: {} }),
    registerFinish: async () => ({ registered: true }),
    challenge: async ({ payloadHash }) => { seen.push(payloadHash); return { challengeId: "c", publicKey: { payloadHash } }; },
    verify: async ({ payloadHash, person, proof }) => {
      if (proof.ok !== payloadHash || proof.person !== person) throw new Refusal("proof-refused", "no", 422);
    },
  };
};

/** Below the ports a system gives out by itself, so that nothing else takes it before the service listens. */
export async function freePort(): Promise<number> {
  const port = randomInt(20_000, 32_000);
  const free = await new Promise<boolean>((resolve) => {
    const probe = createServer().once("error", () => resolve(false)).listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
  return free ? port : freePort();
}

export async function service(t: TestContext, over: { verifier?: (origin: string) => Verifier; votum?: Votum; portunus?: Portunus; send?: Send; proofs?: ProofVerifier; now?: () => number; kinds?: string[]; proofCheckLasts?: number; press?: boolean; httpsOnly?: boolean; mail?: SendMail; presses?: SignedInPresses } = {}) {
  const dir = tempDir(t);
  const port = await freePort();
  const origin = `http://localhost:${port}`;
  const log = new Log(`${dir}/log.jsonl`);
  const core = new Engine(log, OWNER, over.now);
  // The tests from before one press was a choice ask for the passkey everywhere. `press` keeps the first settings as they are.
  const kinds = over.press ? core.settings.kinds : Object.fromEntries(Object.entries(core.settings.kinds).map(([kind, { answer, ...rule }]) => [kind, rule]));
  core.changeSettings(OWNER, { ...core.settings, people: [OWNER, SAM], kinds }, "test");
  const { token } = core.addApp(OWNER, { name: "Mailer", kinds: [...KINDS, ...over.kinds ?? []] }, "test");
  const pushed: string[] = [];
  const push = new Push(dir, "mailto:olive@example.com", over.send ?? (async (url) => { pushed.push(url); return { status: 201 }; }));
  const verifier = over.verifier?.(origin) ?? fakeVerifier();
  const mailer = over.mail && new Mailer({ core, origin, send: over.mail, retrySeconds: [], now: over.now, pressWithoutHttps: over.press && !over.httpsOnly, config: {
    from: "review@example.com", to: { [OWNER]: "olive@example.com", [SAM]: "sam@example.com" }, sender: { type: "command", command: ["/usr/sbin/sendmail", "-t"] }, waitSeconds: 3600,
  } });
  const server = createService({ core, verifier, push, mailer, votum: over.votum, portunus: over.portunus, proofs: over.proofs, origin, now: over.now, proofCheckLasts: over.proofCheckLasts, pressWithoutHttps: over.press && !over.httpsOnly, presses: over.presses });
  await new Promise<void>((resolve) => { server.listen(port, "127.0.0.1", resolve); });
  t.after(async () => { mailer?.stop(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); log.close(); });

  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await fetch(origin + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(body !== undefined && { "Content-Type": "application/json" }), ...headers },
    });
    const text = await response.text();
    return { status: response.status, headers: response.headers, body: text.startsWith("{") ? JSON.parse(text) : text };
  };
  const app = (method: string, path: string, body?: unknown) => call(method, path, body, { Authorization: `Bearer ${token}` });
  /** Signs in with the fake verifier and returns a caller with the cookie. */
  const signIn = async (person = OWNER) => {
    const page = { Origin: origin };
    const begun = await call("POST", "/api/sign-in/begin", { person }, page);
    const done = await call("POST", "/api/sign-in/finish", { person, nonce: begun.body.nonce, proof: { ok: begun.body.publicKey.payloadHash, person } }, page);
    const cookie = done.headers.get("set-cookie")!.split(";")[0];
    const asked = (method: string, path: string, body?: unknown) => call(method, path, body, { ...page, Cookie: cookie });
    const proofFor = async (path: string, body: object) => {
      const { body: challenge } = await asked("POST", path, body);
      return { nonce: challenge.nonce, proof: { ok: challenge.publicKey?.payloadHash, person } };
    };
    /** For a file, which isn't JSON. */
    const raw = (path: string) => fetch(origin + path, { headers: { ...page, Cookie: cookie } });
    return { call: asked, proofFor, raw, cookie };
  };
  return { origin, port, core, token, call, app, signIn, verifier, pushed, push, dir, mailer: mailer! };
}
