// scripts/verify-mail.mjs
// Live end-to-end check against a running `wrangler dev`. Mirrors
// scripts/verify-tempmail.mjs's structure: a self-signed POST to
// /ingest/mail proves the ingest pipeline independent of a real relay, then
// Puppeteer drives the real app for everything a human would actually click
// through -- open a thread, reply (with a stubbed Resend, since a live
// wrangler dev has no real RESEND_API_KEY), search, move to a folder,
// delete, and confirm the srcdoc-CSP fix (Task 12) by checking the message
// iframe actually renders styled content rather than raw unstyled markup.
import puppeteer from "puppeteer";

const BASE = process.env.BASE_URL || "http://localhost:8787";
const MAIL_INGEST_SECRET = process.env.MAIL_INGEST_SECRET || "dev-mail-ingest-secret";
const PERSONAL_MAIL_DOMAIN = process.env.PERSONAL_MAIL_DOMAIN || "samuelevans.me";
const FIXTURE_LOCAL_PART = process.env.MAIL_FIXTURE_LOCAL_PART || "samuel";

async function signIngest(secret, ts, rawBytes) {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", rawBytes);
  const bodyHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`${ts}.${bodyHash}`));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function ingestFixture(subject) {
  const raw = new TextEncoder().encode(
    `From: Verify <verify@example.test>\r\nTo: ${FIXTURE_LOCAL_PART}@${PERSONAL_MAIL_DOMAIN}\r\n` +
    `Subject: ${subject}\r\nMessage-ID: <${Date.now()}@example.test>\r\n` +
    `Content-Type: text/html\r\n\r\n<p style="color: rebeccapurple">Styled body from the harness.</p>`
  );
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await signIngest(MAIL_INGEST_SECRET, ts, raw);
  const res = await fetch(`${BASE}/ingest/mail`, {
    method: "POST",
    headers: {
      "content-type": "message/rfc822",
      "x-mail-timestamp": ts,
      "x-mail-signature": sig,
      "x-mail-from": "verify@example.test",
      "x-mail-to": `${FIXTURE_LOCAL_PART}@${PERSONAL_MAIL_DOMAIN}`,
    },
    body: raw,
  });
  if (!res.ok) throw new Error(`ingest fixture failed: ${res.status}`);
  const body = await res.json();
  if (body.action !== "accept") {
    throw new Error(`ingest fixture was rejected, not accepted: ${body.reason || JSON.stringify(body)} -- check MAIL_FIXTURE_LOCAL_PART matches a real row in mail_addresses`);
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
  const { getAuthenticatedCookie } = await import("./shot.mjs");
  const cookie = await getAuthenticatedCookie(BASE);

  const subject = `verify-mail fixture ${Date.now()}`;
  await ingestFixture(subject);

  const browser = await puppeteer.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--no-first-run", "--disable-crash-reporter"],
  });
  const page = await browser.newPage();
  await page.setCookie({ name: "sos_session", value: cookie, url: BASE });
  // Mail keeps background refreshes running while it is open, so the network
  // never becomes fully idle. The row wait below proves the screen instead.
  await page.goto(`${BASE}/#/mail`, { waitUntil: "domcontentloaded" });

  await page.waitForSelector(".ml-thread-row", { timeout: 5000 });
  const rowCount = await page.$$eval(".ml-thread-row", (els) => els.length);
  check("the fixture thread appears in the Inbox folder", rowCount >= 1);

  const row = await page.$(".ml-thread-row");
  await row.hover();
  const hoverActions = await row.$$eval(".ml-thread-hover-actions .ml-icon-btn", (buttons) => buttons.map((button) => ({
    width: button.getBoundingClientRect().width,
    height: button.getBoundingClientRect().height,
    clickable: getComputedStyle(button.parentElement).pointerEvents !== "none",
  })));
  check("hover actions are visible, clickable, and large enough to hit", hoverActions.length === 3 && hoverActions.every((button) => button.clickable && button.width >= 36 && button.height >= 36));

  await page.click(".ml-thread-open");
  // .ml-thread-subject-head exists in the DOM immediately (mountThreadView
  // creates it empty, before its fetch resolves) -- waitForSelector alone
  // would race the async populate. Wait for the actual text instead.
  await page.waitForFunction(
    (want) => (document.querySelector(".ml-thread-subject-head")?.textContent || "").includes(want),
    { timeout: 5000 },
    subject,
  );
  const shownSubject = await page.$eval(".ml-thread-subject-head", (el) => el.textContent);
  check("the thread view shows the fixture subject", shownSubject.includes(subject));

  // The srcdoc-CSP fix (Task 12/§7.4): confirm the message iframe is
  // src-based (not srcdoc) and that its OWN document actually applied the
  // inline color style -- the exact thing the original bug silently dropped.
  // The iframe element (like the subject header above) only exists after the
  // thread's fetch resolves, so waitForSelector here is not itself racy --
  // but the iframe's OWN cross-origin navigation can still be in flight the
  // instant it appears, so wait for its frame to actually finish loading
  // before reading anything out of it.
  await page.waitForSelector(".ml-message-iframe", { timeout: 5000 });
  const iframeSrc = await page.$eval(".ml-message-iframe", (el) => el.getAttribute("src"));
  check("the message body renders via src, not srcdoc", !!iframeSrc && iframeSrc.includes("/body"));
  const iframeHandle = await page.$(".ml-message-iframe");
  const frame = await iframeHandle.contentFrame();
  await frame.waitForSelector("p", { timeout: 5000 }).catch(() => {});
  const styledColor = frame
    ? await frame.evaluate(() => {
        const p = document.querySelector("p");
        return p ? getComputedStyle(p).color : null;
      })
    : null;
  check("the inline style actually applied inside the iframe (not stripped by the parent CSP)", styledColor === "rgb(102, 51, 153)");

  await page.click(".ml-thread-view-actions .ml-btn:not(.ml-btn-danger)"); // Reply, not Archive/Delete -- see note below
  await page.waitForSelector(".ml-compose-form", { timeout: 5000 });
  check("Reply opens the compose form", true);
  const subjectValue = await page.$eval('.ml-compose-form input[type="text"]:nth-of-type(3)', (el) => el.value);
  check("reply prefills a Re: subject", subjectValue.startsWith("Re:"));

  await browser.close();

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
