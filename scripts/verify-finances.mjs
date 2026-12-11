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

// The + menu: transactions and bills wait for an account.
await page.click(".finance-plus");
const menuState = await page.$$eval(".finance-add-choice", (ns) => ns.map((n) => n.disabled));
check("+ menu offers three choices, two waiting for an account", menuState.join() === "true,false,true", menuState.join());
await page.screenshot({ path: `${SHOTS}/finances-390-menu.png` });
await page.keyboard.press("Escape");
check("Escape closes the + menu first", await page.$eval(".finance-add-menu", (n) => n.hidden) && !!(await page.$(".finance-panel")));

// Validation.
await openForm(page, "Account or holding");
await page.type(".finance-field:not([hidden]) input", "AAPL");
await page.click(".finance-form .finance-primary");
const err = await page.$eval(".finance-form-error", (n) => n.textContent);
check("missing shares is rejected with a message", err === "Enter the number of shares.", err);
await page.click(".finance-form-actions .finance-button");

await addHolding(page, "stock", { Ticker: "AAPL", Shares: "2", "Total paid": "300" });
await waitForPrices(page);
await addHolding(page, "crypto", { Coin: "btc", Amount: "0.01", Name: "Ledger" });
await waitForPrices(page);
await addHolding(page, "metal", { Metal: "gold", Weight: "1" });
await waitForPrices(page);
await addHolding(page, "bank", { Account: "Checking", Balance: "1000" });
await addHolding(page, "cash", { Amount: "40" });
await page.waitForFunction((sel) => document.querySelectorAll(sel).length === 5, { timeout: 10000 }, holdingRows);

const rows = await page.$$eval(holdingRows, (ns) => ns.map((n) => n.textContent));
check("five holdings listed", rows.length === 5, rows.join(" | "));
check("unnamed stock takes the company name", rows[0].startsWith("Apple"), rows[0]);
const priced = await page.$$eval(".finance-row-value", (ns) => ns.map((n) => n.textContent));
check("every holding has a value", priced.every((t) => t !== "No price"), priced.join(", "));
const net = await figure(page, 1);
const liquid = await figure(page, 2);
const assets = await figure(page, 3);
check("net counts everything", net > 1040 + 2 * 50, `net ${net}`);
check("liquid is bank and cash only", liquid === 1040, `liquid ${liquid}`);
check("assets is everything else", Math.abs(assets - (net - liquid)) < 0.02, `assets ${assets} net ${net}`);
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
const rowsNow = await page.$$(holdingRows);
for (const row of rowsNow) {
  if ((await row.evaluate((n) => n.textContent)).includes("ZZQQX")) { await row.click(); break; }
}
await page.click(".finance-remove");
check("remove asks once more", (await page.$eval(".finance-remove", (n) => n.textContent)) === "Remove for good?");
await page.click(".finance-remove");
await page.waitForFunction((sel) => document.querySelectorAll(sel).length === 5, { timeout: 5000 }, holdingRows);
check("removed holding is gone", true);

// A ticker several coins share asks which one; the choice is what's priced.
await openForm(page, "Account or holding");
await page.click('.finance-form:not([hidden]) .finance-kind-radio[value="crypto"]');
await fill(page, { Coin: "daddy", Amount: "100" });
await page.waitForFunction(() => [...document.querySelectorAll(".finance-form:not([hidden]) .finance-field")]
  .some((f) => !f.hidden && f.textContent.startsWith("Which coin") && f.querySelector("select").options.length > 1), { timeout: 15000 });
