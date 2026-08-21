// Drives the REAL calendar in a real browser and asserts that every control
// DOES something.
//
// Phase 1.1 shipped a drop zone that rendered perfectly and could not be
// dropped into, and the harness assertion covering it passed the entire time
// -- because it only checked that the thing existed. Rendering is the
// precondition, never the feature. So: the + button is pressed, the form is
// filled and submitted, a day is tapped and the agenda heading is read back,
// delete is pressed twice, and the phone pass repeats the ones that are about
// touch.
//
// Usage: node scripts/verify-calendar.mjs   (needs `npx wrangler dev` on 8787)

import puppeteer from "puppeteer";

const ORIGIN = process.env.SOS_ORIGIN || "http://localhost:8787";
const PASSWORD = process.env.SOS_PASSWORD || "screenshot-password-1234";
const KDF_ITERATIONS = 600000;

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
    res = await fetch(`${ORIGIN}/api/login`, {
      method: "POST", headers, body: JSON.stringify({ authToken: t }),
    });
  }
  if (!res.ok) throw new Error(`auth ${res.status}`);
  const [name, value] = res.headers.get("set-cookie").split(";")[0].split("=");
  return { name, value };
}

// Civil dates in the machine's own timezone, which is the same clock
// client/ui/task-form.js's currentToday() reads.
function civil(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const TODAY = civil(0);
const IN_TWO = civil(2);

async function seed(cookie) {
  const cookieHeader = { ...headers, cookie: `${cookie.name}=${cookie.value}` };
  const now = Date.now();
  let n = 0;
  const row = (type, body, id) => ({
    id: id || `c-${type}-${n++}`,
    type, updated_at: now + (n += 1), device_id: "verify", deleted: 0,
    body: JSON.stringify(body),
  });

  const rows = [
    // A task with a due date, so the agenda's TASK overlay has something real
    // to show. Due beats scheduled, which expand.js decides.
    row("task", { title: "pay-rent", due: IN_TWO, project: null, completedAt: null }, "c-task-due"),
    row("task", { title: "no-date", due: null, scheduled: null, project: null }, "c-task-undated"),
    // An own event to edit and delete.
    row("event", {
      title: "seeded-event", notes: "", date: TODAY, endDate: null,
      start: "09:00", end: "10:00", location: "Somewhere", repeat: null, createdAt: now,
    }, "c-event-seed"),
  ];

  // Own this harness's state rather than assuming a clean machine: a shared
  // dev database accumulates rows from every previous run, and a stray event
  // on today would make the agenda counts below meaningless.
  const keep = new Set(rows.map((r) => r.id));
  const existing = await (await fetch(`${ORIGIN}/api/sync?since=0&limit=500`, {
    headers: cookieHeader,
  })).json();
  const tombstones = (existing.rows || [])
    .filter((r) => !keep.has(r.id) && !r.deleted)
    .map((r) => ({
      id: r.id, type: r.type, updated_at: now + 100000,
      device_id: "verify", deleted: 1, body: "{}",
    }));

  const res = await fetch(`${ORIGIN}/api/sync`, {
    method: "POST", headers: cookieHeader,
    body: JSON.stringify({ rows: [...tombstones, ...rows] }),
  });
  if (!res.ok) throw new Error(`seed ${res.status}: ${await res.text()}`);
  console.log(`fixture: ${rows.length} rows, ${tombstones.length} stale rows cleared`);
}

const results = [];
const check = (name, pass, detail = "") => {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  -- " + detail : ""}`);
};

// The subscribed feed is faked at the TRANSPORT only: /api/calendar-feed
// answers with a fixture, everything else goes to the real server.
//
// Deliberately not done by pointing a real feed at a local fixture server --
// normaliseFeedUrl rejects localhost on purpose (SSRF), and a harness that
// needs that guard weakened is a harness arguing for a hole in the product.
// What is under test here is how the CLIENT RENDERS feed rows; the parser
// itself has 60 server-side tests of its own.
const FEED_FIXTURE = {
  id: "fixture", url: "https://fixture.test/a.ics", label: "Phone",
  eventCount: 2, skipped: 0, unsupported: [],
  lastAttemptAt: Date.now(), lastSuccessAt: Date.now(), lastError: null,
  events: [
    { uid: "f1", title: "Standup", date: TODAY, endDate: TODAY, start: "08:30", end: "08:45", allDay: false, location: "" },
    // Hostile on purpose: this text is written by whoever creates events in
    // the subscribed calendar, not by him.
    { uid: "f2", title: "<script>alert(1)</script>", date: TODAY, endDate: TODAY, start: null, end: null, allDay: true, location: "javascript:alert(2)" },
  ],
};

async function installFeedStub(page) {
  await page.evaluateOnNewDocument((feed) => {
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : (input && input.url) || "";
      if (url.includes("/api/calendar-feed")) {
        return Promise.resolve(new Response(JSON.stringify({ feed }), {
          status: 200, headers: { "content-type": "application/json" },
        }));
      }
      return real(input, init);
    };
  }, FEED_FIXTURE);
}

