// Real-browser phone check of Mail with fake data: a finger swipe closes the
// sidebar, and neither loading nor an empty inbox writes text in the top left.
// Only the first check needs static placeholders. Known empty lists stay centred.
// Usage: PLAYWRIGHT_DIR=<folder with playwright> node scripts/verify-mail-sidebar.mjs [screenshot folder]
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const { chromium } = createRequire(`${process.env.PLAYWRIGHT_DIR || process.cwd()}/x.js`)("playwright");
const entry = `
import * as mail from "./client/ui/mail.js";
window.incoming = [];
const data = {
  "/api/mail/addresses": { addresses: [{ email: "me@example.com" }] },
  "/api/mail/accounts": { accounts: [{ id: "g1", provider: "gmail", email: "g@example.com" }] },
  "/api/tempmail/addresses": { addresses: [] },
};
window.fetch = async path => {
  const url = String(path);
  if (url.startsWith("/api/mail/threads")) { await new Promise(r => setTimeout(r, 700)); return Response.json({ threads: [] }); }
  if (url.includes("/inbox")) { await new Promise(r => setTimeout(r, 700)); return Response.json({ threads: window.incoming }); }
  if (url.includes("/folders?browse")) { await new Promise(r => setTimeout(r, 700)); return Response.json({ folders: [{ id: "x", name: "Receipts" }] }); }
  return Response.json(data[url] || { folders: [] });
};
mail.MOUNT(document.body, { fetchImpl: (...a) => window.fetch(...a) });`;
const mount = readFileSync("client/ui/mail.js", "utf8").match(/export function (mount\w+)/)[1];
const { outputFiles } = await build({ stdin: { contents: entry.replace("MOUNT", mount), resolveDir: process.cwd() }, bundle: true, write: false, format: "iife" });
const html = `<!doctype html><meta name=viewport content="width=device-width"><style>${readFileSync("public/app.css", "utf8")}</style><body></body>`;