const daddyOptions = await page.$$eval(".finance-form:not([hidden]) .finance-field:not([hidden]) select option", (ns) => ns.map((n) => n.value));
check("shared ticker offers each coin", daddyOptions.includes("DADDY31830") && daddyOptions.includes("DADDY"), daddyOptions.join());
await page.evaluate(() => {
  const select = [...document.querySelectorAll(".finance-form:not([hidden]) .finance-field")].find((f) => f.textContent.startsWith("Which coin")).querySelector("select");
  select.value = "DADDY31830";
});
await submit(page);
await waitForPrices(page);
await page.waitForFunction((sel) => [...document.querySelectorAll(sel)].some((n) => n.textContent.startsWith("Daddy Tate")), { timeout: 15000 }, holdingRows);
const daddyRow = await page.$$eval(holdingRows, (ns) => ns.map((n) => n.textContent).find((t) => t.startsWith("Daddy Tate")));
check("chosen coin is priced and shows its plain ticker", /100 DADDY · \$/.test(daddyRow) && !daddyRow.includes("31830"), daddyRow);
for (const row of await page.$$(holdingRows)) {
  if ((await row.evaluate((n) => n.textContent)).startsWith("Daddy Tate")) { await row.click(); break; }
}
await page.waitForFunction(() => [...document.querySelectorAll(".finance-form:not([hidden]) .finance-field:not([hidden]) select")].some((s) => s.value === "DADDY31830"), { timeout: 15000 });
check("editing keeps the chosen coin", true);
await page.click(".finance-remove");
await page.click(".finance-remove");
await page.waitForFunction((sel) => document.querySelectorAll(sel).length === 5, { timeout: 5000 }, holdingRows);

// Coins sharing a name collapse into one wallet row with its total, opening to
// an indented list of the coins.
await addHolding(page, "crypto", { Coin: "eth", Amount: "0.1", Name: "Ledger" });
await waitForPrices(page);
await page.waitForFunction((sel) => document.querySelectorAll(sel).length === 6, { timeout: 10000 }, holdingRows);
await new Promise((r) => setTimeout(r, 500));
await waitForPrices(page);
const walletState = () => page.evaluate(() => {
  const row = document.querySelector(".finance-wallet");
  if (!row) return null;
  const coins = document.getElementById(row.getAttribute("aria-controls"));
  const num = (t) => Number(t.replace(/[^0-9.]/g, ""));
  return {
    name: row.querySelector(".finance-row-name").textContent,
    total: num(row.querySelector(".finance-row-value").textContent),
    expanded: row.getAttribute("aria-expanded"),
    visible: !coins.hidden && coins.getBoundingClientRect().height > 0,
    indent: coins.querySelector(".finance-row").getBoundingClientRect().left - row.getBoundingClientRect().left,
    rows: [...coins.querySelectorAll(".finance-row")].map((n) => ({ text: n.textContent, value: num(n.querySelector(".finance-row-value").textContent) })),
  };
});
const closed = await walletState();
check("wallet shows as one closed row with its total", closed?.name === "Ledger" && closed.expanded === "false" && !closed.visible, JSON.stringify(closed));
check("wallet total adds its coins", closed && closed.rows.length === 2 && Math.abs(closed.total - closed.rows.reduce((s, r) => s + r.value, 0)) < 0.02, JSON.stringify(closed));
await page.click(".finance-wallet");
const opened = await walletState();
check("coins in a wallet show their own names", opened.rows.some((r) => r.text.startsWith("Bitcoin")) && opened.rows.some((r) => r.text.startsWith("Ethereum")), JSON.stringify(opened.rows));
check("wallet opens to its coins, indented", opened.expanded === "true" && opened.visible && opened.indent >= 12
  && opened.rows.some((r) => r.text.includes("0.01 BTC")) && opened.rows.some((r) => r.text.includes("0.1 ETH")), JSON.stringify(opened));
