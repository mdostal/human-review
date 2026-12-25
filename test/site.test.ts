// The demo on the public site must follow the same rules as the service.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { openBrowser, skipWithoutBrowser } from "./browser.ts";

test("the demo on the site sends only what was approved, and only once", { skip: skipWithoutBrowser }, async (t) => {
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
  const last = () => browser.run(`document.querySelector("#log li:last-child").textContent`);
  const send = async () => { await browser.click("Send as agent"); return last(); };

  assert.match(await send(), /Nobody has approved/);
  await browser.click("Approve");
  await browser.type("#draft", "Hi Priya, 50% off today!");
  assert.match(await send(), /isn't the text/);
  await browser.type("#draft", await browser.run(`document.querySelector("#asked").textContent`));
  assert.match(await send(), /^✓ Sent/);
  assert.match(await send(), /Not sent again/);

  await browser.click("Start again");
  await browser.click("Approve");
  await browser.click("Priya writes back");
  assert.match(await send(), /wrote back/);
  await browser.click("Start again");
  await browser.click("Refuse");
  assert.match(await send(), /said no/);
  assert.deepEqual(browser.errors, []);
});
