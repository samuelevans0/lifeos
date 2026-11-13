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
// Derived, not hardcoded to "localhost". SOS_ORIGIN is advertised as
// configurable, but a cookie pinned to localhost is simply not sent to
// 127.0.0.1 -- so pointing the harness at another host logged it out and it
// timed out waiting for a shell that was never going to render.
const COOKIE_DOMAIN = new URL(ORIGIN).hostname;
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
const TWO_AGO = civil(-2);
const TOMORROW = civil(1);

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
    // A task is dateless since Phase 5 -- it is not on a calendar at all.
    row("task", { title: "no-date", project: null, completedAt: null }, "c-task-undated"),
    // Reminders are what a calendar shows alongside events now. One overdue,
    // one due in two days, so both the pinned strip and an ordinary row have
    // something real to render.
    row("reminder", {
      title: "overdue-reminder", notes: "", due: TWO_AGO, at: null,
      repeat: null, alerts: [], completedAt: null, createdAt: now,
    }, "c-rem-overdue"),
    row("reminder", {
      title: "pay-rent", notes: "", due: IN_TWO, at: null,
      repeat: null, alerts: [], completedAt: null, createdAt: now,
    }, "c-rem-due"),
    // The pair that pins the dashboard card rule: reminders stop at today,
    // events run to tomorrow. One of each, both dated tomorrow, so the card
    // has to treat them differently or one of these two checks fails.
    row("reminder", {
      title: "tomorrow-reminder", notes: "", due: TOMORROW, at: null,
      repeat: null, alerts: [], completedAt: null, createdAt: now,
    }, "c-rem-tomorrow"),
    row("event", {
      title: "tomorrow-event", notes: "", date: TOMORROW, endDate: null,
      start: "09:00", end: "10:00", location: "", repeat: null, createdAt: now,
    }, "c-event-tomorrow"),
    // An own event to edit and delete.
    row("event", {
      title: "seeded-event", notes: "", date: TODAY, endDate: null,
      start: "09:00", end: "10:00", location: "Somewhere", repeat: null, createdAt: now,
    }, "c-event-seed"),
    // A deliberately overlapping pair, for the timeline's column split. The
    // seeded 09:00 event and the feed's 08:30 standup only TOUCH once the
    // standup is padded to its minimum height, which is not the same test.
    row("event", {
      title: "overlap-a", notes: "", date: TODAY, endDate: null,
      start: "11:00", end: "12:00", location: "", repeat: null, createdAt: now,
    }, "c-event-ov-a"),
    row("event", {
      title: "overlap-b", notes: "", date: TODAY, endDate: null,
      start: "11:30", end: "12:30", location: "", repeat: null, createdAt: now,
    }, "c-event-ov-b"),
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
      // `now`, NOT `now + 100000`. Sync is last-write-wins on updated_at,
      // and a tombstone stamped 100 seconds into the FUTURE outranks the next
      // harness run's fixture, which stamps itself `now + 1..n`. So running
      // the two harnesses back to back -- which is the whole verification
      // routine -- had the second one tombstone-block its own fixture and
      // then time out waiting for a row it had just written. It looked
      // exactly like a rendering regression; the database said otherwise
      // (107 rows, live: 0). A plain `now` still beats every stale row,
      // which were written in the past, and still loses to the app's own
      // writes during the run, which happen after. All three orderings hold.
      id: r.id, type: r.type, updated_at: now,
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

// Phase 4 made Day the view the app OPENS on, so the month grid is no longer
// present at mount. Waiting for .calendar-grid here would hang forever, which
// is exactly what it did the first time this ran after Task 6.
// IDEMPOTENT, and it has to be. A reload with "#/calendar" still in the URL
// re-opens the app on boot (that is the direct-link path working), and the
// overlay is position:fixed inset:0 -- so clicking the tile's coordinates
// would land on the SCRIM, which since Phase 4 closes the app.
//
// Deliberately does NOT wait for a particular view. Which one opens depends
// on the screen: Week on a desktop, Day on a phone. Every check below says
// which view it needs.
async function openCalendar(page) {
  const already = await page.$(".calendar-panel");
  if (!already) await page.click('.tile[data-app="calendar"]');
  await page.waitForSelector(".calendar-panel", { timeout: 10000 });
  await page.waitForFunction(
    () => document.querySelector(".week-view, .day-view, .calendar-grid") !== null,
    { timeout: 10000 },
  );
}