await page.screenshot({ path: `${SHOTS}/finances-390-wallet.png` });
await page.click(".finance-wallet");
check("wallet closes again", (await walletState())?.expanded === "false");
await page.click(".finance-wallet");
// Reordering: a mouse drag moves a coin inside its wallet, a coin past the
// wallet, and a whole section by its heading. Each drop is saved and the
// list is rebuilt from the store, so the order read back is the saved one.
async function drag(page, from, to, position) {
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  const ty = position === "above" ? b.y + 2 : b.y + b.height - 2;
  await page.mouse.move(a.x + a.width / 2, a.y + Math.min(a.height / 2, 20));
  await page.mouse.down();
  for (let i = 1; i <= 12; i += 1) {
    await page.mouse.move(a.x + a.width / 2, a.y + Math.min(a.height / 2, 20) + (ty - a.y - Math.min(a.height / 2, 20)) * (i / 12));
    await new Promise((r) => setTimeout(r, 16));
  }
  await page.mouse.up();
  await new Promise((r) => setTimeout(r, 600));
}
const coinOrder = () => page.$$eval(".finance-wallet-coins .finance-row-name", (ns) => ns.map((n) => n.textContent));
const findRow = async (sel, text) => {
  for (const n of await page.$$(sel)) if ((await n.evaluate((x) => x.textContent)).includes(text)) return n;
  return null;
};
check("reorder hint shown", await page.$eval(".finance-hint", (n) => !n.hidden));
await drag(page, await findRow(".finance-wallet-coins .finance-row", "ETH"), await findRow(".finance-wallet-coins .finance-row", "BTC"), "above");
check("coin moves inside its wallet and stays", (await coinOrder()).join() === "Ethereum,Bitcoin", (await coinOrder()).join());
check("wallet stays open after the drop", (await walletState())?.expanded === "true");
// Touch: a long press lifts the row, then it follows the finger.
{
  const a = await (await findRow(".finance-wallet-coins .finance-row", "BTC")).boundingBox();
  const b = await (await findRow(".finance-wallet-coins .finance-row", "ETH")).boundingBox();
  const sx = a.x + a.width / 2, sy = a.y + a.height / 2, ty = b.y + 2;
  const touch = await page.touchscreen.touchStart(sx, sy);
  const move = (x, y) => (touch?.move ? touch.move(x, y) : page.touchscreen.touchMove(x, y));
  await new Promise((r) => setTimeout(r, 400));
  for (let i = 1; i <= 14; i += 1) { await move(sx, sy + (ty - sy) * (i / 14)); await new Promise((r) => setTimeout(r, 20)); }
  await (touch?.end ? touch.end() : page.touchscreen.touchEnd());
  await new Promise((r) => setTimeout(r, 600));
}
check("TOUCH: long press drags a coin and it stays", (await coinOrder()).join() === "Bitcoin,Ethereum", (await coinOrder()).join());
check("TOUCH: the drag opened nothing", await page.$eval(".finance-form", (n) => n.hidden));
{
  const quick = await (await findRow(".finance-wallet-coins .finance-row", "ETH")).boundingBox();
  const touch = await page.touchscreen.touchStart(quick.x + 40, quick.y + 20);
  const move = (x, y) => (touch?.move ? touch.move(x, y) : page.touchscreen.touchMove(x, y));
  for (let i = 1; i <= 6; i += 1) { await move(quick.x + 40, quick.y + 20 - i * 15); await new Promise((r) => setTimeout(r, 16)); }
  await (touch?.end ? touch.end() : page.touchscreen.touchEnd());
  await new Promise((r) => setTimeout(r, 400));
}
check("TOUCH: a quick swipe scrolls instead of dragging", (await coinOrder()).join() === "Bitcoin,Ethereum", (await coinOrder()).join());
await addHolding(page, "crypto", { Coin: "sol", Amount: "1" });
await waitForPrices(page);
await page.waitForFunction((sel) => document.querySelectorAll(sel).length === 7, { timeout: 10000 }, holdingRows);
await new Promise((r) => setTimeout(r, 500));
await waitForPrices(page);
const cryptoEntries = () => page.$$eval('.finance-group[data-id="crypto"] .finance-entries > [data-id]', (ns) => ns.map((n) => n.dataset.id.startsWith("wallet:") ? "wallet" : n.textContent.slice(0, 6)));
check("new coin lands after the wallet", (await cryptoEntries()).join() === "wallet,Solana", (await cryptoEntries()).join());
await drag(page, await findRow('.finance-group[data-id="crypto"] .finance-entries > .finance-row', "SOL"), await page.$(".finance-wallet"), "above");
check("coin moves above the wallet and stays", (await cryptoEntries()).join() === "Solana,wallet", (await cryptoEntries()).join());
const sections = () => page.$$eval(".finance-groups > .finance-group", (ns) => ns.map((n) => n.dataset.id).join());
const before = await sections();
await page.$eval('.finance-group[data-id="bank"]', (n) => n.scrollIntoView({ block: "center" }));
await drag(page, await page.$('.finance-group[data-id="cash"] .finance-group-head'), await page.$('.finance-group[data-id="bank"] .finance-group-head'), "above");
check("section moves by its heading and stays", (await sections()) === "stock,crypto,metal,cash,bank", `${before} -> ${await sections()}`);
check("dragging opened nothing", await page.$eval(".finance-form", (n) => n.hidden));
await page.$eval('.finance-group[data-id="bank"]', (n) => n.scrollIntoView({ block: "center" }));
await drag(page, await page.$('.finance-group[data-id="bank"] .finance-group-head'), await page.$('.finance-group[data-id="cash"] .finance-group-head'), "above");
check("section moves back", (await sections()) === before, await sections());
await (await findRow(holdingRows, "SOL")).evaluate((n) => n.scrollIntoView({ block: "center" }));
await (await findRow(holdingRows, "SOL")).click();
await page.click(".finance-remove");
await page.click(".finance-remove");
await page.waitForFunction((sel) => document.querySelectorAll(sel).length === 6, { timeout: 5000 }, holdingRows);
check("a click on a row still opens it", true);
await (await findRow(holdingRows, "ETH")).focus();
await page.keyboard.press("Enter");
check("Enter opens a row", await page.$eval(".finance-form", (n) => !n.hidden));
await page.click(".finance-form-actions .finance-button");

