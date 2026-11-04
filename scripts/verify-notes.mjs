// Drives the real Notes app in a real browser. Every control is used and its
// resulting state is read back; rendering alone is never considered a pass.
// Usage: node scripts/verify-notes.mjs (with wrangler dev on port 8787)

import puppeteer from "puppeteer";

const ORIGIN = process.env.SOS_ORIGIN || "http://localhost:8787";
const COOKIE_DOMAIN = new URL(ORIGIN).hostname;
const PASSWORD = process.env.SOS_PASSWORD || "screenshot-password-1234";
const KDF_ITERATIONS = 600000;
const enc = new TextEncoder();
const toHex = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
const randomBytes = (count) => crypto.getRandomValues(new Uint8Array(count));
const headers = { "content-type": "application/json", origin: ORIGIN };

async function deriveAuthToken(password, saltHex, iterations) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: enc.encode(saltHex), iterations, hash: "SHA-256" }, base, 256);
  return toHex(new Uint8Array(bits));
}

async function auth() {
  const kdfSalt = toHex(randomBytes(16));
  const authToken = await deriveAuthToken(PASSWORD, kdfSalt, KDF_ITERATIONS);
  let res = await fetch(`${ORIGIN}/api/setup`, {
    method: "POST", headers,
    body: JSON.stringify({ authToken, kdfSalt, kdfIterations: KDF_ITERATIONS }),
  });
  if (res.status === 409) {
    const kdf = await (await fetch(`${ORIGIN}/api/kdf`)).json();
    const token = await deriveAuthToken(PASSWORD, kdf.kdfSalt, kdf.kdfIterations);
    res = await fetch(`${ORIGIN}/api/login`, {
      method: "POST", headers, body: JSON.stringify({ authToken: token }),
    });
  }
  if (!res.ok) throw new Error(`auth ${res.status}`);
  const [name, value] = res.headers.get("set-cookie").split(";")[0].split("=");
  return { name, value };
}