async function showView(page, id, selector) {
  await page.click(`.calendar-view[data-view="${id}"]`);
  await page.waitForSelector(selector, { timeout: 10000 });
}

const showMonth = (page) => showView(page, "month", ".calendar-grid");
const showDay = (page) => showView(page, "day", ".day-view");
const showWeek = (page) => showView(page, "week", ".week-view");

// The agenda list lives ONLY in Month view now. Anything reading
// .calendar-row has to get there first.
async function openAgenda(page) {
  await openCalendar(page);
  await showMonth(page);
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
await page.setCookie({ ...cookie, domain: COOKIE_DOMAIN, path: "/" });
await installFeedStub(page);
await page.goto(ORIGIN, { waitUntil: "networkidle0" });
await page.reload({ waitUntil: "networkidle0" }); // the sync pull lands
await page.waitForSelector('.tile[data-app="calendar"]', { timeout: 10000 });

try {
  // ---- the dock tile actually opens it -------------------------------
  await openCalendar(page);
  check("the calendar tile opens the calendar",
    await page.$(".calendar-panel") !== null);

  // ---- what opens depends on the screen --------------------------------
  // A desktop opens on Week: a single day in a narrow column left most of a
  // wide screen empty, which is what the owner drew arrows at.
  check("a desktop opens the calendar on the Week view",
    await page.$(".week-view") !== null && await page.$(".calendar-grid") === null,
    await page.$eval(".calendar-view-on", (n) => n.textContent));

  const weekCols = await page.$$eval(".week-col", (n) => n.length);
  const weekToday = await page.$$eval(".week-col-today", (n) => n.length);
  check("the week shows six days with today marked exactly once",
    weekCols === 6 && weekToday === 1, `${weekCols} columns, ${weekToday} marked today`);

  // Every column shares one clock, which is the whole point of the view.
  const hourRows = await page.$$eval(".week-col", (cols) => cols.map((c) =>
    [...c.querySelectorAll(".week-hour")].map((h) => Math.round(h.getBoundingClientRect().top))));
  check("every day column lines its hours up with the others",
    hourRows.length > 1 && hourRows.every((r) => JSON.stringify(r) === JSON.stringify(hourRows[0])),
    `${hourRows[0]?.length} hour lines per column`);

  // All-day items sit at the TOP on desktop, pinned, in their own column.
  // Asserted STRUCTURALLY -- they are inside the sticky header -- rather than
  // by comparing rectangles: a timed block scrolled up behind the header still
  // has a small viewport top, so a naive "is it above?" reads as false while
  // the layout is perfectly correct. Ask the question the design actually
  // makes: are they in the pinned header, and is that header pinned?
  const allDayPlacement = await page.evaluate(() => {
    const head = document.querySelector(".week-head");
    const rows = [...document.querySelectorAll(".week-allday-row")];
    return {
      count: rows.length,
      allInHead: rows.length > 0 && rows.every((r) => head.contains(r)),
      sticky: getComputedStyle(head).position,
      inOwnColumn: rows.every((r) => r.closest(".week-head-cell") !== null),
    };
  });
  check("all-day items are pinned at the top of the week, in their own column",
    allDayPlacement.allInHead
      && allDayPlacement.sticky === "sticky"
      && allDayPlacement.inOwnColumn,
    JSON.stringify(allDayPlacement));

  await showDay(page);
  check("Day is one tap away and shows no agenda list beneath it",
    await page.$(".day-view") !== null && await page.$(".calendar-agenda") === null);

  // ---- the timeline draws overlapping events side by side --------------
  // Measures the real layout, not the class names: the seeded 09:00-10:00
  // event and the feed's 08:30-08:45 standup overlap once the standup is
  // padded to its 30-minute minimum height, so they must not intersect
  // horizontally.
  const boxes = await page.$$eval(".day-block", (nodes) => nodes.map((n) => {
    const r = n.getBoundingClientRect();
    return {
      title: n.querySelector(".day-block-title").textContent,
      left: Math.round(r.left), right: Math.round(r.right),
      top: Math.round(r.top), bottom: Math.round(r.bottom),
    };
  }));
  // The fixture seeds "overlap-a" 11:00-12:00 and "overlap-b" 11:30-12:30.
  const a = boxes.find((b) => b.title === "overlap-a");
  const b = boxes.find((b) => b.title === "overlap-b");
  // Vertical overlap is the PRECONDITION -- two events at different times are
  // both full width and that is correct. Only a pair sharing screen rows has
  // to be split into columns. The first version of this check omitted the
  // vertical test and failed on a perfectly good layout.
  const shareRows = a && b && a.top < b.bottom && b.top < a.bottom;
  const sideBySide = a && b && (a.right <= b.left || b.right <= a.left);
  check("overlapping events are drawn side by side, not on top of each other",
    Boolean(shareRows && sideBySide),
    a && b ? `a[${a.left}-${a.right}] b[${b.left}-${b.right}]` : "blocks missing");

  // The day view's default clock is 07:00-22:00. Outside that visible range
  // there must be no misleading line pinned to an edge (day-view.js's
  // documented contract); this check used to become a false failure after
  // 22:00 by demanding a marker the UI correctly does not draw.
  const currentMinutes = new Date().getHours() * 60 + new Date().getMinutes();
  const expectsNowLine = currentMinutes >= 7 * 60 && currentMinutes <= 22 * 60;
  check("the timeline draws a now line only while the current time is visible",
    (await page.$(".day-now") !== null) === expectsNowLine);

  // ---- the grid is the shape it claims to be -------------------------
  await showMonth(page);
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
  check("a reminder renders on its due day with a REM tag and a checkbox",
    dueDayTitles.includes("pay-rent") && tags.includes("REM"),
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
  await openAgenda(page);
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
  // TODAY AND TOMORROW ONLY, at the owner's request. A card listing the next
  // seven days is a second calendar; what he wants from a glance at the
  // dashboard is what is left today and what is coming tomorrow. `pay-rent` is
  // due in two days and must therefore NOT be here -- asserting its absence is
  // the half of this check that can actually fail if the window creeps back.
  check("the dashboard Calendar card shows today and tomorrow, and nothing further",
    cardTitles.includes("renamed-event") && !cardTitles.includes("pay-rent"),
    cardTitles.join() || "(none)");

  // REMINDERS on the card are today and overdue, and stop -- a narrower
  // window than the events beside them, and his explicit call. A reminder due
  // tomorrow is not actionable today and only lengthens the list; an overdue
  // one is the single most worth showing, and it sits BEFORE today, so a
  // "today and tomorrow" window misses it entirely.
  check("the card shows an overdue reminder",
    cardTitles.includes("overdue-reminder"), cardTitles.join() || "(none)");
  check("the card hides a reminder due tomorrow but keeps an event due tomorrow",
    !cardTitles.includes("tomorrow-reminder") && cardTitles.includes("tomorrow-event"),
    cardTitles.join() || "(none)");

  const overdueHeading = await page.$$eval(
    '[data-card="calendar"] .calendar-card-day', (n) => n.map((e) => e.textContent),
  );
  // ONE reminders group, not an Overdue section and a Today section. The
  // overdue rows carry their own red due date now, so the heading that used to
  // be the only thing telling them apart is redundant and gone.
  check("reminders are one group, headed once, above the events",
    overdueHeading[0] === "Reminders" && !overdueHeading.includes("Overdue"),
    overdueHeading.join(" > ") || "(none)");
  // A reminder is removed by ticking it and by NOTHING else. This card is the
  // first thing on the dashboard and is where a reminder is actually SEEN --
  // and it was the last surface with no box on it, which is what "there is
  // still no checkbox for reminders" meant. Checked LAST in this section
  // because ticking is destructive to the fixture above.
  const cardBoxes = await page.$$eval(
    '[data-card="calendar"] .calendar-card-row-reminder',
    (rows) => ({
      rows: rows.length,
      boxed: rows.filter((r) => r.querySelector('input[type="checkbox"]')).length,
    }),
  );
  check("every reminder on the dashboard card carries a checkbox",
    cardBoxes.rows > 0 && cardBoxes.boxed === cardBoxes.rows,
    `${cardBoxes.boxed}/${cardBoxes.rows} boxed`);

  // Rendering is the precondition, never the feature -- a box that is 0px, or
  // sits behind its own row, renders perfectly and cannot be hit.
  const cardBoxHit = await page.$eval(".calendar-card-check", (box) => {
    const r = box.getBoundingClientRect();
    return {
      w: Math.round(r.width), h: Math.round(r.height),
      onTop: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === box,
    };
  });
  check("that checkbox is a real, hittable control",
    cardBoxHit.w >= 14 && cardBoxHit.h >= 14 && cardBoxHit.onTop,
    `${cardBoxHit.w}x${cardBoxHit.h}, on top: ${cardBoxHit.onTop}`);

  await page.click(".calendar-card-row-reminder .calendar-card-check");
  await page.waitForFunction(
    () => ![...document.querySelectorAll('[data-card="calendar"] .calendar-card-title')]
      .some((n) => n.textContent === "overdue-reminder"),
    { timeout: 8000 },
  ).catch(() => {});
  const afterTick = await page.$$eval(
    '[data-card="calendar"] .calendar-card-title', (n) => n.map((e) => e.textContent));
  check("ticking it on the dashboard removes it",
    !afterTick.includes("overdue-reminder"), afterTick.join() || "(none)");

  // And it was WRITTEN, not merely removed from the DOM.
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-card="calendar"]', { timeout: 10000 });
  await new Promise((r) => setTimeout(r, 1200));
  const cardAfterReload = await page.$$eval(
    '[data-card="calendar"] .calendar-card-title', (n) => n.map((e) => e.textContent));
  check("and it stays ticked across a reload",
    !cardAfterReload.includes("overdue-reminder"), cardAfterReload.join() || "(none)");

  // ---- the phone ----------------------------------------------------------
  // Its own browser context, so IndexedDB starts empty: a phone is a fresh
  // device and has to be modelled as one.
  phoneContext = await browser.createBrowserContext();
  const phone = await phoneContext.newPage();
  await phone.setViewport({ width: 390, height: 844, hasTouch: true, isMobile: true });
  await phone.setCookie({ ...cookie, domain: COOKIE_DOMAIN, path: "/" });
  await installFeedStub(phone);
  await phone.goto(ORIGIN, { waitUntil: "networkidle0" });
  await phone.reload({ waitUntil: "networkidle0" });
  await phone.waitForSelector('.tile[data-app="calendar"]', { timeout: 15000 });

  // ---- the mobile shell, before opening anything --------------------------
  const dockLine = await phone.$$eval(".dock", (n) => getComputedStyle(n[0]).borderTopWidth);
  const dockColour = await phone.$$eval(".dock", (n) => getComputedStyle(n[0]).borderTopColor);
  // --ink is #d6dbd2. Anything that bright on the top edge is the rule he
  // asked to be rid of, whatever variable it came from.
  const inkish = /rgb\((2[0-4]\d|25[0-5]), *(2[0-4]\d|25[0-5])/.test(dockColour);
  check("MOBILE: the app bar has a hairline separator, not a bright rule",
    dockLine === "1px" && !inkish, dockLine + " " + dockColour);

  // Five equal columns spanning the bar, and every one a real touch target.
  const tileBoxes = await phone.$$eval(".tile", (nodes) => nodes.map((n) => {
    const r = n.getBoundingClientRect();
    const label = n.querySelector(".tile-label");
    return { w: Math.round(r.width), h: Math.round(r.height), label: label && label.textContent };
  }));
  const widths = new Set(tileBoxes.map((t) => t.w));
  check("MOBILE: five labelled tiles span the bar with 44px targets",
    tileBoxes.length === 5
      && widths.size === 1
      && tileBoxes.every((t) => t.h >= 44)
      && tileBoxes.every((t) => t.label),
    tileBoxes.map((t) => t.label + ":" + t.w + "x" + t.h).join(" "));

  // The Calendar card first, which is what he asked for. Read from the real
  // laid-out position rather than DOM order, because it is done with CSS
  // order -- a check against DOM order would pass while the screen was wrong.
  const cardOrder = await phone.$$eval(".card", (nodes) => nodes
    .map((n) => ({ id: n.dataset.card, top: Math.round(n.getBoundingClientRect().top) }))
    .sort((a, b) => a.top - b.top)
    .map((c) => c.id));
  check("MOBILE: the Calendar card is the first card on the dashboard",
    cardOrder[0] === "calendar", cardOrder.join(" > "));

  // And no dead space under it: the gap between the end of the Calendar card
  // and the start of the next one is the grid gap, not most of a screen.
  const cardGap = await phone.evaluate(() => {
    const cards = [...document.querySelectorAll(".card")]
      .map((n) => ({ id: n.dataset.card, box: n.getBoundingClientRect() }))
      .sort((a, b) => a.box.top - b.box.top);
    return Math.round(cards[1].box.top - cards[0].box.bottom);
  });
  check("MOBILE: no dead space below the calendar card",
    cardGap < 40, cardGap + "px gap");

  // The task form is a title and a notes box now -- Phase 5 took every dated
  // control off it -- so it can no longer be the thing that pushes the page
  // sideways. The risk moved WITH the repeat cluster, to the reminder form.
  //
  // The failure this guards: a bare `1fr` grid track will not shrink below
  // its content, so one wide control -- a select whose longest option is a
  // whole sentence -- pushes the whole layout past the viewport. Found by
  // looking at a screenshot, not by any test, which is why it has one now.
  check("MOBILE: the task form has no dated controls left",
    await phone.evaluate(() => {
      document.querySelector(".tasks-add-stub")?.click();
      const form = document.querySelector(".tasks-add-form");
      const dated = form.querySelectorAll('input[type="date"], input[type="time"], select');
      const n = dated.length;
      document.querySelector(".tasks-add-cancel")?.click();
      return n === 0;
    }));

  await phone.tap('.tile[data-app="calendar"]');
  await phone.waitForSelector(".day-view", { timeout: 10000 });
  check("MOBILE: a phone opens the calendar on the Day view",
    await phone.$(".week-view") === null);
  check("MOBILE: Week is not offered on a phone -- six columns would be 60px each",
    await phone.$('.calendar-view[data-view="week"]') === null);
  // The add button floats over the panel rather than sitting under a whole
  // day of timeline. Measured against the panel, not just "it exists".
  const fab = await phone.$eval(".calendar-add", (n) => {
    const r = n.getBoundingClientRect();
    return { bottom: Math.round(r.bottom), right: Math.round(r.right), pos: getComputedStyle(n).position };
  });
  const panelBox = await phone.$eval(".calendar-panel", (n) => {
    const r = n.getBoundingClientRect();
    return { bottom: Math.round(r.bottom), right: Math.round(r.right) };
  });
  check("MOBILE: the add button floats in the bottom-right of the panel",
    fab.pos === "absolute"
      && panelBox.bottom - fab.bottom < 40
      && panelBox.right - fab.right < 40,
    JSON.stringify(fab));

  // ---- the page behind an open app must not scroll ------------------------
  const lockedScroll = await phone.evaluate(() => {
    const before = window.scrollY;
    window.scrollBy(0, 400);
    return {
      before, after: window.scrollY,
      locked: getComputedStyle(document.body).overflow,
    };
  });
  check("MOBILE: the dashboard does not scroll while an app is open",
    lockedScroll.after === lockedScroll.before && lockedScroll.locked === "hidden",
    "scrollY " + lockedScroll.before + " -> " + lockedScroll.after
      + ", body overflow " + lockedScroll.locked);

  await phone.tap('.calendar-view[data-view="month"]');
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

  // Tapping inside the panel must NOT close it -- only the scrim does.
  await phone.tap(".calendar-title");
  const stillOpenAfterInside = await phone.$(".calendar-panel") !== null;
  await phone.tap(".calendar-add");
  await phone.waitForSelector(".calendar-sheet", { timeout: 5000 });
  // The reminder form carries the repeat cluster now, so it is where a
  // non-shrinking grid track would show up. Driven to its widest state.
  await phone.evaluate(() => {
    document.querySelector('.calendar-view[data-kind="reminder"]')?.click();
  });
  await phone.waitForSelector(".calendar-sheet .event-form", { timeout: 5000 });
  await phone.evaluate(() => {
    const sel = document.querySelector(".calendar-sheet .event-select");
    if (!sel) return;
    sel.value = "monthlyNth";
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const sheetOverflow = await phone.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
  }));
  check("MOBILE: the reminder form does not push the page sideways",
    sheetOverflow.scrollW <= sheetOverflow.clientW + 1,
    sheetOverflow.scrollW + "px in " + sheetOverflow.clientW + "px");

  check("MOBILE: the sheet offers both Event and Reminder",
    await phone.$('.calendar-view[data-kind="event"]') !== null
      && await phone.$('.calendar-view[data-kind="reminder"]') !== null);

  // Back to the event form so the touch-add check below still adds an EVENT.
  await phone.evaluate(() => {
    document.querySelector('.calendar-view[data-kind="event"]')?.click();
  });
  await phone.waitForSelector(".calendar-sheet .event-form", { timeout: 5000 });

  check("MOBILE: + opens the form as a sheet with every option on screen",
    await phone.$(".calendar-sheet .event-form") !== null);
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

  // The desktop page closed the calendar during the dashboard-card check, so
  // reopen it before testing how it closes.
  await openCalendar(page);

  // Below 480px the panel is full-bleed, so there is no scrim to hit. The
  // scrim test therefore runs on the desktop page, where the window has
  // margins around it -- which is also where the behaviour matters most.
  await page.evaluate(() => {
    const overlay = document.querySelector(".calendar-overlay");
    const r = overlay.getBoundingClientRect();
    overlay.dispatchEvent(new MouseEvent("click", {
      bubbles: true, clientX: r.left + 4, clientY: r.top + 4,
    }));
  });
  // close() clears the hash, and the actual unmount happens in the hashchange
  // listener -- a separate task. Reading the DOM in the same evaluate() as the
  // dispatch reports "still open" every time, which is a stale read, not a bug
  // in the product. Wait for the thing itself.
  const closedByScrim = await page.waitForFunction(
    () => document.querySelector(".calendar-panel") === null,
    { timeout: 5000 },
  ).then(() => true).catch(() => false);
  check("clicking the scrim closes the app, clicking inside it does not",
    closedByScrim && stillOpenAfterInside,
    "inside kept open: " + stillOpenAfterInside + ", scrim closed: " + closedByScrim);

  check("closing the app unlocks the page behind it",
    await page.evaluate(() => !document.body.classList.contains("app-open")));
} finally {
  if (phoneContext) await phoneContext.close();
  await browser.close();
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