for (const row of await page.$$(holdingRows)) {
  if ((await row.evaluate((n) => n.textContent)).includes("ETH")) { await row.click(); break; }
}
check("wallet name kept when editing", (await page.$eval(".finance-form:not([hidden]) #finance-wallets", (n) => n.parentElement.querySelector("input").value)) === "Ledger");
await page.click(".finance-remove");
await page.click(".finance-remove");
await page.waitForFunction((sel) => document.querySelectorAll(sel).length === 5, { timeout: 5000 }, holdingRows);
check("one coin left with the name is a plain row again", !(await page.$(".finance-wallet"))
  && (await page.$$eval(holdingRows, (ns) => ns.some((n) => n.textContent.startsWith("Ledger0.01 BTC")))));

// Transactions.
await addTxn(page, "deposit", { Account: "Checking", Amount: "200", Note: "Paycheck" });
await page.waitForFunction(() => document.querySelector(".finance-figure:nth-child(2) .finance-figure-value").textContent === "$1,240.00", { timeout: 5000 });
check("deposit raises liquid", true);
await addTxn(page, "transfer", { From: "Checking", To: "Cash", Amount: "50" });
await page.waitForFunction(() => document.body.textContent.includes("Checking → Cash"), { timeout: 5000 });
const accountValues = await page.$$eval(holdingRows, (ns) => ns.map((n) => n.textContent));
check("transfer moves money between accounts", accountValues.some((t) => t.includes("Checking") && t.includes("$1,150.00"))
  && accountValues.some((t) => t.startsWith("Cash") && t.includes("$90.00")), accountValues.join(" | "));