// The browser profile is new for each run, but the local D1 database is
// shared across runs. Tombstone only prior notes so the first assertion owns
// its fixture without disturbing the rest of the local app data.
async function seed(cookie) {
  const authenticatedHeaders = { ...headers, cookie: `${cookie.name}=${cookie.value}` };
  const existing = await (await fetch(`${ORIGIN}/api/sync?since=0&limit=500`, {
    headers: authenticatedHeaders,
  })).json();
  const now = Date.now();
  const rows = (existing.rows || [])
    .filter((row) => row.type === "note" && !row.deleted)
    .map((row) => ({
      id: row.id, type: "note", updated_at: now + 10000,
      device_id: "verify-notes", deleted: 1, body: "{}",
    }));
  if (!rows.length) return;
  const res = await fetch(`${ORIGIN}/api/sync`, {
    method: "POST", headers: authenticatedHeaders, body: JSON.stringify({ rows }),
  });
  if (!res.ok) throw new Error(`seed ${res.status}: ${await res.text()}`);
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const cardTexts = (page) => page.$$eval(".notes-card", (nodes) => nodes.map((node) => node.textContent));

// A short note leaves most of the editor as blank, clickable space. This is
// the ordinary way of entering a note, so the regression harness must not
// only click an existing line: that misses the controlled-editor handoff.
async function activateFromBlankSpace(page) {
  const point = await page.$eval(".note-body", (node) => {
    const rect = node.getBoundingClientRect();
    return { x: rect.left + 16, y: rect.bottom - 16 };
  });
  await page.mouse.click(point.x, point.y);
}

async function openNotes(page) {
  // SamuelOS starts background sync requests after boot. Waiting for global
  // network idleness can therefore time out even though Notes is ready.
  await page.goto(`${ORIGIN}/#/notes`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForSelector(".notes-layout-grid", { timeout: 10000 });
}

async function createRenderedNote(page, title) {
  await page.click(".notes-card-new");
  await page.waitForSelector(".notes-layout-editor", { timeout: 10000 });
  await page.type(".note-title-input", title);
  await activateFromBlankSpace(page);
  await page.keyboard.type("# Heading");
  await page.keyboard.press("Enter");
  await page.keyboard.type("- First item");
  await page.keyboard.press("Enter");
  await page.keyboard.type("**bold** text");
  // Make a fourth, blank line active. The three meaningful lines are now all
  // rendered, which lets this check exercise heading and inline rendering at
  // once while preserving the editor's focused-line-is-raw contract.
  await page.keyboard.press("Enter");
  await page.click(".note-body .note-line:last-child");
  await pause(700);
}

async function main() {
  const cookie = await auth();
  await seed(cookie);
  const browser = await puppeteer.launch({ headless: true });
  const results = [];
  const check = (name, pass, detail = "") => {
    results.push({ name, pass, detail });
    console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? ` -- ${detail}` : ""}`);
  };

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.setCookie({ ...cookie, domain: COOKIE_DOMAIN, path: "/" });

    await openNotes(page);
    check("1. grid begins with only the new-note tile", JSON.stringify(await cardTexts(page)) === JSON.stringify(["+ New note"]));

    await page.click(".notes-card-new");
    await page.waitForSelector(".notes-layout-editor", { timeout: 10000 });
    const sidebarTitles = await page.$$eval(".notes-sidebar-item-title", (nodes) => nodes.map((node) => node.textContent));
    check("2. new note opens editor and sidebar entry", sidebarTitles.length === 1 && sidebarTitles[0] === "Untitled");

    await page.type(".note-title-input", "Test note");
    await activateFromBlankSpace(page);
    await page.evaluate((text) => {
      const clipboard = new DataTransfer();
      clipboard.setData("text/plain", text);
      document.querySelector(".note-body").dispatchEvent(new ClipboardEvent("paste", {
        bubbles: true, cancelable: true, clipboardData: clipboard,
      }));
    }, "# Heading\n- [ ] First item\n- [x] Done item\n**bold** text");
    await page.click(".note-title-input");
    await pause(700);
    const rendered = await page.evaluate(() => {
      const lines = document.querySelectorAll(".note-body .note-line");
      return {
        heading: lines[0]?.classList.contains("note-h1") && lines[0]?.dataset.raw === "# Heading",
        openTask: lines[1]?.classList.contains("note-li-task") && !lines[1]?.querySelector("input")?.checked && lines[1]?.dataset.raw === "- [ ] First item",
        doneTask: lines[2]?.classList.contains("note-li-task") && lines[2]?.classList.contains("note-task-done") && lines[2]?.querySelector("input")?.checked && lines[2]?.dataset.raw === "- [x] Done item" && getComputedStyle(lines[2]).textDecorationLine.includes("line-through"),
        bold: lines[3]?.querySelector("strong")?.textContent || "",
      };
    });
    check("3. Obsidian paste preserves heading, tasks, and bold text", rendered.heading && rendered.openTask && rendered.doneTask && rendered.bold === "bold");

    await page.click(".note-li-task .note-task-checkbox");
    const toggledTask = await page.$eval(".note-li-task", (node) =>
      node.classList.contains("note-task-done")
      && node.querySelector("input")?.checked
      && node.dataset.raw === "- [x] First item"
      && getComputedStyle(node).textDecorationLine.includes("line-through"));
    check("3a. toggling a task checks and strikes through its text", toggledTask);

    await page.click(".note-heading-fold");
    const folded = await page.evaluate(() => {
      const heading = document.querySelector(".note-h1");
      const nextLine = heading?.nextElementSibling;
      return heading?.querySelector(".note-heading-fold")?.getAttribute("aria-expanded") === "false"
        && nextLine?.hidden === true;
    });
    check("3b. heading controls fold the following lines", folded);
    await pause(700);

    await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForSelector(".notes-layout-grid", { timeout: 10000 });
    const savedCard = await page.$eval(".notes-card:not(.notes-card-new)", (node) => ({
      title: node.querySelector(".notes-card-title")?.textContent,
      snippet: node.querySelector(".notes-card-snippet")?.textContent,
    }));
    check("4. reload shows title and markdown-free snippet",
      savedCard.title === "Test note" && /Heading First item Done item bold text/.test(savedCard.snippet) && !/[#*\[\]]/.test(savedCard.snippet));

    await page.click(".notes-card:not(.notes-card-new)");
    await page.waitForSelector(".notes-layout-editor", { timeout: 10000 });
    const restoredFold = await page.evaluate(() => {
      const heading = document.querySelector(".note-h1");
      return heading?.querySelector(".note-heading-fold")?.getAttribute("aria-expanded") === "false"
        && heading?.nextElementSibling?.hidden === true;
    });
    check("5. heading folds survive closing and reopening the note", restoredFold);
    await page.click(".note-body .note-line");
    const roundTrip = await page.$eval(".note-body .note-line", (node) => ({
      raw: node.textContent,
      heading: node.classList.contains("note-h1"),
      markupHidden: getComputedStyle(node.querySelector(".note-markup")).display === "none",
    }));
    check("5a. reopening round-trips raw markdown while retaining heading style",
      roundTrip.raw === "# Heading" && roundTrip.heading && roundTrip.markupHidden);
    const start = await page.$eval(".note-body .note-line", (node) => {
      const rect = node.getBoundingClientRect();
      return { x: rect.left + 8, y: rect.top + rect.height / 2 };
    });
    await page.mouse.click(start.x, start.y);
    check("5b. tapping the line start exposes Markdown syntax for a marker edit",
      await page.$eval(".note-markup", (node) => getComputedStyle(node).display !== "none"));

    await page.click(".notes-sidebar-back");
    await page.waitForSelector(".notes-layout-grid", { timeout: 10000 });
    await page.type(".notes-search", "no matching note");
    const noMatch = await cardTexts(page);
    await page.$eval(".notes-search", (input) => { input.value = ""; input.dispatchEvent(new Event("input", { bubbles: true })); });
    const restored = await cardTexts(page);
    check("6. search filters and clearing restores the note", noMatch.length === 1 && restored.length === 2);

    await page.click(".notes-card:not(.notes-card-new)");
    await page.waitForSelector(".notes-layout-editor", { timeout: 10000 });
    await page.click(".notes-sidebar-new");
    await page.waitForFunction(() => document.querySelectorAll(".notes-sidebar-item").length === 2, { timeout: 10000 });
    await page.$$eval(".notes-sidebar-item", (nodes) => nodes.find((node) => node.textContent.includes("Test note"))?.click());
    await page.waitForFunction(() => document.querySelector(".note-title-input")?.value === "Test note", { timeout: 10000 });
    check("7. sidebar creates and switches between two notes", await page.$$eval(".notes-sidebar-item", (nodes) => nodes.length) === 2);

    page.once("dialog", (dialog) => dialog.accept());
    await page.click(".notes-delete");
    // Delete calls backToGrid() itself (client/ui/notes.js) -- the app is
    // already back on the landing grid at this point, not still showing the
    // sidebar for a manual "back" click.
    await page.waitForSelector(".notes-layout-grid", { timeout: 10000 });
    const afterDelete = await cardTexts(page);
    check("8. Delete removes the open note from sidebar and grid", afterDelete.length === 2 && !afterDelete.includes("Test note"));

    await page.setViewport({ width: 390, height: 844 });
    await createRenderedNote(page, "Mobile note");
    await page.evaluate((text) => {
      const clipboard = new DataTransfer();
      clipboard.setData("text/plain", text);
      document.querySelector(".note-body").dispatchEvent(new ClipboardEvent("paste", {
        bubbles: true, cancelable: true, clipboardData: clipboard,
      }));
    }, Array.from({ length: 80 }, (_, i) => `- [ ] mobile task ${i + 1}`).join("\n"));
    await page.click(".note-title-input");
    await pause(700);
    const mobile = await page.evaluate(() => ({
      sidebar: getComputedStyle(document.querySelector(".notes-sidebar-mount")).display,
      back: getComputedStyle(document.querySelector(".notes-mobile-back")).display,
      scroll: (() => {
        const mount = document.querySelector(".notes-editor-mount");
        mount.scrollTop = 240;
        return { client: mount.clientHeight, height: mount.scrollHeight, top: mount.scrollTop };
      })(),
    }));
    await page.click(".notes-mobile-back");
    await page.waitForSelector(".notes-layout-grid", { timeout: 10000 });
    const mobilePreserved = await page.$$eval(".notes-card-title", (nodes) => nodes.some((node) => node.textContent === "Mobile note"));
    const selectorBackHidden = await page.$eval(".notes-mobile-back", (node) => getComputedStyle(node).display === "none");
    check("9. mobile hides sidebar, scrolls long notes, exposes Back only in the editor, and preserves note",
      mobile.sidebar === "none" && mobile.back !== "none" && mobile.scroll.height > mobile.scroll.client && mobile.scroll.top > 0 && selectorBackHidden && mobilePreserved);
  } finally {
    await browser.close();
  }

  const failed = results.filter((result) => !result.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
