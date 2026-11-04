// scripts/verify-tempmail.mjs
// Live end-to-end check against a running `wrangler dev`. Mirrors
// scripts/verify-calendar.mjs's structure: Puppeteer drives the real app,
// with one addition -- a raw fetch() POST to /ingest, signed the same way
// the relay Worker signs it, to prove the ingest pipeline independent of a
// real inbound email (the same technique My Email's hub already documents
// for isolating ingest from delivery).
import puppeteer from "puppeteer";

const BASE = process.env.BASE_URL || "http://localhost:8787";
const INGEST_SECRET = process.env.INGEST_SECRET || "dev-ingest-secret";

async function signIngest(secret, ts, rawBytes) {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", rawBytes);
  const bodyHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`${ts}.${bodyHash}`));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function ingestFixture(localPart) {
  const raw = new TextEncoder().encode(
    `From: Verify <verify@example.test>\r\nSubject: verify-tempmail fixture\r\n\r\nHello from the harness.`
  );
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await signIngest(INGEST_SECRET, ts, raw);
  const res = await fetch(`${BASE}/ingest`, {
    method: "POST",
    headers: {
      "content-type": "message/rfc822",
      "x-mail-timestamp": ts,
      "x-mail-signature": sig,
      "x-mail-from": "verify@example.test",
      "x-mail-to": `${localPart}@374585.xyz`,
    },
    body: raw,
  });
  if (!res.ok) throw new Error(`ingest fixture failed: ${res.status}`);
  const body = await res.json();
  // handleIngest returns 200 OK with {action: "reject", reason: "..."} for
  // a wrong domain, a malformed local part, or a hit on the address cap --
  // res.ok alone is true in every one of those cases too. The likeliest
  // real-world cutover mistake (e.g. MAIL_DOMAIN not set right on the live
  // deployment) produces exactly this silent-reject-as-success shape, so
  // this must fail loudly here rather than letting the rest of the harness
  // fail confusingly later against an address that was never created.
  if (body.action !== "accept") {
    throw new Error(`ingest fixture was rejected, not accepted: ${body.reason || JSON.stringify(body)}`);
  }
  return body;
}

let passed = 0;
let failed = 0;
function check(name, condition) {
  if (condition) { console.log(`  ok  ${name}`); passed++; }
  else { console.log(`FAIL  ${name}`); failed++; }
}

async function main() {
  // Requires an already-authenticated cookie -- reuses the setup/login
  // helper from scripts/shot.mjs rather than reimplementing session auth.
  const { getAuthenticatedCookie } = await import("./shot.mjs");
  const cookie = await getAuthenticatedCookie(BASE);

  const localPart = `verify${Date.now()}`;
  await ingestFixture(localPart);

  const browser = await puppeteer.launch({ headless: "new" });
  const page = await browser.newPage();
  await page.setCookie({ name: "sos_session", value: cookie, url: BASE });
  await page.goto(`${BASE}/#/tempmail`, { waitUntil: "networkidle0" });

  await page.waitForSelector(".tm-addr", { timeout: 5000 });
  const cardCount = await page.$$eval(".tm-addr", (els) => els.length);
  check("the auto-created address from the ingest fixture appears", cardCount >= 1);

  await page.click(".tm-addr");
  await page.waitForSelector(".tm-row", { timeout: 5000 });
  const unreadBefore = await page.$eval(".tm-row", (el) => el.classList.contains("tm-row-unread"));
  check("the fixture message appears unread in the inbox", unreadBefore);

  await page.click(".tm-row");
  await page.waitForSelector(".tm-message-subject", { timeout: 5000 });
  const subject = await page.$eval(".tm-message-subject", (el) => el.textContent);
  check("the message view shows the fixture subject", subject.includes("verify-tempmail fixture"));

  // The fixture is a plain-text message, so the "Plain text" toggle has
  // nothing to toggle away from and hides itself. It is checked through the
  // computed style, not the hidden property: .tm-btn sets display, and an
  // author rule that sets display outranks the browser stylesheet rule that
  // hides an element, which is exactly how this button came to sit there
  // permanently once the buttons here gained a class.
  const toggleHidden = await page.evaluate(() => {
    const b = [...document.querySelectorAll(".tm-message .tm-btn")].find((x) => x.textContent === "Plain text");
    return !b || getComputedStyle(b).display === "none";
  });
  check("the plain-text toggle stays hidden on a message with no HTML half", toggleHidden);

  await page.click(".tm-message .tm-btn-back");
  await page.waitForSelector(".tm-row", { timeout: 5000 });
  // Back triggers an inbox refresh() against the live server (the row is
  // never removed/hidden while the message view is open -- it's only
  // covered by .tm-message's absolute overlay -- so waitForSelector
  // above resolves on the pre-existing, still-stale row and doesn't by
  // itself wait for that refresh's network round trip to land). Poll for
  // the settled state the same bounded way the delete check below already
  // waits for .tm-inbox-pane .tm-note, rather than assuming the refresh is
  // synchronous.
  await page.waitForFunction(
    () => {
      const row = document.querySelector(".tm-row");
      return row && !row.classList.contains("tm-row-unread");
    },
    { timeout: 5000 }
  ).catch(() => {});
  const unreadAfter = await page.$eval(".tm-row", (el) => el.classList.contains("tm-row-unread"));
  check("re-opening the inbox shows the message now read", !unreadAfter);

  await page.click(".tm-row");
  await page.waitForSelector(".tm-message .tm-btn-danger", { timeout: 5000 });
  await page.click(".tm-message .tm-btn-danger"); // arms
  await page.click(".tm-message .tm-btn-danger"); // confirms
  await page.waitForSelector(".tm-inbox-pane .tm-note", { timeout: 5000 }).catch(() => {});
  const rowCountAfterDelete = await page.$$eval(".tm-row", (els) => els.length);
  check("deleting the message removes it from the inbox", rowCountAfterDelete === 0);

  await browser.close();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