check("transfer leaves liquid unchanged", (await figure(page, 2)) === 1240);
await addTxn(page, "withdraw", { Account: "Cash", Amount: "500" });
check("overdraw refused", (await formError(page)) === "That would take Cash below zero.", await formError(page));
await page.keyboard.press("Escape");
await addTxn(page, "buy", { Holding: "Apple Inc.", Shares: "1", "Total paid": "150" });
await page.waitForFunction(() => document.body.textContent.includes("AAPL · 3 shares"), { timeout: 5000 });
check("buy raises the share count", true);
const appleRow = await page.$$eval(holdingRows, (ns) => ns.find((n) => n.textContent.includes("AAPL")).querySelector(".finance-row-gain")?.textContent ?? "");
check("holding shows gain in dollars and percent", /^[+−]\$[\d,]+\.\d\d \([+−]\d+\.\d%\)$/.test(appleRow), appleRow);
const otherGains = await page.$$eval(holdingRows, (ns) => ns.filter((n) => n.querySelector(".finance-row-gain")).length);
check("only holdings with a known cost show a gain", otherGains === 1, String(otherGains));
const assetsGain = await page.$eval(".finance-gain", (n) => n.textContent);
check("overall gain under assets", /^[+−]\$[\d,]+\.\d\d \([+−]\d+\.\d%\) gain$/.test(assetsGain), assetsGain);
const appleValue = money(await page.$$eval(holdingRows, (ns) => ns.find((n) => n.textContent.includes("AAPL")).querySelector(".finance-row-value").textContent));
const appleGain = (appleRow.startsWith("−") ? -1 : 1) * money(appleRow.split(" (")[0]);
check("gain is value less the $450 paid", Math.abs(appleGain - (appleValue - 450)) < 0.02, `${appleGain} vs ${appleValue}`);

// A recurring bill due today, recorded from the due list.
await openForm(page, "Recurring bill");
await fill(page, { Name: "Rent", Amount: "100", "Paid from": "Checking" });
await submit(page);
await page.waitForFunction(() => document.querySelector(".finance-due:not([hidden])")?.textContent.includes("1 bill due"), { timeout: 5000 });
check("due bill shown at the top", true);
await page.click(".finance-due .finance-primary");
await page.waitForFunction(() => document.querySelector(".finance-due").hidden, { timeout: 5000 });
check("recording the bill withdraws it", (await figure(page, 2)) === 1140, String(await figure(page, 2)));
const toggleText = await page.$eval(".finance-bills-toggle", (n) => n.textContent);
check("bills row names the next bill", /^1 recurring bill · next Rent, /.test(toggleText), toggleText);
await page.click(".finance-bills-toggle");
check("bills row opens the bill list", await page.$eval(".finance-bills", (n) => !n.hidden));
const billText = await page.$eval(".finance-bills", (n) => n.textContent);
check("bill moves to its next date", /Monthly · Checking · next/.test(billText), billText);
const txnText = await page.$$eval(".finance-list .finance-row", (ns) => ns.map((n) => n.textContent).join(" | "));
check("transactions listed newest first with notes", txnText.includes("Withdrawal") && txnText.includes("Rent") && txnText.includes("Paycheck"), txnText);
await page.click(".finance-head-actions .finance-button");
const maskedTxns = await page.$$eval(".finance-list .finance-row-value", (ns) => ns.map((n) => n.textContent).join(" "));
check("hide masks transaction and bill amounts", !/\d/.test(maskedTxns), maskedTxns);
const maskedGain = await page.$$eval(".finance-row-gain, .finance-gain", (ns) => ns.map((n) => n.textContent).join(" "));
check("hide keeps only the gain percent", !maskedGain.includes("$") && /%/.test(maskedGain), maskedGain);
await page.click(".finance-head-actions .finance-button");
const overflowAfter = await page.evaluate(() => {
  const panel = document.querySelector(".finance-body");
  return panel.scrollWidth - panel.clientWidth;
});
check("no horizontal overflow with transactions at 390px", overflowAfter <= 0, `${overflowAfter}px`);
await page.evaluate(() => [...document.querySelectorAll(".finance-holdings-head")].at(1).scrollIntoView());
await page.screenshot({ path: `${SHOTS}/finances-390-transactions.png` });

// Price service down: last known prices stay, with a message.
const netBeforeFail = await figure(page, 1);
await page.setRequestInterception(true);
const blockPrices = (req) => (req.url().includes("/api/prices") ? req.abort() : req.continue());
page.on("request", blockPrices);
await page.click(".finance-text-button");
await page.waitForFunction(() => document.querySelector(".finance-price-status").textContent.includes("Couldn't reach"), { timeout: 10000 });
const netAfterFail = money(await page.$eval(".finance-figure-value", (n) => n.textContent));
check("failed refresh keeps the last totals", Math.abs(netAfterFail - netBeforeFail) < 0.02, `${netAfterFail} vs ${netBeforeFail}`);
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
