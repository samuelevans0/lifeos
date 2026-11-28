// Drives the REAL app in a real browser and asserts that dragging actually
// moves what you dragged.
//
// This exists because the whole-branch review found three Critical drag bugs
// that 391 passing unit tests and every screenshot had missed. None of them
// were visible without performing the gesture: nested containers hijacking
// the drag, a drop handler read off the wrong container, and every task
// carrying order: null so rows landed at the opposite end from where they
// were released. A screenshot shows a list; only a gesture shows a sortable.
//
// Usage: node scripts/verify-drag.mjs      (needs `npx wrangler dev` on 8787)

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

// A fresh, fully-ordered fixture so nothing depends on leftover dev state.
async function seed(cookie) {
  const now = Date.now();
  let n = 0;
  const row = (type, body, id) => ({
    id: id || `v-${type}-${n++}`,
    type, updated_at: now + (n += 1), device_id: "verify", deleted: 0,
    body: JSON.stringify(body),
  });

  const rows = [
    row("project", { name: "Alpha", order: 0 }, "v-proj-alpha"),
    row("project", { name: "Beta", order: 1 }, "v-proj-beta"),
    row("project", { name: "Empty", order: 2 }, "v-proj-empty"),
    // A second empty one: the drop test fills "Empty", and the "+ New task"
    // button only exists while a project has no tasks.
    row("project", { name: "Spare", order: 3 }, "v-proj-spare"),

    row("task", { title: "unfiled-one", order: 0, project: null }, "v-u1"),
    row("task", { title: "unfiled-two", order: 1, project: null }, "v-u2"),

    row("task", { title: "alpha-one", project: "v-proj-alpha", order: 0 }, "v-a1"),
    row("task", { title: "alpha-two", project: "v-proj-alpha", order: 1 }, "v-a2"),
    row("task", { title: "alpha-three", project: "v-proj-alpha", order: 2 }, "v-a3"),

    row("task", { title: "beta-one", project: "v-proj-beta", order: 0 }, "v-b1"),

    row("task", { title: "parent", project: "v-proj-beta", order: 1 }, "v-parent"),
    row("task", { title: "kid-one", parentId: "v-parent", order: 0 }, "v-k1"),
    row("task", { title: "kid-two", parentId: "v-parent", order: 1 }, "v-k2"),

    // The To-do card mixes to-dos and due recurring tasks (2026-11-27).
    row("task", { title: "todo-one", project: null, order: 9, todo: true, notes: "todo note" }, "v-t1"),
    row("reminder", { title: "recur-one", due: "2020-01-01", notes: "recur note" }, "v-r1"),
  ];

  const cookieHeader = { ...headers, cookie: `${cookie.name}=${cookie.value}` };

  // Tombstone everything that is not part of this fixture. A shared dev
  // database accumulates rows from every previous run, and a long page is
  // not a cosmetic problem here: the cards scroll internally, so rows drift
  // out of the viewport and a drag then presses on nothing. The harness has
  // to own its own state rather than assume a clean machine.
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

async function idsIn(page, selector) {
  return page.$$eval(selector, (els) => els.map((e) => e.dataset.id));
}

// A real pointer drag: press, move in steps so pointermove fires, release.
async function drag(page, fromSel, toSel, position = "center") {
  // Scroll the destination into view BEFORE measuring. The cards scroll
  // internally, so a row further down still reports a boundingBox -- it is
  // simply not where the pointer can reach it, and the press lands on
  // whatever happens to be at those coordinates instead. That produced a
  // full run of false failures: the gesture never started, so every
  // assertion "failed" for the wrong reason.
  await page.$eval(toSel, (el) => el.scrollIntoView({ block: "center" }));
  await new Promise((r) => setTimeout(r, 250));

  const from = await page.$(fromSel);
  const to = await page.$(toSel);
  if (!from || !to) throw new Error(`missing ${!from ? fromSel : toSel}`);
  const a = await from.boundingBox();
  const b = await to.boundingBox();
  if (!a || !b) throw new Error("no bounding box (hidden?)");

  const vh = page.viewport().height;
  for (const [label, box] of [["source", a], ["target", b]]) {
    if (box.y < 0 || box.y + box.height > vh) {
      throw new Error(`${label} row is outside the viewport (y=${Math.round(box.y)}) -- the drag would press on nothing`);
    }
  }

  const ty = position === "center" ? b.y + b.height / 2
    : position === "above" ? b.y + 2
    : b.y + b.height - 2;

  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 12; i += 1) {
    await page.mouse.move(
      a.x + a.width / 2 + (b.x - a.x) * (i / 12),
      a.y + a.height / 2 + (ty - (a.y + a.height / 2)) * (i / 12),
    );
    await new Promise((r) => setTimeout(r, 16));
  }
  await page.mouse.up();
  await new Promise((r) => setTimeout(r, 450));
}

