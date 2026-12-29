import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { pathToFileURL } from "node:url";
import { Refusal } from "./errors.ts";
import { Passkeys } from "./passkeys.ts";

/**
 * Proves that a person approved one exact payload hash. Human Review's own check (src/passkeys.ts) is the default. To
 * use Portunus or something else, point `verifier.command` at a program or `verifier.module` at a file that exports
 * `create(options)`. `origin` is the address the page is open at; a program may ignore it.
 */
export type Verifier = {
  /** The `type` the page puts in each proof. */
  proofType: string;
  registerBegin(input: { person: string; code: string; origin?: string }): Promise<{ registrationId: string; publicKey: object }>;
  registerFinish(input: { person: string; code: string; registrationId: string; label?: string; credential: object }): Promise<{ registered: true }>;
  challenge(input: { payloadHash: string; person: string; origin?: string }): Promise<{ challengeId: string; publicKey: object }>;
  /** Resolves only when the proof is good and the device checked the person. Rejects in every other case. */
  verify(input: { payloadHash: string; person: string; proof: Record<string, unknown> }): Promise<void>;
  /** Only the built-in check: a one-time code for a new passkey. The service asks for an approval before it calls this. */
  invite?(person: string, origin?: string): string;
  /** Only the built-in check: the passkeys, without their keys. */
  list?(person?: string): { id: string; person: string; origin: string; label: string; createdAt: number }[];
};
export type VerifierConfig = {
  command?: string[];
  env?: Record<string, string>;
  proofType?: string;
  timeoutSeconds?: number;
  module?: string;
  options?: unknown;
};

/** Without a command or a module, Human Review checks passkeys itself, with its files in `home`. */
export async function loadVerifier(config: VerifierConfig, builtIn?: { home: string; origins: string[] }): Promise<Verifier> {
  if (!config.module && !config.command && builtIn) return new Passkeys(builtIn);
  if (!config.module) return commandVerifier(config);
  if (!isAbsolute(config.module)) throw new Error("verifier.module must be an absolute path.");
  const { create } = await import(pathToFileURL(config.module).href);
  const verifier = await create(config.options);
  for (const name of ["registerBegin", "registerFinish", "challenge", "verify"]) {
    if (typeof verifier?.[name] !== "function") throw new Error(`verifier.module: ${name} is missing.`);
  }
  if (typeof verifier.proofType !== "string") throw new Error("verifier.module: proofType is missing.");
  return verifier;
}

/** Runs a program with the arguments and JSON of `portunus passkey` (see docs/passkeys.md in Portunus). */
export function commandVerifier(config: VerifierConfig): Verifier {
  const { command, env = {}, proofType = "portunus-passkey", timeoutSeconds = 10 } = config;
  if (!command?.length || !isAbsolute(command[0])) {
    throw new Error("verifier.command must start with an absolute path, such as /home/you/.local/bin/portunus.");
  }
  const run = async (args: string[], input?: object) => {
    const { code, answer } = await runJson([...command, ...args], env, timeoutSeconds, input);
    if (code !== 0 || !answer || answer.error) {
      const reason = String(answer?.error ?? answer?.reason ?? "verifier-failed").slice(0, 60);
      throw new Refusal("proof-refused", reason === "bad_enrolment_code" ? "This code is wrong or too old. Get a new one." : `The passkey check said no: ${reason}.`, 422);
    }
    return answer;
  };
  return {
    proofType,
    registerBegin: ({ person, code }) => run(["register-begin"], { person, code }),
    registerFinish: (input) => run(["register-finish"], input),
    challenge: ({ payloadHash, person }) => run(["challenge", "--payload-hash", payloadHash, `--person=${person}`]),
    async verify({ payloadHash, person, proof }) {
      const answer = await run(["verify", "--json"], { format: "votum.verify/1", payloadHash, person, proof });
      const good = answer.verified === true && answer.userVerified === true && answer.payloadHash === payloadHash && answer.person === person;
      if (!good) throw new Refusal("proof-refused", "The passkey check gave an answer that doesn't fit.", 422);
    },
  };
}

/**
 * Checks a proof that a channel brings: that a person proved who they are for one exact payload hash, without a
 * passkey on the page. See guide/channels.md. Without one, every answer has to be given on the page.
 */
