// Local UI check with provider responses stubbed. Never contacts Google or
// Microsoft and never sends mail. Requires a disposable local D1 session in
// CONNECTED_MAIL_TEST_COOKIE; see docs/DEPLOY.md for the run command.
import puppeteer from "puppeteer";

const base = process.env.BASE_URL || "http://localhost:8787";
const cookie = process.env.CONNECTED_MAIL_TEST_COOKIE;
if (!cookie) throw new Error("CONNECTED_MAIL_TEST_COOKIE is required");

const browser = await puppeteer.launch({
  headless: true,
  args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-gpu", "--disable-dev-shm-usage"],
});
let sent = null;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800 });
  await page.setCookie({ name: "sos_session", value: cookie, url: base });
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    const url = new URL(request.url());
    const json = (body) => request.respond({
      status: 200, contentType: "application/json", body: JSON.stringify(body),
    });
    if (url.pathname === "/api/mail/accounts" && request.method() === "GET") {
      return json({ accounts: [{ id: "g1", provider: "gmail", email: "sam@gmail.com", status: "connected" }], available: { gmail: true, outlook: false } });
    }
    if (url.pathname === "/api/mail/accounts/g1/inbox") {
      return json({ threads: [{ id: "t1", accountId: "g1", accountEmail: "sam@gmail.com", sender: "Alex", subject: "Connected mail test", lastMessageAt: 1789992000, unreadCount: 1, messageCount: 1 }], nextCursor: null });
    }
    if (url.pathname === "/api/mail/accounts/g1/thread") {
      return json({ thread: { id: "t1", subject: "Connected mail test" }, messages: [{
        id: "m1", direction: "in", fromAddr: "alex@example.com", fromName: "Alex",
        to: "sam@gmail.com", subject: "Connected mail test", textBody: "The older message body is visible.",
        createdAt: 1789992000, read: false, hasHtml: false, attachments: [],
      }] });
    }
    if (url.pathname === "/api/mail/accounts/g1/send" && request.method() === "POST") {
      sent = JSON.parse(request.postData());
      return json({ ok: true, status: "submitted" });
    }
    request.continue();
  });

  await page.goto(`${base}/#/mail`, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => [...document.querySelectorAll(".ml-account-list button")]
    .some((button) => button.textContent.includes("sam@gmail.com")));
  await page.evaluate(() => [...document.querySelectorAll(".ml-account-list button")]
    .find((button) => button.textContent.includes("sam@gmail.com")).click());
  await page.waitForSelector(".ml-connected-row");
  await page.click(".ml-connected-row");
  await page.waitForSelector(".ml-message-plain");
  const visibleBody = await page.$eval(".ml-message-plain", (node) => node.textContent);
  if (!visibleBody.includes("older message body")) throw new Error("connected conversation body did not render");
  await page.click(".ml-btn-back");
  await page.click(".ml-head .ml-btn-primary");
  await page.waitForFunction(() => document.querySelector(".ml-compose select")?.value === "connected:g1");
  await page.type('.ml-compose input[placeholder^="To"]', "friend@example.com");
  await page.type('.ml-compose input[placeholder="Subject"]', "Hello");
  await page.type(".ml-compose textarea", "Sent through Gmail.");
  await page.click('.ml-compose button[type="submit"]');
  try {
    await page.waitForFunction(() => document.querySelector(".ml-compose")?.hidden, { timeout: 5000 });
  } catch {
    const state = await page.evaluate(() => ({
      error: document.querySelector(".ml-compose .ml-note-bad")?.textContent,
      from: document.querySelector(".ml-compose select")?.value,
      to: document.querySelector('.ml-compose input[placeholder^="To"]')?.value,
    }));
    throw new Error(`connected compose did not close: ${JSON.stringify({ ...state, sent })}`);
  }
  if (sent?.to?.[0] !== "friend@example.com" || sent.text !== "Sent through Gmail.") {
    throw new Error("compose did not use the selected connected account");
  }
  console.log("Connected Mail UI: account view, conversation, and provider compose passed");
} finally {
  await browser.close();
}
