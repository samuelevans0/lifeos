// Synthetic mail only: checks the rendered reader without opening an account.
import { readFile } from "node:fs/promises";
import puppeteer from "puppeteer";
import { mailBodyResponse } from "../src/lib/email-frame.js";

const original = `<!doctype html><html><head><style>
body, table, td { background: white !important; color: black !important; }
.card { background: #fff !important; color: #000 !important; }
</style></head><body style="background:#fff !important;color:#000 !important">
<table width="100%"><tr><td class="card" style="background:#fff !important;color:#000 !important">
<h2>Example message</h2><p>Readable text and <a href="https://example.com">a link</a>.</p>
</td></tr></table></body></html>`;
const source = await mailBodyResponse(original).text();
const css = await readFile(new URL("../public/app.css", import.meta.url), "utf8");
const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox", "--disable-setuid-sandbox"] });

try {
  for (const width of [1280, 375]) {
    const page = await browser.newPage();
    await page.setViewport({ width, height: 800 });
    await page.setContent(`<div class="ml-thread-view"><h2 class="ml-thread-subject-head">Example message</h2><div class="ml-thread-messages"><article class="ml-message ml-message-open"><iframe class="ml-message-iframe" sandbox="allow-scripts"></iframe></article></div></div>`);
    await page.addStyleTag({ content: css });
    await page.$eval("iframe", (iframe, html) => { iframe.srcdoc = html; }, source);
    const frame = await (await page.$("iframe")).contentFrame();
    await frame.waitForSelector(".card");
    const colors = await frame.evaluate(() => {
      const value = (selector, property) => getComputedStyle(document.querySelector(selector))[property];
      return {
        html: value("html", "backgroundColor"), body: value("body", "backgroundColor"),
        card: value(".card", "backgroundColor"), text: value(".card", "color"),
        link: value("a", "color"),
      };
    });
    const outer = await page.$eval(".ml-thread-subject-head", (node) => getComputedStyle(node).backgroundColor);
    if (colors.html !== "rgb(16, 19, 18)" || colors.body !== "rgb(16, 19, 18)"
        || colors.card !== "rgba(0, 0, 0, 0)" || colors.text !== "rgb(214, 219, 210)"
        || colors.link !== "rgb(127, 212, 193)" || outer !== "rgb(16, 19, 18)") {
      throw new Error(`${width}px reader colors: ${JSON.stringify({ ...colors, outer })}`);
    }
    if (process.env.MAIL_DARK_SHOT) await page.screenshot({ path: process.env.MAIL_DARK_SHOT.replace(".png", `-${width}.png`) });
    await page.close();
  }
  console.log("Dark Mail reader: authored white backgrounds overridden at desktop and phone widths");
} finally {
  await browser.close();
}
