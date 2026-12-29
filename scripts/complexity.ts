// How much a first-time visitor has to take in: words, boxes, headings and things to press, as the browser draws them.
// Run it before and after a change to a page: node --test scripts/complexity.ts. It needs Chromium, like the page tests.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { create } from "../examples/local-verifier.ts";
import { openBrowser, skipWithoutBrowser } from "../test/browser.ts";
import { OWNER } from "../test/helpers.ts";
import { service } from "../test/service.ts";

const skip = skipWithoutBrowser;

/** Only what is drawn counts. */
const measure = (selector: string) => `((root) => {
  const drawn = [...root.querySelectorAll("*")].filter((node) => node.checkVisibility());
  return JSON.stringify({
    words: root.innerText.split(/\\s+/).filter(Boolean).length,
    elements: drawn.length,
    headings: drawn.filter((node) => /^H[1-6]$/.test(node.tagName)).length,
    choices: drawn.filter((node) => node.matches("a, button, summary, input, select, textarea")).length,
  });
})(document.querySelector(${JSON.stringify(selector)}))`;

test("the site", { skip }, async (t) => {
  const docs = join(import.meta.dirname, "../docs");
  const types: Record<string, string> = { html: "text/html", js: "text/javascript", css: "text/css", svg: "image/svg+xml", webp: "image/webp", png: "image/png" };
  const server = createServer(({ url }, response) => {
    const name = url === "/" ? "index.html" : url!.slice(1);
    response.writeHead(200, { "Content-Type": types[name.split(".").at(-1)!] ?? "text/plain" }).end(readFileSync(join(docs, name)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const browser = await openBrowser(t, { passkey: false });
  await browser.open(`http://127.0.0.1:${(server.address() as any).port}/`);
  await browser.until(`document.readyState === "complete"`);
  t.diagnostic(`whole page: ${await browser.run(measure("main"))}`);
  t.diagnostic(`How it works: ${await browser.run(measure("section:has(#how-title)"))}`);
});

test("the app, signed in for the first time", { skip }, async (t) => {
  const kit = await service(t, { verifier: (origin) => create({ origin }) });
  const browser = await openBrowser(t);
  await browser.open(`${kit.origin}/enrol`);
  await browser.type("[name=person]", OWNER);
  await browser.type("[name=code]", "DEMO");
  await browser.click("Create passkey");
  await browser.sees("has a passkey now");
  await browser.click("Sign in with passkey");
  await browser.sees("Nothing is waiting");
  const page = async (what: string) => {
    await browser.open("about:blank");
    await browser.open(kit.origin);
    await browser.sees("Nothing is waiting");
    t.diagnostic(`${what}: ${await browser.run(measure("main"))}`);
  };
  for (const id of [...kit.core.apps.keys()]) kit.core.removeApp(OWNER, id, "test");
  await page("no app, no notifications, no request");
  kit.core.addApp(OWNER, { name: "Mailer", kinds: ["message.send"] }, "test");
  await page("an app, no notifications, no request");
  kit.push.subscribe(OWNER, "https://fcm.googleapis.com/fcm/send/a-phone");
  await page("an app and notifications, no request");
  await browser.click("Settings");
  await browser.sees("Kinds of approval");
  t.diagnostic(`Settings: ${await browser.run(measure("main"))}`);
});