// A real touch drag: press, HOLD past the long-press threshold (a moving
// finger is a scroll, which is the whole point of the threshold), then move
// in steps, then lift.
async function touchDrag(page, fromSel, toSel) {
  await page.$eval(toSel, (el) => el.scrollIntoView({ block: "center" }));
  await new Promise((r) => setTimeout(r, 300));

  const a = await (await page.$(fromSel))?.boundingBox();
  const b = await (await page.$(toSel))?.boundingBox();
  if (!a || !b) throw new Error(`missing ${!a ? fromSel : toSel}`);

  const vh = page.viewport().height;
  for (const [label, box] of [["source", a], ["target", b]]) {
    if (box.y < 0 || box.y + box.height > vh) {
      throw new Error(`${label} row is outside the viewport (y=${Math.round(box.y)})`);
    }
  }

  const sx = a.x + a.width / 2;
  const sy = a.y + a.height / 2;
  const tx = b.x + b.width / 2;
  const ty = b.y + b.height / 2;

  const touch = await page.touchscreen.touchStart(sx, sy);
  const move = (x, y) => (touch?.move ? touch.move(x, y) : page.touchscreen.touchMove(x, y));
  const end = () => (touch?.end ? touch.end() : page.touchscreen.touchEnd());

  await new Promise((r) => setTimeout(r, 400)); // past LONG_PRESS_MS (220)
  for (let i = 1; i <= 14; i += 1) {
    await move(sx + (tx - sx) * (i / 14), sy + (ty - sy) * (i / 14));
    await new Promise((r) => setTimeout(r, 20));
  }
  await end();
  await new Promise((r) => setTimeout(r, 500));
}

// How far the content has travelled, whatever is doing the travelling. The
// document is not the scroller on a phone any more -- #root is exactly one
// viewport tall and .grid scrolls inside it -- so reading window.scrollY
// reports a truthful 0 for a drag that scrolled perfectly well. Summing every
// candidate keeps this honest on both layouts without the harness having to
// know which one it is looking at.
const scrollPos = (page) => page.evaluate(() => {
  let total = window.scrollY;
  for (const el of document.querySelectorAll(".grid, .card-body")) total += el.scrollTop;
  return total;
});

// Start a touch drag, park the finger in the bottom edge band, and report how
// far the content scrolled on its own. Returns pixels moved.
async function holdAtBottomEdge(page, rowSel) {
  // Centre the row first. Grabbing whatever happens to be at the bottom of
  // the screen presses on the sticky dock instead of the row, and the drag
  // then never arms at all -- which is what a first run of this check
  // actually measured.
  await page.$eval(rowSel, (el) => el.scrollIntoView({ block: "center" }));
  await new Promise((r) => setTimeout(r, 300));

  const box = await (await page.$(rowSel))?.boundingBox();
  if (!box) throw new Error(`missing ${rowSel}`);
  const vh = page.viewport().height;

  // Read the baseline BEFORE the finger reaches the edge band. Auto-scroll
  // starts on the very next frame, so sampling after the move can easily
  // read a page that has already travelled -- or already hit the bottom, at
  // which point the delta is a truthful zero for an untruthful reason.
  const before = await scrollPos(page);

  const touch = await page.touchscreen.touchStart(box.x + box.width / 2, box.y + box.height / 2);
  const move = (x, y) => (touch?.move ? touch.move(x, y) : page.touchscreen.touchMove(x, y));
  const end = () => (touch?.end ? touch.end() : page.touchscreen.touchEnd());

  await new Promise((r) => setTimeout(r, 400)); // arm the drag
  const armed = await page.evaluate(() => document.body.classList.contains("dnd-active"));
  if (!armed) throw new Error("the long press did not arm a drag -- nothing was being dragged");

  await move(box.x + box.width / 2, vh - 24); // inside EDGE_PX of the bottom
  await new Promise((r) => setTimeout(r, 600)); // hold still and let it run
  const after = await scrollPos(page);
  await end();
  await new Promise((r) => setTimeout(r, 400));
  return after - before;
}

