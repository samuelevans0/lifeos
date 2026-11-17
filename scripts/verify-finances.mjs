// Drives the Finances app in a real browser against `wrangler dev`:
// adding each holding type, live prices, hide mode surviving a reload,
// the history chart, a failed price service, validation and removal,
// at phone and desktop widths. Live prices come from the real upstream.
import puppeteer from "puppeteer";

const ORIGIN = process.env.SOS_ORIGIN || "http://localhost:8787";
const COOKIE_DOMAIN = new URL(ORIGIN).hostname;
const PASSWORD = process.env.SOS_PASSWORD || "screenshot-password-1234";
const KDF_ITERATIONS = 600000;
const SHOTS = process.env.SOS_SHOTS || "docs/screenshots";

const enc = new TextEncoder();
const toHex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));

async function deriveAuthToken(password, saltHex, iterations) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(saltHex), iterations, hash: "SHA-256" }, base, 256);
  return toHex(new Uint8Array(bits));
}

const headers = { "content-type": "application/json", origin: ORIGIN };

async function auth() {
  const kdfSalt = toHex(randomBytes(16));
  const authToken = await deriveAuthToken(PASSWORD, kdfSalt, KDF_ITERATIONS);
  let res = await fetch(`${ORIGIN}/api/setup`, {
    method: "POST", headers,
    body: JSON.stringify({ authToken, kdfSalt, kdfIterations: KDF_ITERATIONS }),
  });
  if (res.status === 409) {
    const kdf = await (await fetch(`${ORIGIN}/api/kdf`)).json();
    const t = await deriveAuthToken(PASSWORD, kdf.kdfSalt, kdf.kdfIterations);
    res = await fetch(`${ORIGIN}/api/login`, { method: "POST", headers, body: JSON.stringify({ authToken: t }) });
  }
  if (!res.ok) throw new Error(`auth ${res.status}`);
  const [name, value] = res.headers.get("set-cookie").split(";")[0].split("=");
  return { name, value };
}

// Clears earlier finance rows and seeds 40 days of history so the chart has
// something to draw. Tombstones use `now`, never a future stamp.
async function seed(cookie) {
  const cookieHeader = { ...headers, cookie: `${cookie.name}=${cookie.value}` };
  const now = Date.now();
  const existing = await (await fetch(`${ORIGIN}/api/sync?since=0&limit=500`, { headers: cookieHeader })).json();
  const rows = [];
  for (let i = 40; i >= 1; i -= 3) {
    const d = new Date(now - i * 86400000);
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    rows.push({
      id: `finance-snapshot-${date}`, type: "finance_snapshot", updated_at: now, device_id: "verify", deleted: 0,
      body: JSON.stringify({ date, net: 6000 + (40 - i) * 40, liquid: 2500 + (40 - i) * 15 }),
    });
  }
  const keep = new Set(rows.map((r) => r.id));
  const tombstones = (existing.rows || [])
    .filter((r) => r.type.startsWith("finance_") && !r.deleted && !keep.has(r.id))
    .map((r) => ({ id: r.id, type: r.type, updated_at: now, device_id: "verify", deleted: 1, body: "{}" }));
  const res = await fetch(`${ORIGIN}/api/sync`, { method: "POST", headers: cookieHeader, body: JSON.stringify({ rows: [...tombstones, ...rows] }) });
  if (!res.ok) throw new Error(`seed ${res.status}`);
}

