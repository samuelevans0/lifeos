// Real 375x812 Mail check against a running `wrangler dev`. It creates four
// local-only inbound messages, drives the touch UI, and writes the inbox and
// compose screenshots to the OS temp directory unless MAIL_MOBILE_SHOT_DIR is
// supplied.
import puppeteer from "puppeteer";
import { mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { getAuthenticatedCookie } from "./shot.mjs";

const BASE = process.env.BASE_URL || "http://localhost:8787";
const MAIL_INGEST_SECRET = process.env.MAIL_INGEST_SECRET || "dev-mail-ingest-secret";
const PERSONAL_MAIL_DOMAIN = process.env.PERSONAL_MAIL_DOMAIN || "samuelevans.me";
const FIXTURE_LOCAL_PART = process.env.MAIL_FIXTURE_LOCAL_PART || "samuel";
const SHOT_DIR = process.env.MAIL_MOBILE_SHOT_DIR || path.join(tmpdir(), "samuelos-mail-mobile");

async function signIngest(ts, rawBytes) {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest("SHA-256", rawBytes);
  const bodyHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(MAIL_INGEST_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, enc.encode(`${ts}.${bodyHash}`));
  return [...new Uint8Array(signature)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function ingestFixture({ name, address, subject, index }) {
  const messageId = `${Date.now()}-${index}@mobile-verify.test`;
  const raw = new TextEncoder().encode(
    `From: ${name} <${address}>\r\n` +
    `To: ${FIXTURE_LOCAL_PART}@${PERSONAL_MAIL_DOMAIN}\r\n` +
    `Subject: ${subject}\r\n` +
    `Message-ID: <${messageId}>\r\n` +
    "Content-Type: text/plain; charset=utf-8\r\n\r\n" +
    `Mobile Mail visual fixture from ${name}.`,
  );
  const ts = String(Math.floor(Date.now() / 1000));
  const signature = await signIngest(ts, raw);
  const res = await fetch(`${BASE}/ingest/mail`, {
    method: "POST",
    headers: {
      "content-type": "message/rfc822",
      "x-mail-timestamp": ts,
      "x-mail-signature": signature,
      "x-mail-from": address,
      "x-mail-to": `${FIXTURE_LOCAL_PART}@${PERSONAL_MAIL_DOMAIN}`,
    },
    body: raw,
  });
  if (!res.ok) throw new Error(`ingest fixture failed: ${res.status} ${await res.text()}`);
  const result = await res.json();
  if (result.action !== "accept") {
    throw new Error(`fixture rejected: ${result.reason || JSON.stringify(result)}`);
  }
}

let passed = 0;
let failed = 0;
function check(name, condition, detail = "") {
  if (condition) {
    console.log(`  ok  ${name}${detail ? ` (${detail})` : ""}`);
    passed += 1;
  } else {
    console.log(`FAIL  ${name}${detail ? ` (${detail})` : ""}`);
    failed += 1;
  }
}

async function swipeRow(page, rowId, deltaX) {
  const selector = `.ml-thread-row[data-id="${rowId}"] .ml-thread-row-content`;
  const box = await (await page.$(selector))?.boundingBox();
  if (!box) throw new Error(`missing swipe row ${rowId}`);
  const startX = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const touch = await page.touchscreen.touchStart(startX, y);
  const move = (x, nextY) => (touch?.move ? touch.move(x, nextY) : page.touchscreen.touchMove(x, nextY));
  const end = () => (touch?.end ? touch.end() : page.touchscreen.touchEnd());
  for (let step = 1; step <= 8; step += 1) {
    await move(startX + deltaX * (step / 8), y);
  }
  await end();
}

async function main() {
  await mkdir(SHOT_DIR, { recursive: true });
  const runTag = Date.now();
  const fixtures = [
    ["Mara Vale", "mara@mobile-verify.test", `Dinner plan ${runTag}`],
    ["Jun Park", "jun@mobile-verify.test", `Travel details ${runTag}`],
    ["Noah Reed", "noah@mobile-verify.test", `Receipt ready ${runTag}`],
    ["Lina Brooks", "lina@mobile-verify.test", `Saturday update ${runTag}`],
  ];
  for (let index = 0; index < fixtures.length; index += 1) {
    const [name, address, subject] = fixtures[index];
    await ingestFixture({ name, address, subject, index });
  }
  console.log("fixtures ready");

  const cookie = await getAuthenticatedCookie(BASE);
  console.log("signed in");
  const browser = await puppeteer.launch({
    headless: true,
    userDataDir: path.join(SHOT_DIR, "profile"),
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--no-first-run", "--disable-crash-reporter"],
  });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 375, height: 812, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
    await page.setCookie({ name: "sos_session", value: cookie, url: BASE });
    console.log("opening Mail at 375x812");
    await page.goto(`${BASE}/#/mail`, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForSelector(".ml-thread-row-content .ml-thread-avatar", { timeout: 10000 });
    console.log("inbox rendered");
    await page.evaluate(() => document.fonts.ready);

    const inboxState = await page.evaluate(() => {
      const panel = document.querySelector(".ml-panel");
      const head = document.querySelector(".ml-head");
      const fab = document.querySelector(".ml-compose-fab");
      const panelRect = panel.getBoundingClientRect();
      const headRect = head.getBoundingClientRect();
      const fabRect = fab.getBoundingClientRect();
      const avatars = [...document.querySelectorAll(".ml-thread-avatar")];
      const unread = document.querySelector(".ml-thread-row-unread");
      return {
        panel: {
          x: panelRect.x,
          y: panelRect.y,
          width: panelRect.width,
          height: panelRect.height,
          radius: getComputedStyle(panel).borderRadius,
          border: getComputedStyle(panel).borderTopWidth,
        },
        head: { x: headRect.x, y: headRect.y, width: headRect.width, height: headRect.height },
        avatars: avatars.map((avatar) => ({
          text: avatar.textContent,
          color: getComputedStyle(avatar).backgroundColor,
          size: avatar.getBoundingClientRect().width,
        })),
        unread: unread ? {
          senderWeight: parseInt(getComputedStyle(unread.querySelector(".ml-thread-sender")).fontWeight, 10),
          subjectWeight: parseInt(getComputedStyle(unread.querySelector(".ml-thread-subject")).fontWeight, 10),
        } : null,
        fab: {
          text: fab.textContent.trim(),
          right: innerWidth - fabRect.right,
          bottom: innerHeight - fabRect.bottom,
          size: Math.min(fabRect.width, fabRect.height),
        },
        horizontalOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });

    check("Mail is full bleed", inboxState.panel.x === 0 && inboxState.panel.y === 0 && inboxState.panel.width === 375 && inboxState.panel.height === 812,
      `${inboxState.panel.width}x${inboxState.panel.height} at ${inboxState.panel.x},${inboxState.panel.y}`);
    check("the mobile panel has no card edge", inboxState.panel.radius === "0px" && inboxState.panel.border === "0px",
      `radius ${inboxState.panel.radius}, border ${inboxState.panel.border}`);
    check("the app bar spans the viewport", inboxState.head.x === 0 && inboxState.head.width === 375 && inboxState.head.height >= 56,
      `${inboxState.head.width}x${Math.round(inboxState.head.height)}`);
    check("sender avatars render as 44px touch targets", inboxState.avatars.length >= 4 && inboxState.avatars.every((avatar) => avatar.size >= 44),
      `${inboxState.avatars.length} avatars`);
    check("avatar colors are deterministic muted variants", new Set(inboxState.avatars.slice(0, 4).map((avatar) => avatar.color)).size >= 3,
      inboxState.avatars.slice(0, 4).map((avatar) => `${avatar.text}:${avatar.color}`).join(", "));
    check("unread sender and subject are both bold", inboxState.unread?.senderWeight >= 700 && inboxState.unread?.subjectWeight >= 700,
      inboxState.unread ? `${inboxState.unread.senderWeight}/${inboxState.unread.subjectWeight}` : "no unread row");
    check("the compose control is a bottom-right FAB", inboxState.fab.text === "+" && inboxState.fab.size >= 56 && inboxState.fab.right <= 20 && inboxState.fab.bottom <= 20,
      `${Math.round(inboxState.fab.size)}px, ${Math.round(inboxState.fab.right)}px right, ${Math.round(inboxState.fab.bottom)}px bottom`);
    check("the inbox has no horizontal overflow", inboxState.horizontalOverflow === 0, `${inboxState.horizontalOverflow}px`);

    const inboxShot = path.join(SHOT_DIR, "mail-mobile-inbox.png");
    await page.screenshot({ path: inboxShot, fullPage: false });
    console.log(`saved ${inboxShot}`);

    const avatarBox = await (await page.$(".ml-thread-avatar"))?.boundingBox();
    await page.touchscreen.tap(avatarBox.x + avatarBox.width / 2, avatarBox.y + avatarBox.height / 2);
    await page.waitForSelector(".ml-list-toolbar-active");
    const selection = await page.evaluate(() => ({
      count: document.querySelector(".ml-list-bulk-count")?.textContent,
      selectedAvatar: (() => { const a = document.querySelector(".ml-thread-avatar-selected"); return a && a.textContent === "" && getComputedStyle(a, "::before").content !== "none" ? "check" : a?.textContent; })(),
    }));
    check("tapping an avatar enters selection mode", selection.count === "1 selected" && selection.selectedAvatar === "check",
      `${selection.count}, avatar ${selection.selectedAvatar}`);
    await page.touchscreen.tap(avatarBox.x + avatarBox.width / 2, avatarBox.y + avatarBox.height / 2);

    const archiveId = await page.$eval(".ml-thread-row", (row) => row.dataset.id);
    await swipeRow(page, archiveId, 118);
    await page.waitForSelector(`.ml-thread-row[data-id="${archiveId}"].ml-thread-row-swiping-right`);
    check("swiping right reveals Archive instead of acting immediately", true);

    await swipeRow(page, archiveId, -118);
    await page.waitForFunction((id) => {
      const row = document.querySelector(`.ml-thread-row[data-id="${id}"]`);
      return row && !row.classList.contains("ml-thread-row-swiping-left") && !row.classList.contains("ml-thread-row-swiping-right");
    }, { timeout: 10000 }, archiveId);
    check("swiping the revealed row back returns it to center", true);

    await swipeRow(page, archiveId, 118);
    await new Promise((resolve) => setTimeout(resolve, 550));
    await page.click(`.ml-thread-row[data-id="${archiveId}"] .ml-thread-swipe-archive`);
    await page.waitForFunction((id) => !document.querySelector(`.ml-thread-row[data-id="${id}"]`), { timeout: 10000 }, archiveId);
    check("tapping Archive moves the row", true);

    const deleteId = await page.$eval(".ml-thread-row", (row) => row.dataset.id);
    await swipeRow(page, deleteId, -118);
    await page.waitForSelector(`.ml-thread-row[data-id="${deleteId}"].ml-thread-row-swiping-left`);
    await new Promise((resolve) => setTimeout(resolve, 550));
    await page.click(`.ml-thread-row[data-id="${deleteId}"] .ml-thread-swipe-delete`);
    await page.waitForFunction((id) => !document.querySelector(`.ml-thread-row[data-id="${id}"]`), { timeout: 10000 }, deleteId);
    check("tapping Delete removes the row", true);

    await new Promise((resolve) => setTimeout(resolve, 550));
    await page.click(".ml-thread-open");
    await page.waitForSelector(".ml-thread-subject-head:not(:empty)", { timeout: 10000 });
    const threadState = await page.evaluate(() => ({
      headAtTop: Math.round(document.querySelector(".ml-thread-view-head").getBoundingClientRect().top) === 0,
      globalHeadHidden: getComputedStyle(document.querySelector(".ml-head")).display === "none",
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    check("thread view uses its own full-width app bar", threadState.headAtTop && threadState.globalHeadHidden && threadState.overflow === 0);
    await page.click(".ml-btn-back");
    await page.waitForSelector(".ml-compose-fab");

    await page.click(".ml-compose-fab");
    await page.waitForSelector(".ml-compose-form", { timeout: 10000 });
    const composeState = await page.evaluate(() => {
      const title = document.querySelector(".ml-title")?.textContent;
      const controls = [...document.querySelectorAll(".ml-compose input, .ml-compose select, .ml-compose textarea")]
        .filter((control) => !["checkbox", "file"].includes(control.type));
      return {
        title,
        minFont: Math.min(...controls.map((control) => parseFloat(getComputedStyle(control).fontSize))),
        backLabel: document.querySelector(".ml-mobile-nav")?.getAttribute("aria-label"),
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    check("compose is a full-screen mobile view with a back affordance",
      composeState.title === "New message" && composeState.backLabel === "Back to Mail" && composeState.overflow === 0,
      `${composeState.title}, ${composeState.backLabel}, overflow ${composeState.overflow}px`);
    check("compose fields avoid iOS focus zoom", composeState.minFont >= 16, `${composeState.minFont}px minimum`);

    const composeShot = path.join(SHOT_DIR, "mail-mobile-compose.png");
    await page.screenshot({ path: composeShot, fullPage: false });
    console.log(`saved ${composeShot}`);
  } finally {
    await browser.close();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
