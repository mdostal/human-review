import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { invalid } from "./errors.ts";

/** The push services of the browsers. Anything else could make this server call an address of someone's choice. */
const SERVICES = [/^fcm\.googleapis\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/];
const MAX_DEVICES_PER_PERSON = 10;

type State = { privateKey: string; publicKey: string; devices: { person: string; endpoint: string }[] };
export type Send = (url: string, init: { method: string; headers: Record<string, string> }) => Promise<{ status: number }>;

/** Web Push without a payload: the phone only learns that something is waiting. */
export class Push {
  #path: string;
  #state: State;
  #contact: string;
  #send: Send;

  constructor(home: string, contact: string, send: Send = (url, init) => fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) })) {
    this.#path = join(home, "push.json");
    this.#contact = contact;
    this.#send = send;
    this.#state = existsSync(this.#path) ? JSON.parse(readFileSync(this.#path, "utf8")) : { ...newKeys(), devices: [] };
    this.#save();
  }

  get publicKey() {
    return this.#state.publicKey;
  }

  has(person: string) {
    return this.#state.devices.some((device) => device.person === person);
  }

  subscribe(person: string, endpoint: unknown) {
    const url = typeof endpoint === "string" && endpoint.length < 2000 && URL.canParse(endpoint) ? new URL(endpoint) : null;
    if (url?.protocol !== "https:" || url.port || !SERVICES.some((service) => service.test(url.hostname))) {
      throw invalid("This is not the address of a known push service.");
    }
    const others = this.#state.devices.filter((device) => device.endpoint !== url.href);
    // Refuse the newest instead of dropping the oldest: nobody may push out the phone that already works.
    if (others.filter((device) => device.person === person).length >= MAX_DEVICES_PER_PERSON) throw invalid("Too many devices are registered for you.");
    this.#state.devices = [...others, { person, endpoint: url.href }];
    this.#save();
  }

  /** Never throws: a push that fails doesn't change what was decided. Returns how many were delivered. */
  async notify(people: string[]): Promise<number> {
    const devices = this.#state.devices.filter((device) => people.includes(device.person));
    const statuses = await Promise.all(devices.map(async ({ endpoint }) => {
      try {
        const { status } = await this.#send(endpoint, {
          method: "POST",
          headers: { TTL: "86400", Urgency: "high", "Content-Length": "0", Authorization: this.#authorization(endpoint) },
        });
        if (status === 404 || status === 410) {
          this.#state.devices = this.#state.devices.filter((device) => device.endpoint !== endpoint);
          this.#save();
        } else if (status >= 300) {
          console.error(`push: ${new URL(endpoint).hostname} answered ${status}`);
        }
        return status;
      } catch (error: any) {
        console.error(`push: ${new URL(endpoint).hostname} failed: ${error.message}`);
        return 0;
      }
    }));
    return statuses.filter((status) => status >= 200 && status < 300).length;
  }

  #authorization(endpoint: string) {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const claims = { aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60, sub: this.#contact };
    const unsigned = `${part({ typ: "JWT", alg: "ES256" })}.${part(claims)}`;
    const key = createPrivateKey(this.#state.privateKey);
    const signature = sign("sha256", Buffer.from(unsigned), { key, dsaEncoding: "ieee-p1363" }).toString("base64url");
    return `vapid t=${unsigned}.${signature}, k=${this.publicKey}`;
  }

  #save() {
    writeFileSync(`${this.#path}.new`, JSON.stringify(this.#state), { mode: 0o600 });
    renameSync(`${this.#path}.new`, this.#path);
  }
}

function newKeys() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x, y } = publicKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(x!, "base64url"), Buffer.from(y!, "base64url")]);
  return { privateKey: privateKey.export({ type: "pkcs8", format: "pem" }) as string, publicKey: point.toString("base64url") };
}