let failures = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` -- ${detail}` : ""}`);
  if (!ok) failures += 1;
}

const money = (text) => Number(String(text).replace(/[^0-9.]/g, ""));

async function addHolding(page, kind, values, { liquid = true } = {}) {
  await page.click(".finance-holdings-head .finance-primary");
  await page.click(`.finance-kind-radio[value="${kind}"]`);
  for (const [label, value] of Object.entries(values)) {
    const handle = await page.evaluateHandle((text) => [...document.querySelectorAll(".finance-field")]
      .find((f) => !f.hidden && f.querySelector(".finance-label").textContent === text)
      ?.querySelector("input, select"), label);
    const tag = await handle.evaluate((n) => n?.tagName);
    if (!tag) throw new Error(`no field ${label} for ${kind}`);
    if (tag === "SELECT") await handle.select(value);
    else await handle.type(String(value));
  }
  const checked = await page.$eval(".finance-liquid", (n) => n.checked);
  if (checked !== liquid) await page.click(".finance-liquid");
  await page.click(".finance-form .finance-primary");
}

async function waitForPrices(page) {
  await page.waitForFunction(() => !document.querySelector(".finance-price-status")?.textContent.includes("Updating"), { timeout: 20000 });
}

const cookie = await auth();
await seed(cookie);
const browser = await puppeteer.launch({ headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
await page.setCookie({ ...cookie, domain: COOKIE_DOMAIN, path: "/" });
await page.goto(ORIGIN, { waitUntil: "networkidle0" });
await page.waitForSelector(".dock", { timeout: 15000 });

// Dock tile opens the app.
await page.click('.tile[data-app="finances"]');
await page.waitForSelector(".finance-panel", { timeout: 10000 });
check("dock tile opens Finances", page.url().endsWith("#/finances"));
await page.waitForSelector(".finance-svg", { timeout: 15000 }).catch(() => {});
const scaleText = await page.$eval(".finance-chart", (n) => n.textContent);
check("seeded history draws a chart", !!(await page.$(".finance-svg")), scaleText);
check("an empty app records no $0 day", !scaleText.includes("$0Oct") && !/\$0[A-Z]/.test(scaleText), scaleText);
check("empty holdings message shown", (await page.$eval(".finance-groups", (n) => n.textContent)).includes("Nothing here yet"));

// Validation.
await page.click(".finance-holdings-head .finance-primary");
await page.type(".finance-field:not([hidden]) input", "AAPL");
await page.click(".finance-form .finance-primary");
const err = await page.$eval(".finance-form-error", (n) => n.textContent);
check("missing shares is rejected with a message", err === "Enter the number of shares.", err);
await page.click(".finance-form-actions .finance-button");

await addHolding(page, "stock", { Ticker: "AAPL", Shares: "2" });
await waitForPrices(page);
await addHolding(page, "crypto", { Coin: "btc", Amount: "0.01" });
await waitForPrices(page);
await addHolding(page, "metal", { Metal: "gold", Weight: "1" }, { liquid: false });
await waitForPrices(page);
await addHolding(page, "bank", { Account: "Checking", Balance: "1000" });
await addHolding(page, "cash", { Amount: "40" });
await page.waitForFunction(() => document.querySelectorAll(".finance-row").length === 5, { timeout: 10000 });

const rows = await page.$$eval(".finance-row", (ns) => ns.map((n) => n.textContent));
check("five holdings listed", rows.length === 5, rows.join(" | "));
check("unnamed stock takes the company name", rows[0].startsWith("Apple"), rows[0]);
const priced = await page.$$eval(".finance-row-value", (ns) => ns.map((n) => n.textContent));
check("every holding has a value", priced.every((t) => t !== "—"), priced.join(", "));
const net = money(await page.$eval(".finance-figure:nth-child(1) .finance-figure-value", (n) => n.textContent));
const liquid = money(await page.$eval(".finance-figure:nth-child(2) .finance-figure-value", (n) => n.textContent));
check("net counts everything", net > 1040 + 2 * 50, `net ${net}`);
check("liquid leaves out the gold", liquid < net && liquid > 1040, `liquid ${liquid} net ${net}`);
check("not-liquid tag on the gold", rows.some((t) => t.includes("Gold") && t.includes("Not liquid")));
check("price status names a time", /Prices at/.test(await page.$eval(".finance-price-status", (n) => n.textContent)));

// No sideways scroll at phone width.
const overflow = await page.evaluate(() => {
  const body = document.querySelector(".finance-body");
  return body.scrollWidth - body.clientWidth;
});
check("no horizontal overflow at 390px", overflow <= 0, `${overflow}px`);
await page.screenshot({ path: `${SHOTS}/finances-390.png` });

// Hide mode survives reload and masks quantities.
await page.click(".finance-head-actions .finance-button");
const masked = await page.$eval(".finance-figure-value", (n) => n.textContent);
check("hide masks the total", masked.includes("•") && !/\d/.test(masked), masked);
await page.reload({ waitUntil: "networkidle0" });
await page.waitForSelector(".finance-row", { timeout: 15000 });
const afterReload = await page.$eval(".finance-figure-value", (n) => n.textContent);
check("hidden stays hidden after reload", afterReload.includes("•"), afterReload);
const detailText = await page.$$eval(".finance-row-detail", (ns) => ns.map((n) => n.textContent).join(" "));
check("hidden mode hides quantities", !/\d/.test(detailText), detailText);
check("hidden mode hides the chart scale", (await page.$eval(".finance-scale", (n) => n.textContent)) === "");
await page.screenshot({ path: `${SHOTS}/finances-390-hidden.png` });
await page.click(".finance-head-actions .finance-button");

// Unknown ticker is flagged and left out of the totals.
await addHolding(page, "stock", { Ticker: "ZZQQX", Shares: "5" });
await waitForPrices(page);
await page.waitForFunction(() => document.body.textContent.includes("No price found"), { timeout: 10000 });
const status = await page.$eval(".finance-price-status", (n) => n.textContent);
check("unknown ticker reported", status.includes("1 without a price"), status);

// Remove it, with the confirm step.
const rowsNow = await page.$$(".finance-row");
for (const row of rowsNow) {
  if ((await row.evaluate((n) => n.textContent)).includes("ZZQQX")) { await row.click(); break; }
}
await page.click(".finance-remove");
check("remove asks once more", (await page.$eval(".finance-remove", (n) => n.textContent)) === "Remove for good?");
await page.click(".finance-remove");
await page.waitForFunction(() => document.querySelectorAll(".finance-row").length === 5, { timeout: 5000 });
check("removed holding is gone", true);

// Price service down: last known prices stay, with a message.
await page.setRequestInterception(true);
const blockPrices = (req) => (req.url().includes("/api/prices") ? req.abort() : req.continue());
page.on("request", blockPrices);
await page.click(".finance-text-button");
await page.waitForFunction(() => document.querySelector(".finance-price-status").textContent.includes("Couldn't reach"), { timeout: 10000 });
const netAfterFail = money(await page.$eval(".finance-figure-value", (n) => n.textContent));
check("failed refresh keeps the last totals", Math.abs(netAfterFail - net) < net * 0.05, `${netAfterFail} vs ${net}`);
check("rows marked as last known price", (await page.$$(".finance-tag-warn")).length >= 3);
page.off("request", blockPrices);
await page.setRequestInterception(false);

// Chart range buttons and readout.
await page.click(".finance-range:nth-child(1)");
check("1M range selected", await page.$eval(".finance-range:nth-child(1)", (n) => n.getAttribute("aria-pressed") === "true"));
check("readout shows change", /over 1M/.test(await page.$eval(".finance-readout", (n) => n.textContent)));

// Escape closes.
await page.keyboard.press("Escape");
await page.waitForFunction(() => !document.querySelector(".finance-panel"), { timeout: 5000 });
check("Escape closes Finances", true);

await page.setViewport({ width: 1280, height: 860 });
await page.goto(`${ORIGIN}/#/finances`, { waitUntil: "networkidle0" });
await page.waitForSelector(".finance-row", { timeout: 15000 });
await waitForPrices(page);
await page.screenshot({ path: `${SHOTS}/finances-1280.png` });

check("no page errors", errors.length === 0, errors.join("; "));
await browser.close();
console.log(failures ? `${failures} check(s) failed` : "all checks passed");
process.exit(failures ? 1 : 0);