const cookie = await auth();
await seed(cookie);

const browser = await puppeteer.launch({ headless: true });
let phoneContext = null;
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1600 });
await page.setCookie({ ...cookie, domain: COOKIE_DOMAIN, path: "/" });
await page.goto(ORIGIN, { waitUntil: "networkidle0" });
await page.reload({ waitUntil: "networkidle0" }); // sync pull lands
await page.waitForSelector('[data-project-id="v-proj-alpha"]', { timeout: 10000 });

try {
  // ---- 1. Reordering a task inside a project moves the TASK ----
  const alphaBefore = await idsIn(page, '[data-project-id="v-proj-alpha"] > li');
  const projBefore = await page.$$eval(".project-group", (g) => g.map((e) => e.dataset.id));
  await drag(page, '[data-id="v-a3"]', '[data-id="v-a1"]', "above");
  const alphaAfter = await idsIn(page, '[data-project-id="v-proj-alpha"] > li');
  const projAfter = await page.$$eval(".project-group", (g) => g.map((e) => e.dataset.id));

  check("task reorders inside its project",
    alphaAfter[0] === "v-a3" && alphaAfter.join() !== alphaBefore.join(),
    `${alphaBefore.join()} -> ${alphaAfter.join()}`);
  check("dragging a task does NOT reorder the project (Critical 1)",
    projBefore.join() === projAfter.join(),
    `projects ${projAfter.join()}`);

  // A drag ends in a pointerup over the row, and a pointerup over a row is
  // one `click` away from being a tap -- which now OPENS the task. The row's
  // handler tells them apart by how far the pointer travelled; this is the
  // check that says so, because every assertion above reads the STORE and
  // would stay green with a panel sitting open over the whole list.
  check("a drag does not open the task panel",
    await page.$(".task-detail-panel") === null,
    "no panel after the drop");

  // ---- 2. Unfiled task dragged onto a project gets filed ----
  await drag(page, '[data-id="v-u1"]', '[data-id="v-b1"]', "below");
  const betaIds = await idsIn(page, '[data-project-id="v-proj-beta"] > li');
  check("unfiled task filed into a project by drag (Critical 2)",
    betaIds.includes("v-u1"), `beta now ${betaIds.join()}`);

  // ---- 3. Dropping onto the middle of a row nests it ----
  await drag(page, '[data-id="v-u2"]', '[data-id="v-parent"]', "center");
  const kids = await idsIn(page, '[data-parent-id="v-parent"] > li');
  check("dropping a task onto a task makes it a subtask",
    kids.includes("v-u2"), `children ${kids.join()}`);

  // ---- 4. Empty project renders AND can actually receive a drop ----
  //
  // The previous version of this check asserted only that the group
  // rendered, and that is exactly why the bug shipped: an empty `ul` is zero
  // pixels tall, so the "Drop a task here" box sat outside the sortable
  // container and nothing could ever be dropped into a new project. A drop
  // zone that renders is not a drop zone. Perform the drop.
  check("an empty project still renders", Boolean(await page.$('[data-id="v-proj-empty"]')));

  await drag(page, '[data-id="v-a2"]', '[data-project-id="v-proj-empty"] .project-empty', "center");
  const emptyIds = await idsIn(page, '[data-project-id="v-proj-empty"] > li[data-id]');
  check("a task can be dropped INTO an empty project",
    emptyIds.includes("v-a2"), `empty project now ${emptyIds.join() || "(none)"}`);

  const placeholderGone = await page.$('[data-project-id="v-proj-empty"] .project-empty');
  check("the drop zone disappears once the project has a task", placeholderGone === null);

  // ---- 5. "+ New task" on an empty project files the task into it ----
  await page.click('[data-project-id="v-proj-spare"] .project-empty-add');
  await page.waitForSelector('.project-add-form input.tasks-add-input');
  await page.type('.project-add-form input.tasks-add-input', "typed-into-spare");
  await page.click('.project-add-form button[type="submit"]');
  await new Promise((r) => setTimeout(r, 500));
  const spareTitles = await page.$$eval(
    '[data-project-id="v-proj-spare"] > li[data-id] .task-title',
    (els) => els.map((e) => e.textContent),
  );
  check("+ New task on an empty project files the task into it",
    spareTitles.includes("typed-into-spare"), `spare now ${spareTitles.join() || "(none)"}`);

  // ---- 6. Subtask checkbox shows state and toggles ----
  await page.click('[data-id="v-k1"] input.check');
  await new Promise((r) => setTimeout(r, 400));
  const checkedAfter = await page.$eval('[data-id="v-k1"] input.check', (el) => el.checked);
  check("checking a subtask actually shows a checkmark", checkedAfter === true);

  await page.click('[data-id="v-k1"] input.check');
  await new Promise((r) => setTimeout(r, 400));
  const uncheckedAfter = await page.$eval('[data-id="v-k1"] input.check', (el) => el.checked);
  check("a subtask can be unchecked again", uncheckedAfter === false);

  // ---- 7. The heading "+" opens the same form on a project WITH tasks ----
  // Last, because it deliberately leaves the form open; the reload below
  // clears it.
  await page.click('[data-id="v-proj-beta"] .project-add');
  await new Promise((r) => setTimeout(r, 250));
  const headingForm = await page.$('[data-id="v-proj-beta"] .project-add-form');
  check("the heading + opens an add form scoped to that project", Boolean(headingForm));

  // ---- 8. Order survives a reload (it was persisted, not just moved in DOM) ----
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-project-id="v-proj-alpha"]');
  const alphaReloaded = await idsIn(page, '[data-project-id="v-proj-alpha"] > li');
  check("the new order survives a reload (Critical 3: order was null)",
    alphaReloaded[0] === "v-a3", `after reload ${alphaReloaded.join()}`);

  // ---- 9. Rows move between the Tasks and To-do cards (2026-11-27) ----
  // v-u2 is a subtask by now (step 3), so this also covers leaving a parent.
  await drag(page, '[data-id="v-u2"] .task-title', '[data-card="todo"] [data-id="v-t1"]', "below");
  await page.waitForSelector('[data-card="todo"] [data-id="v-u2"]', { timeout: 3000 }).catch(() => {});
  const inTodo = await idsIn(page, '[data-card="todo"] .todo-rows > li[data-id]');
  const stillInTasks = await idsIn(page, '[data-card="tasks"] li[data-id="v-u2"]');
  check("a task dragged onto the To-do card moves there",
    inTodo.includes("v-u2") && stillInTasks.length === 0, `to-do ${inTodo.join() || "(none)"}`);

  // Aimed at the top of the row after v-b1: the row reflows the list as it
  // passes over it, and this lands in the same slot either way.
  await drag(page, '[data-card="todo"] [data-id="v-u2"] .todo-title',
    '[data-project-id="v-proj-beta"] > li[data-id="v-parent"]', "above");
  await page.waitForSelector('[data-project-id="v-proj-beta"] > li[data-id="v-u2"]', { timeout: 3000 }).catch(() => {});
  const betaBack = await idsIn(page, '[data-project-id="v-proj-beta"] > li[data-id]');
  const todoAfter = await idsIn(page, '[data-card="todo"] .todo-rows > li[data-id]');
  check("a to-do dragged back onto Tasks lands where it was dropped",
    betaBack[1] === "v-u2" && !todoAfter.includes("v-u2"),
    `beta ${betaBack.join()}, to-do ${todoAfter.join() || "(none)"}`);

  // ---- 10. Recurring tasks mix with to-dos but never leave the card ----
  const todoSel = '[data-card="todo"] .todo-rows > li[data-id]';
  const notes = await page.$$eval('[data-card="todo"] .todo-notes', (els) => els.map((e) => e.textContent));
  check("to-do and recurring notes show on the row",
    notes.includes("todo note") && notes.includes("recur note"), notes.join(" | "));
  const before = await idsIn(page, todoSel);
  await drag(page, '[data-card="todo"] [data-id="v-r1"] .todo-title',
    '[data-card="todo"] [data-id="v-t1"]', "above");
  await page.waitForFunction((sel) => document.querySelector(sel)?.dataset.id === "v-r1",
    { timeout: 3000 }, todoSel).catch(() => {});
  const mixed = await idsIn(page, todoSel);
  check("a recurring task drags above a to-do", mixed[0] === "v-r1" && mixed[1] === "v-t1",
    `before ${before.join()}, after ${mixed.join()}`);
  await drag(page, '[data-card="todo"] [data-id="v-r1"] .todo-title',
    '[data-project-id="v-proj-beta"] > li[data-id="v-b1"]', "below");
  await new Promise((r) => setTimeout(r, 800));
  const leaked = await idsIn(page, '[data-card="tasks"] li[data-id="v-r1"]');
  check("a recurring task cannot be dropped on the Tasks card",
    leaked.length === 0 && (await idsIn(page, todoSel)).includes("v-r1"), (await idsIn(page, todoSel)).join());
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-card="todo"] [data-id="v-r1"]');
  const mixedReloaded = await idsIn(page, todoSel);
  check("the mixed order survives a reload", mixedReloaded[0] === "v-r1", mixedReloaded.join());

  // =========================================================================
  // TOUCH. Everything above drives a mouse, and a mouse is not the platform
  // this app is used on. Touch drag has now shipped broken twice while the
  // mouse path worked, so it gets its own pass with real touch events: a
  // long press to arm, then a move, on an emulated phone.
  // =========================================================================
  await seed(cookie); // the pass above rearranged the fixture

  // Its own browser context, so it gets an empty IndexedDB and pulls the
  // re-seeded fixture from the server rather than inheriting the state the
  // desktop pass left behind in the shared origin. A phone is a fresh
  // device; the harness should model it as one.
  phoneContext = await browser.createBrowserContext();
  const phone = await phoneContext.newPage();
  // Tall on purpose. 860px is the app's mobile breakpoint, so 390 wide gets
  // the phone layout; the height only has to fit the fixture, because
  // reaching an off-screen target is the NEXT check's job, not this one's.
  await phone.setViewport({ width: 390, height: 1400, hasTouch: true, isMobile: true });
  await phone.setCookie({ ...cookie, domain: COOKIE_DOMAIN, path: "/" });
  await phone.goto(ORIGIN, { waitUntil: "networkidle0" });
  await phone.reload({ waitUntil: "networkidle0" });
  // Wait for the PLACEHOLDER, not just the project: the group renders from
  // whatever IndexedDB already holds, and the empty state only appears once
  // the sync pull has landed the re-seeded fixture.
  await phone.waitForSelector('[data-project-id="v-proj-empty"] .project-empty', { timeout: 15000 });

  await touchDrag(phone, '[data-id="v-a1"]', '[data-project-id="v-proj-empty"] .project-empty');
  const touchEmpty = await idsIn(phone, '[data-project-id="v-proj-empty"] > li[data-id]');
  check("TOUCH: a task can be dropped into an empty project",
    touchEmpty.includes("v-a1"), `empty project now ${touchEmpty.join() || "(none)"}`);

  // Auto-scroll. On a real phone the drop target is usually off screen when
  // the drag starts, so holding at the bottom edge has to scroll the page --
  // without it the reachable target set is one screenful and the feature is
  // decorative.
  await phone.setViewport({ width: 390, height: 700, hasTouch: true, isMobile: true });
  await phone.reload({ waitUntil: "networkidle0" });
  await phone.waitForSelector(".task-row");
  await phone.evaluate(() => {
    window.scrollTo(0, 0);
    for (const el of document.querySelectorAll(".grid, .card-body")) el.scrollTop = 0;
  });
  await new Promise((r) => setTimeout(r, 200));

  const scrolled = await holdAtBottomEdge(phone, ".task-row");
  check("TOUCH: holding at the bottom edge scrolls the list while dragging",
    scrolled > 0, `content moved ${scrolled}px`);
} finally {
  if (phoneContext) await phoneContext.close();
  await browser.close();
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
