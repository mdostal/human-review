import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Refusal, invalid } from "./errors.ts";
import { FILES, HEADERS, PAGES, SESSION_LASTS, type Session, readBody, send, setSessionCookie } from "./http.ts";
import type { Passkeys } from "./passkeys.ts";
import { API_VERSION } from "./openapi.ts";
import { line, object, optional } from "./validate.ts";

export type SetupParts = {
  origin: string;
  passkeys: Passkeys;
  /**
   * Called once, after the first passkey is stored. It writes the config and starts the service on the same server, with
   * this person signed in. The setup page is gone after that.
   */
  finished: (owner: string, welcome: Session & { token: string }) => void;
  now?: () => number;
};

/**
 * What the service answers before anybody owns it: the page, and the two steps that make the owner's passkey with the
 * setup code. The code comes from `human-review start` on this computer and is good for 10 minutes. Whoever finishes
 * first with it is the owner. Nothing else answers until then, so no app can file a request yet.
 */
export function setupHandler({ origin, passkeys, finished, now = Date.now }: SetupParts) {
  const host = new URL(origin).host;
  const port = new URL(origin).port;
  let done = false;
  let busy = false;

  const step = object({ name: line(200), code: line(100) });
  const routes: Record<string, (body: any, response: ServerResponse) => unknown> = {
    "GET /api/setup": () => ({ setup: done ? "done" : "needed", passkeys: "built-in" }),
    "GET /api/me": () => ({ person: null, setup: !done }),
    "POST /api/setup/begin": (body) => {
      const { name, code } = nameAnd(step(body, "setup"));
      return passkeys.registerBegin({ person: name, code, origin });
    },
    "POST /api/setup/finish": async (body, response) => {
      const input = object({ name: line(200), code: line(100), registrationId: line(200), label: optional(line(100)), credential: (v) => v as object })(body, "setup");
      const { name } = nameAnd(input);
      // One finish at a time: the code is used up by the first, and the second gets "wrong code".
      if (busy || done) throw new Refusal("set-up-already", "Human Review is set up. Sign in with your passkey.", 409);
      busy = true;
      try {
        await passkeys.registerFinish({ ...input, person: name });
        const token = randomBytes(32).toString("base64url");
        const welcome = { person: name, token, until: now() + SESSION_LASTS, provedAt: now() };
        done = true;
        finished(name, welcome);
        setSessionCookie(response, origin, token, SESSION_LASTS / 1000);
        return { owner: name };
      } finally {
        busy = false;
      }
    },
  };

  async function answer(request: IncomingMessage, response: ServerResponse) {
    const path = request.url ?? "/";
    if (!path.startsWith("/") || path.startsWith("//")) throw invalid("This address isn't valid.");
    const url = new URL(path, origin);
    // A passkey belongs to one host name, so the page opened at 127.0.0.1 moves to localhost.
    if (request.headers.host !== host) {
      if (request.headers.host === `127.0.0.1:${port}` && request.method === "GET" && !url.pathname.startsWith("/api/")) {
        response.writeHead(302, { Location: origin + url.pathname }).end();
        return;
      }
      throw new Refusal("bad-host", `Open ${origin} instead.`, 403);
    }
    if (url.pathname.startsWith("/v1/") || url.pathname === "/health") {
      // The header says this is Human Review, so that start doesn't take another program on the port for it.
      response.setHeader("Human-Review-API", API_VERSION);
      throw new Refusal("not-set-up", `Human Review isn't set up yet. Open ${origin}/setup on this computer.`, 503);
    }
    const name = PAGES.test(url.pathname) ? "/index.html" : url.pathname;
    if (Object.hasOwn(FILES, name) && (request.method === "GET" || request.method === "HEAD")) {
      const [file, type] = FILES[name];
      response.writeHead(200, { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": "no-cache" });
      response.end(request.method === "HEAD" ? undefined : readFileSync(file));
      return;
    }
    const run = routes[`${request.method} ${url.pathname}`];
    if (!run) throw new Refusal("not-set-up", "Human Review isn't set up yet.", 404);
    const writes = request.method !== "GET";
    if (writes && request.headers.origin !== origin) throw new Refusal("bad-origin", "This must come from the page itself.", 403);
    send(response, 200, await run(writes ? await readBody(request) : undefined, response));
  }

  return (request: IncomingMessage, response: ServerResponse) => {
    for (const [name, value] of Object.entries(HEADERS)) response.setHeader(name, value);
    answer(request, response).catch((error) => {
      if (response.headersSent) return response.destroy();
      if (error instanceof Refusal) return send(response, error.status, { error: { code: error.code, message: error.message } });
      console.error(error);
      send(response, 500, { error: { code: "internal", message: "Something went wrong here. Try again." } });
    });
  };
}

/** The owner's name as people will see it. */
function nameAnd<T extends { name: string }>(input: T): T {
  const name = input.name.trim();
  if (!name) throw invalid("Type your name.");
  return { ...input, name };
}