const rowTitles = (page) =>
  page.$$eval(".calendar-row-title", (n) => n.map((e) => e.textContent));

const heading = (page) =>
  page.$eval(".calendar-agenda-title", (n) => n.textContent);

async function openCalendar(page) {
  await page.click('.tile[data-app="calendar"]');
  await page.waitForSelector(".calendar-grid", { timeout: 10000 });
  // The overlay paints from cache, then repaints once the feed load resolves.
  await page.waitForFunction(
    () => document.querySelectorAll(".calendar-row").length > 0,
    { timeout: 10000 },
  );
}

const cookie = await auth();
await seed(cookie);

const browser = await puppeteer.launch({ headless: true });
let phoneContext = null;
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1400 });
await page.setCookie({ ...cookie, domain: "localhost", path: "/" });
await installFeedStub(page);
await page.goto(ORIGIN, { waitUntil: "networkidle0" });
await page.reload({ waitUntil: "networkidle0" }); // the sync pull lands
await page.waitForSelector('.tile[data-app="calendar"]', { timeout: 10000 });

try {
  // ---- the dock tile actually opens it -------------------------------
  await openCalendar(page);
  check("the calendar tile opens the calendar",
    await page.$(".calendar-panel") !== null);

  // ---- the grid is the shape it claims to be -------------------------
  const cells = await page.$$eval(".calendar-day", (n) => n.length);
  const weekdayHeads = await page.$$eval(".calendar-weekday", (n) => n.map((e) => e.textContent));
  check("the month grid has six rows and 42 day cells",
    cells === 42 && weekdayHeads.length === 7 && weekdayHeads[0] === "Mo",
    `${cells} cells, week starts ${weekdayHeads[0]}`);

  const todayMarked = await page.$eval(
    `.calendar-day[data-date="${TODAY}"]`,
    (n) => n.classList.contains("calendar-day-today"),
  );
  check("today's cell is marked", todayMarked, TODAY);

  // ---- selection actually changes what the agenda shows ---------------
  // Not "the class changed" -- the heading he actually reads.
  const headingBefore = await heading(page);
  await page.click(`.calendar-day[data-date="${IN_TWO}"]`);
  const headingAfter = await heading(page);
  check("tapping a different day moves the selection AND changes the agenda heading",
    headingAfter !== headingBefore && !/^\d{4}-/.test(headingAfter),
    `${headingBefore} -> ${headingAfter}`);

  // ---- the task overlay -----------------------------------------------
  const dueDayTitles = await rowTitles(page);
  const tags = await page.$$eval(".calendar-tag", (n) => n.map((e) => e.textContent));
  check("a task with a due date renders on its day with a TASK tag",
    dueDayTitles.includes("pay-rent") && tags.includes("TASK"),
    dueDayTitles.join() || "(none)");

  // ---- month navigation ------------------------------------------------
  const titleBefore = await page.$eval(".calendar-title", (n) => n.textContent);
  await page.click('.calendar-step[data-step="next"]');
  const titleNext = await page.$eval(".calendar-title", (n) => n.textContent);
  const cellsNext = await page.$$eval(".calendar-day", (n) => n.length);
  check("the next-month arrow changes the title and keeps six rows",
    titleNext !== titleBefore && cellsNext === 42, `${titleBefore} -> ${titleNext}`);

  await page.click(".calendar-today");
  const titleBack = await page.$eval(".calendar-title", (n) => n.textContent);
  check("Today returns to the current month", titleBack === titleBefore, titleBack);

  // ---- the feed rows ---------------------------------------------------
  const feedRowCount = await page.$$eval(".calendar-row-feed", (n) => n.length);
  const feedHasEdit = await page.$$eval(
    ".calendar-row-feed .calendar-edit", (n) => n.length,
  );
  const subTags = await page.$$eval(
    ".calendar-row-feed .calendar-tag", (n) => n.map((e) => e.textContent),
  );
  check("a feed event renders with a SUB tag and no edit button",
    feedRowCount === 2 && feedHasEdit === 0 && subTags.every((t) => t === "SUB"),
    `${feedRowCount} feed rows, ${feedHasEdit} edit buttons`);

  // The one place untrusted text reaches the DOM.
  const scriptsInAgenda = await page.$$eval(".calendar-agenda script", (n) => n.length);
  const literal = await rowTitles(page);
  check("a hostile feed title renders as text, with no script element in the DOM",
    scriptsInAgenda === 0 && literal.includes("<script>alert(1)</script>"),
    `${scriptsInAgenda} script elements`);

  // ---- + actually adds ---------------------------------------------------
  // The drop-zone-shaped risk: it exists, it looks right, and the only way to
  // know it works is to use it.
  await page.click(".calendar-add");
  await page.waitForSelector(".event-form", { timeout: 5000 });
  await page.type(".event-form .event-input", "typed-into-calendar");
  await page.click(".event-submit");
  await page.waitForFunction(
    () => [...document.querySelectorAll(".calendar-row-title")]
      .some((n) => n.textContent === "typed-into-calendar"),
    { timeout: 8000 },
  ).then(() => check("+ opens the event form, and submitting it puts a row in the agenda", true))
    .catch(async () => check("+ opens the event form, and submitting it puts a row in the agenda",
      false, (await rowTitles(page)).join() || "(none)"));

  // ---- and it persists ----------------------------------------------------
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('.tile[data-app="calendar"]');
  await openCalendar(page);
  const afterReload = await rowTitles(page);
  check("the new event survives a reload",
    afterReload.includes("typed-into-calendar"), afterReload.join() || "(none)");

  // ---- editing changes the row --------------------------------------------
  const editIndex = await page.$$eval(".calendar-row", (rows) =>
    rows.findIndex((r) => r.querySelector(".calendar-row-title")?.textContent === "typed-into-calendar"));
  await page.$$eval(".calendar-row", (rows, i) => {
    rows[i].querySelector(".calendar-edit").click();
  }, editIndex);
  await page.waitForSelector(".event-form", { timeout: 5000 });
  await page.$eval(".event-form .event-input", (el) => { el.value = ""; });
  await page.type(".event-form .event-input", "renamed-event");
  await page.click(".event-submit");
  await page.waitForFunction(
    () => [...document.querySelectorAll(".calendar-row-title")]
      .some((n) => n.textContent === "renamed-event"),
    { timeout: 8000 },
  ).then(() => check("editing an event changes the row", true))
    .catch(async () => check("editing an event changes the row", false,
      (await rowTitles(page)).join() || "(none)"));

  // ---- delete is two taps, and the first one is not destructive ------------
  const seededRow = await page.$$eval(".calendar-row", (rows) =>
    rows.findIndex((r) => r.querySelector(".calendar-row-title")?.textContent === "seeded-event"));
  await page.$$eval(".calendar-row", (rows, i) => {
    rows[i].querySelector(".calendar-delete").click();
  }, seededRow);
  const stillThereAfterOneTap = (await rowTitles(page)).includes("seeded-event");
  const armedLabel = await page.$eval(".calendar-delete-armed", (n) => n.textContent).catch(() => null);
  await page.click(".calendar-delete-armed");
  await new Promise((r) => setTimeout(r, 400));
  const goneAfterTwo = !(await rowTitles(page)).includes("seeded-event");
  check("deleting takes two taps and then removes the row",
    stillThereAfterOneTap && armedLabel === "Sure?" && goneAfterTwo,
    `after one tap: ${stillThereAfterOneTap ? "still there" : "GONE"}, label ${armedLabel}`);

  // ---- the dashboard card -------------------------------------------------
  await page.click(".calendar-close");
  await page.waitForSelector('[data-card="calendar"]', { timeout: 5000 });
  // Wait for the card to reflect the EDIT, not merely for it to have rows.
  // The card already has stale rows at this point, so waiting on "any row"
  // resolves instantly and reads the list before closeCalendar's refresh has
  // landed -- which produced a false failure on one run and a pass on the
  // next. A harness that can report a false failure will eventually report a
  // false pass. If the refresh never happens this still fails, on the
  // assertion below rather than on the wait.
  await page.waitForFunction(
    () => [...document.querySelectorAll('[data-card="calendar"] .calendar-card-title')]
      .some((n) => n.textContent === "renamed-event"),
    { timeout: 8000 },
  ).catch(() => {});
  const cardTitles = await page.$$eval(
    '[data-card="calendar"] .calendar-card-title', (n) => n.map((e) => e.textContent),
  );
  check("the dashboard Calendar card lists what is coming up",
    cardTitles.includes("renamed-event") && cardTitles.includes("pay-rent"),
    cardTitles.join() || "(none)");

  // ---- the phone ----------------------------------------------------------
  // Its own browser context, so IndexedDB starts empty: a phone is a fresh
  // device and has to be modelled as one.
  phoneContext = await browser.createBrowserContext();
  const phone = await phoneContext.newPage();
  await phone.setViewport({ width: 390, height: 844, hasTouch: true, isMobile: true });
  await phone.setCookie({ ...cookie, domain: "localhost", path: "/" });
  await installFeedStub(phone);
  await phone.goto(ORIGIN, { waitUntil: "networkidle0" });
  await phone.reload({ waitUntil: "networkidle0" });
  await phone.waitForSelector('.tile[data-app="calendar"]', { timeout: 15000 });

  await phone.tap('.tile[data-app="calendar"]');
  await phone.waitForSelector(".calendar-grid", { timeout: 10000 });

  // The specific way a seven-column grid fails on a narrow screen.
  const overflows = await phone.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
  );
  check("MOBILE: the calendar opens and the grid fits without horizontal scroll",
    !overflows,
    await phone.evaluate(() => `${document.documentElement.scrollWidth}px wide in ${document.documentElement.clientWidth}px`));

  const phoneHeadingBefore = await heading(phone);
  await phone.tap(`.calendar-day[data-date="${IN_TWO}"]`);
  const phoneHeadingAfter = await heading(phone);
  check("MOBILE: tapping a day selects it",
    phoneHeadingAfter !== phoneHeadingBefore,
    `${phoneHeadingBefore} -> ${phoneHeadingAfter}`);

  await phone.tap(".calendar-add");
  await phone.waitForSelector(".event-form", { timeout: 5000 });
  await phone.type(".event-form .event-input", "typed-on-phone");
  await phone.tap(".event-submit");
  await phone.waitForFunction(
    () => [...document.querySelectorAll(".calendar-row-title")]
      .some((n) => n.textContent === "typed-on-phone"),
    { timeout: 8000 },
  ).then(() => check("MOBILE: + opens the form and an event can be added by touch", true))
    .catch(async () => check("MOBILE: + opens the form and an event can be added by touch",
      false, (await rowTitles(phone)).join() || "(none)"));
} finally {
  if (phoneContext) await phoneContext.close();
  await browser.close();
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
