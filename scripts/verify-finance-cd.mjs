// Drives the illiquid flag, APY field and CDs in a real browser against
// `wrangler dev` at phone width, then takes desktop and phone screenshots.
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

// Fills the open form by field label; selects match an option's value or text.
async function fill(page, values) {
  for (const [label, value] of Object.entries(values)) {
    const handle = await page.evaluateHandle((text) => [...document.querySelectorAll(".finance-form:not([hidden]) .finance-field")]
      .find((f) => !f.hidden && f.querySelector(".finance-label").textContent === text)
      ?.querySelector("input, select"), label);
    const tag = await handle.evaluate((n) => n?.tagName);
    if (!tag) throw new Error(`no field ${label}`);
    if (tag === "SELECT") {
      await handle.evaluate((n, v) => {
        n.value = [...n.options].find((o) => o.value === v || o.text.startsWith(v)).value;
        n.dispatchEvent(new Event("change", { bubbles: true }));
      }, String(value));
    } else {
      await handle.evaluate((n) => { n.value = ""; });
      await handle.type(String(value));
    }
  }
}

// Opens a form through the + menu.
async function openForm(page, choice) {
  await page.click(".finance-plus");
  await page.evaluate((c) => [...document.querySelectorAll(".finance-add-choice")]
    .find((b) => b.querySelector(".finance-row-name").textContent === c).click(), choice);
}
// Waits for the save to finish: the form closes, or it shows an error.
async function submit(page) {
  await page.click(".finance-form:not([hidden]) .finance-primary");
  await page.waitForFunction(() => {
    const open = document.querySelector(".finance-form:not([hidden])");
    return !open || open.querySelector(".finance-form-error").textContent;
  }, { timeout: 10000 });
}
const formError = (page) => page.$eval(".finance-form:not([hidden]) .finance-form-error", (n) => n.textContent);
const figure = async (page, n) => money(await page.$eval(`.finance-figure:nth-child(${n}) .finance-figure-value`, (x) => x.textContent));

async function addHolding(page, kind, values) {
  await openForm(page, "Account or holding");
  await page.click(`.finance-form:not([hidden]) .finance-kind-radio[value="${kind}"]`);
  await fill(page, values);
  await submit(page);
}

async function addTxn(page, kind, values) {
  await openForm(page, "Transaction");
  await page.click(`.finance-form:not([hidden]) .finance-kind-radio[value="${kind}"]`);
  await fill(page, values);
  await submit(page);
}

const holdingRows = ".finance-groups .finance-row:not(.finance-wallet)";

async function waitForPrices(page) {
  await page.waitForFunction(() => !document.querySelector(".finance-price-status")?.textContent.includes("Updating"), { timeout: 20000 });
}

const cookie = await auth();
await seed(cookie);
const browser = await puppeteer.launch({ headless: true });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
await page.setCookie({ ...cookie, domain: COOKIE_DOMAIN, path: "/" });
await page.goto(`${ORIGIN}/#/finances`, { waitUntil: "networkidle0" });
await page.waitForSelector(".finance-panel", { timeout: 15000 });
const rowText = (name) => page.evaluate((n) => [...document.querySelectorAll(".finance-row")].filter((x) => x.textContent.includes(n))[0]?.textContent ?? "", name);
const clickRow = (name) => page.evaluate((n) => [...document.querySelectorAll(".finance-row")].filter((r) => r.querySelector(".finance-row-name")?.textContent === n)[0].click(), name);
const openErr = async () => (await page.$(".finance-form:not([hidden])")) ? formError(page) : "";

await addHolding(page, "bank", { Account: "Checking", Balance: "1000" });
await addHolding(page, "bank", { Account: "HSA", Balance: "500" });
check("plain banks saved", !(await page.$(".finance-form:not([hidden])")), await openErr());
await clickRow("HSA");
await page.waitForSelector(".finance-form:not([hidden])");
await page.click(".finance-form:not([hidden]) .finance-check input");
await fill(page, { "APY %": "4" });
await page.screenshot({ path: `${SHOTS}/finances-cd-390-bank-form.png` });
await submit(page);
check("illiquid edit saved", !(await page.$(".finance-form:not([hidden])")), await openErr());
const hsa = await rowText("HSA");
check("HSA row shows Illiquid and APY", hsa.includes("Illiquid") && hsa.includes("4% APY"), hsa);
check("net 1500, liquid 1000, assets 0", (await figure(page, 1)) === 1500 && (await figure(page, 2)) === 1000 && (await figure(page, 3)) === 0,
  `${await figure(page, 1)} ${await figure(page, 2)} ${await figure(page, 3)}`);

await openForm(page, "Account or holding");
await page.click('.finance-form:not([hidden]) .finance-kind-radio[value="cd"]');
await page.screenshot({ path: `${SHOTS}/finances-cd-390-cd-form.png`, fullPage: true });
await fill(page, { Name: "Ally 12-month", "Starting value": "2000", "Rate (APY %)": "5", "Pays into": "Checking" });
await page.$$eval('.finance-form:not([hidden]) input[type="date"]', (ns) => { ns[0].value = "2026-01-01"; ns[1].value = "2027-06-01"; });
await submit(page);
check("CD saved", !(await page.$(".finance-form:not([hidden])")), await openErr());
const cdRow = await rowText("Ally");
check("CD row shows rate and maturity", /5% APY/.test(cdRow) && /matures Jun 1, 2027/.test(cdRow), cdRow);
const assets = await figure(page, 3);
check("CD grown above start, counted in assets", assets > 2000 && assets < 2200, String(assets));

await clickRow("Ally 12-month");
await page.waitForSelector(".finance-form:not([hidden])");
check("CD edit hides Add transaction", await page.$$eval(".finance-form:not([hidden]) .finance-form-actions button", (bs) => bs.filter((b) => b.textContent === "Add transaction")[0].hidden));
await fill(page, { "Current value": "2500" });
await submit(page);
check("typed current value sticks", (await figure(page, 3)) === 2500, String(await figure(page, 3)));

await clickRow("Checking");
await page.waitForSelector(".finance-form:not([hidden])");
await page.click(".finance-form:not([hidden]) .finance-remove");
await page.click(".finance-form:not([hidden]) .finance-remove");
await new Promise((r) => setTimeout(r, 500));
const err = await openErr();
check("removing the CD's account is refused", err.includes("A CD pays into"), err);
await page.keyboard.press("Escape");
await page.screenshot({ path: `${SHOTS}/finances-cd-390.png`, fullPage: true });
await page.setViewport({ width: 1280, height: 900 });
await page.goto(`${ORIGIN}/#/finances`, { waitUntil: "networkidle0" });
await page.waitForSelector(".finance-row", { timeout: 15000 });
await waitForPrices(page);
await page.screenshot({ path: `${SHOTS}/finances-cd-1280.png` });
check("no page errors", !errors.length, errors.join("; "));
await browser.close();
console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
