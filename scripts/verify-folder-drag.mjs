// Real-browser check of the Mail sidebar with fake data: the address opens the
// inbox, the arrow shows folders, and folders reorder by mouse and by touch.
// Usage: PLAYWRIGHT_DIR=<folder with playwright> node scripts/verify-folder-drag.mjs [screenshot folder]
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const { chromium } = createRequire(`${process.env.PLAYWRIGHT_DIR || process.cwd()}/x.js`)("playwright");

const entry = `
import { mountFolderSidebar } from "./client/ui/mail-folders.js";
window.picked = [];
const data = {
  "/api/mail/addresses": { addresses: [{ email: "me@example.com" }] },
  "/api/mail/accounts": { accounts: [{ id: "g1", provider: "gmail", email: "one@example.com", status: "connected" }] },
  "/api/mail/folders": { folders: ["Work", "Bills", "Travel"].map(name => ({ id: name, name })) },
  "/api/tempmail/addresses": { addresses: [] },
};
mountFolderSidebar(document.querySelector("#side"), {
  fetchImpl: async path => Response.json(data[path] || { folders: [] }),
  onSelect: id => picked.push(id), onSelectAccount: (a, f) => picked.push((a.id || a) + ":" + (f?.id || "inbox")),
  onSearch() {}, onSelectAddress() {}, onCreateAddress() {},
});`;
const { outputFiles } = await build({ stdin: { contents: entry, resolveDir: process.cwd() }, bundle: true, write: false, format: "iife" });
const html = `<!doctype html><meta name=viewport content="width=device-width"><style>${readFileSync("public/app.css", "utf8")}</style><body><div class="ml-panel ml-panel-sidebar-open"><div id="side"></div></div>`;

const browser = await chromium.launch();
try {
  for (const touch of [false, true]) {
    const page = await browser.newPage({ viewport: touch ? { width: 390, height: 844 } : { width: 1240, height: 800 }, hasTouch: touch, isMobile: touch });
    await page.route("http://localhost/", route => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto("http://localhost/");
    await page.addScriptTag({ content: outputFiles[0].text });
    const press = locator => touch ? locator.tap() : locator.click();
    const order = () => page.locator(".ml-ordered-folder").allTextContents();
    const personal = page.locator(".ml-account-row").first();
    await personal.filter({ hasText: "me@example.com" }).waitFor();
    await page.evaluate(() => { picked.length = 0; });
    await press(personal);
    assert.deepEqual(await page.evaluate(() => picked), ["samuelos:inbox"]);
    assert.equal(await page.locator(".ml-account-folders").count(), 0);
    await press(page.getByRole("button", { name: /^Personal folders/ }));
    assert.deepEqual(await order(), ["Work", "Bills", "Travel"]);
    assert.equal(await page.getByRole("button", { name: /^Move / }).count(), 0);

    await page.waitForTimeout(400);
    const from = await page.locator(".ml-ordered-folder").nth(2).boundingBox();
    const to = await page.locator(".ml-ordered-folder").nth(0).boundingBox();
    const x = from.x + 40, y0 = from.y + from.height / 2, y1 = to.y + 4;
    const cdp = await page.context().newCDPSession(page);
    const send = (type, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
    if (touch) { await send("touchStart", y0); await page.waitForTimeout(320); }
    else { await page.mouse.move(x, y0); await page.mouse.down(); }
    for (let i = 1; i <= 8; i++) {
      const y = y0 + (y1 - y0) * i / 8;
      if (touch) await send("touchMove", y); else await page.mouse.move(x, y);
      await page.waitForTimeout(20);
    }
    if (process.argv[2]) await page.screenshot({ path: `${process.argv[2]}/folders-${touch ? "phone" : "desktop"}.png` });
    if (touch) await send("touchEnd"); else await page.mouse.up();
    await page.waitForTimeout(250);
    assert.deepEqual(await order(), ["Travel", "Work", "Bills"]);
    assert.equal(await page.evaluate(() => localStorage.getItem("mail.folderOrder")), '["Travel","Work","Bills"]');
    assert.equal(await page.evaluate(() => picked.length), 1, "a drop must not open the folder");
    await press(page.locator(".ml-ordered-folder .ml-folder-row").first());
    assert.equal(await page.evaluate(() => picked.at(-1)), "Travel");
    await page.close();
    console.log(`${touch ? "touch" : "mouse"}: ok`);
  }
} finally { await browser.close(); }