const browser = await chromium.launch();
try {
  for (const [phone, reducedMotion] of [[true, "reduce"], [true, "no-preference"], [false, "no-preference"]]) {
    const page = await browser.newPage({ reducedMotion, viewport: phone ? { width: 390, height: 844 } : { width: 1240, height: 800 }, hasTouch: phone, isMobile: phone });
    page.on("pageerror", error => { throw error; });
    await page.route("http://localhost/", route => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto("http://localhost/");
    await page.addScriptTag({ content: outputFiles[0].text });
    const status = page.locator(".ml-connected-list > .ml-note");
    const centred = async () => {
      const box = await status.boundingBox(), pane = await page.locator(".ml-connected-list").boundingBox();
      assert.equal(await status.textContent(), "No email yet");
      assert.ok(Math.abs(box.x + box.width / 2 - pane.x - pane.width / 2) < 2, "centred across");
      assert.ok(box.y > pane.y + pane.height * 0.35, "not at the top");
      assert.equal(await status.evaluate(el => getComputedStyle(el).textAlign), "center");
    };
    await status.waitFor({ state: "attached" });
    assert.equal(await status.textContent(), "", "loading says nothing");
    const waiting = page.locator(".ml-connected-list > .ml-waiting");
    const waits = async () => {
      const box = await waiting.boundingBox(), pane = await page.locator(".ml-connected-list").boundingBox();
      assert.ok(box && box.height > pane.height * 0.6, "placeholder rows fill the list");
      assert.equal(await waiting.evaluate(el => getComputedStyle(el).animationName), "none");
      assert.equal(await waiting.innerText(), "", "without text");
    };
    await waits();
    if (process.argv[2]) await page.screenshot({ path: `${process.argv[2]}/waiting-${phone ? "phone" : "desktop"}.png` });
    await page.waitForTimeout(1100);
    await centred();
    assert.equal(await waiting.isVisible(), false);
    if (process.argv[2]) await page.screenshot({ path: `${process.argv[2]}/empty-${phone ? "phone" : "desktop"}.png` });
    // A background refresh must not move it to the top left.
    await page.evaluate(() => { window.dispatchEvent(new Event("focus")); });
    await page.waitForTimeout(200);
    await centred();
    // Folders arrive under the account without a "Loading folders" line.
    if (phone) { await page.getByRole("button", { name: "Open folders" }).tap(); await page.waitForTimeout(400); }
    await page.getByRole("button", { name: "Gmail folders, g@example.com" }).click();
    await page.waitForTimeout(100);
    assert.doesNotMatch(await page.locator(".ml-sidebar").innerText(), /loading/i);
    await page.getByRole("button", { name: "Receipts" }).waitFor();
    // All inboxes already confirmed that this account was empty.
    await page.locator(".ml-account-row", { hasText: "g@example.com" }).click();
    await page.waitForTimeout(100);
    await centred();
    assert.equal(await waiting.isVisible(), false);
    await page.waitForTimeout(900);
    await centred();
    if (phone) {
      const nav = page.getByRole("button", { name: "Open folders" });
      const panel = page.locator(".ml-panel");
      const isOpen = () => panel.evaluate(el => el.classList.contains("ml-panel-sidebar-open"));
      const cdp = await page.context().newCDPSession(page);
      const swipe = async (points, step, shot) => {
        for (const [i, [x, y]] of points.entries()) {
          await cdp.send("Input.dispatchTouchEvent", { type: i ? "touchMove" : "touchStart", touchPoints: [{ x, y }] });
          await page.waitForTimeout(step);
        }
        if (shot) await page.screenshot({ path: shot });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.waitForTimeout(450);
      };
      const line = (x0, y0, x1, y1) => Array.from({ length: 9 }, (_, i) => [x0 + (x1 - x0) * i / 8, y0 + (y1 - y0) * i / 8]);
      const open = async () => { await nav.tap(); await page.waitForTimeout(400); assert.equal(await isOpen(), true); };
      const drawer = page.locator(".ml-sidebar");
      const tapAndCheckMotion = async () => {
        await nav.tap();
        await page.waitForFunction(() => {
          const { x, right } = document.querySelector(".ml-sidebar").getBoundingClientRect();
          const opacity = Number(getComputedStyle(document.querySelector(".ml-sidebar-scrim")).opacity);
          return x < 0 && right > 0 && opacity > 0 && opacity < 1;
        }, null, { timeout: 1000 });
      };
      await tapAndCheckMotion();
      await page.waitForFunction(() => document.querySelector(".ml-sidebar").getBoundingClientRect().x === 0);
      await tapAndCheckMotion();
      await drawer.waitFor({ state: "hidden", timeout: 1000 });
      await nav.press("Enter");
      await page.waitForTimeout(100);
      await nav.press("Enter");
      await nav.press("Enter");
      await page.waitForTimeout(350);
      assert.equal(Math.round((await drawer.boundingBox()).x), 0);
      await tapAndCheckMotion();
      await drawer.waitFor({ state: "hidden", timeout: 1000 });
      await open();
      await swipe(line(200, 300, 150, 300), 40);
      assert.equal(await isOpen(), true, "a short slow swipe slides back");
      assert.equal(await page.locator(".ml-sidebar").evaluate(el => el.style.translate), "");
      await swipe(line(200, 300, 190, 500), 20);
      assert.equal(await isOpen(), true, "scrolling does not close it");
      await swipe(line(260, 300, 90, 310), 30, process.argv[2] && `${process.argv[2]}/swipe.png`);
      assert.equal(await isOpen(), false, "a long swipe closes it");
      await open();
      await swipe([[220, 300], [190, 300], [150, 300]], 10);
      assert.equal(await isOpen(), false, "a flick closes it");
      await open();
      await swipe(line(360, 300, 180, 300), 20);
      assert.equal(await isOpen(), false, "a swipe starting beside it closes it");
      await open();
      const box = await page.locator(".ml-sidebar").boundingBox();
      assert.equal(Math.round(box.x), 0);
    }
    await page.getByRole("button", {name:"All inboxes",exact:true}).click();
    await centred();
    assert.equal(await waiting.isVisible(), false);
    if (!phone) {
      await page.locator(".ml-refresh").click();
      assert.equal(await page.locator(".ml-refresh svg").evaluate(el => getComputedStyle(el).animationName), "none");
    }
    await page.evaluate(() => { window.incoming = [{id:"new", subject:"Just arrived", sender:"Alex", lastMessageAt:123}]; });
    await page.getByText("Just arrived",{exact:true}).waitFor({timeout:3500});
    assert.equal(await status.textContent(), "");
    await page.close();
    console.log(`${phone ? "phone" : "desktop"} (${reducedMotion}): ok`);
  }
} finally { await browser.close(); }