export type ProofVerifier = {
  /** Resolves only when the proof is good for exactly this payload hash and person. Rejects in every other case. */
  verify(input: { payloadHash: string; person: string; channel: string; proof: Record<string, unknown> }): Promise<{ method: string; checkedBy: string }>;
};

const METHOD = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const proofAnswer = (answer: any): { method: string; checkedBy: string } => {
  const { method, checkedBy } = answer ?? {};
  if (typeof method !== "string" || !METHOD.test(method) || method.length > 40 || typeof checkedBy !== "string" || !/^[\w.-]{1,60}$/.test(checkedBy)) {
    throw new Refusal("proof-refused", "The proof check gave an answer that doesn't fit.", 422);
  }
  return { method, checkedBy };
};

export async function loadProofVerifier(config: VerifierConfig): Promise<ProofVerifier> {
  if (!config.module) return commandProofVerifier(config);
  if (!isAbsolute(config.module)) throw new Error("proofs.module must be an absolute path.");
  const { create } = await import(pathToFileURL(config.module).href);
  const verifier = await create(config.options);
  if (typeof verifier?.verify !== "function") throw new Error("proofs.module: verify is missing.");
  return moduleProofVerifier(verifier);
}

/** What `proofs.module` made, checked the same way as a command. */
export function moduleProofVerifier(verifier: { verify(input: Parameters<ProofVerifier["verify"]>[0]): Promise<unknown> }): ProofVerifier {
  return {
    async verify(input) {
      // Any failure but "unavailable" is a no, without its message: it might hold what the person entered.
      const answer = await verifier.verify(input).catch((error) => { throw error?.code === "unavailable" ? notChecked() : new Refusal("proof-refused", "The proof check said no.", 422); });
      return proofAnswer(answer);
    },
  };
}

/** Runs `<command> verify --json`. The proof goes on standard input, never in an argument. */
export function commandProofVerifier(config: VerifierConfig): ProofVerifier {
  const { command, env = {}, timeoutSeconds = 10 } = config;
  if (!command?.length || !isAbsolute(command[0])) throw new Error("proofs.command must start with an absolute path.");
  return {
    async verify({ payloadHash, person, channel, proof }) {
      const { code, answer } = await runJson([...command, "verify", "--json"], env, timeoutSeconds, { format: "human-review.proof-verify/1", payloadHash, person, channel, proof });
      const good = code === 0 && answer?.verified === true && !answer.error && answer.payloadHash === payloadHash && answer.person === person;
      if (answer?.verified === false && answer.reason === "unavailable") throw notChecked();
      // The reason is a short word from the program. It never echoes the proof.
      if (!good) throw new Refusal("proof-refused", `The proof check said no: ${String(answer?.reason ?? answer?.error ?? "no").replace(/[^\w-]/g, "").slice(0, 40) || "no"}.`, 422);
      return proofAnswer(answer);
    },
  };
}

/** Only for a check that certainly didn't look at the proof. A program that just ends may mean no, so that counts as a failed proof. */
const notChecked = () => new Refusal("verifier-unavailable", "The check can't run. Nothing was approved.", 503, { checked: false });

const MAX_OUTPUT = 64 * 1024;

/**
 * Runs a program and reads one JSON answer from it. Rejects with `verifier-unavailable`: `extra.checked` is false only when it
 * didn't start at all, so that nothing reached it.
 */
export function runJson(command: string[], env: Record<string, string>, timeoutSeconds: number, input?: object, maxOutput = MAX_OUTPUT): Promise<{ code: number | null; answer: any }> {
  return new Promise((resolve, reject) => {
    const failed = () => reject(new Refusal("verifier-unavailable", "The check can't run. Nothing was approved.", 503));
    // The service's own environment is not passed on, because it could point the program at other keys.
    const child = spawn(command[0], command.slice(1), {
      cwd: "/", detached: true, stdio: ["pipe", "pipe", "ignore"],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: "C.UTF-8", ...env },
    });
    const kill = () => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {}
    };
    const timer = setTimeout(() => { kill(); failed(); }, timeoutSeconds * 1000);
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      output += chunk;
      if (output.length > maxOutput) { kill(); failed(); }
    });
    child.stdin.on("error", () => {});
    child.on("error", () => { clearTimeout(timer); reject(notChecked()); });
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        resolve({ code, answer: JSON.parse(output) });
      } catch {
        failed();
      }
    });
    child.stdin.end(input ? JSON.stringify(input) : "");
  });
}
