// Drives the REAL app on a phone-sized viewport and asserts the two things
// the owner asked for after photographing them going wrong:
//
//   "don't let me zoom on mobile"
//   "dont let me scroll below the app bar"
//
// Both are the kind of bug no unit test can see and that reads back as
// correct from the stylesheet. The app bar was `position: fixed; bottom: 0`,
// which is textbook, and iOS still painted task rows in a strip underneath
// it. The zoom fix looked right too and silently missed every <select> in the
// app on specificity -- caught here only because this measures COMPUTED
// font-size rather than reading the rule back.
//
// Usage: node scripts/verify-mobile.mjs   (needs `npx wrangler dev` on 8787)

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

// Enough tasks that the card list definitely overflows a phone. The whole
// question is what happens when there IS more than fits -- a dashboard that
// fits on one screen passes every check here while broken.
async function seed(cookie) {
  const cookieHeader = { ...headers, cookie: `${cookie.name}=${cookie.value}` };
  const now = Date.now();
  const rows = [];
  // Two projects, so the Tasks card carries headings the way his does.
  ["Berry Hill Site", "SamuelOS"].forEach((name, i) => {
    rows.push({
      id: `m-proj-${i}`, type: "project", updated_at: now + i, device_id: "verify", deleted: 0,
      body: JSON.stringify({ name, order: i }),
    });
  });

  for (let i = 0; i < 30; i += 1) {
    rows.push({
      id: `m-task-${i}`, type: "task", updated_at: now + i, device_id: "verify", deleted: 0,
      body: JSON.stringify({
        title: `Overflow task number ${i + 1}`,
        project: i < 6 ? `m-proj-${i % 2}` : null,
        order: i, completedAt: null,
      }),
    });
  }

  // FIVE HABITS, and this is the whole reason the overlap shipped.
  //
  // The fixture used to be thirty tasks and nothing else, so the Habits card
  // was two lines tall and exactly one card on the dashboard could overflow.
  // The bug needs TWO cards that each want more room than is left -- that is
  // when the grid starts dividing the viewport between them instead of
  // sizing them to their content -- and a one-tall-card fixture cannot
  // produce it. Every check here passed while he was looking at habit rows
  // painted through the middle of the Tasks card.
  ["Workout", "Meditate", "Walk", "Read", "Stretch"].forEach((name, i) => {
    rows.push({
      id: `m-habit-${i}`, type: "habit", updated_at: now + i, device_id: "verify", deleted: 0,
      body: JSON.stringify({
        name, kind: "check", target: 1, unit: null,
        order: i, createdOn: "2026-01-01", archived: false,
      }),
    });
  });
  // Same tombstone rule as the other two harnesses: `now`, never a future
  // stamp. See the comment in verify-drag.mjs -- a tombstone in the future
  // outranks the NEXT run's fixture, and the failure then looks like a
  // rendering regression rather than a clock problem.
  const keep = new Set(rows.map((r) => r.id));
  const existing = await (await fetch(`${ORIGIN}/api/sync?since=0&limit=500`, { headers: cookieHeader })).json();
  const tombstones = (existing.rows || [])
    .filter((r) => !keep.has(r.id) && !r.deleted)
    .map((r) => ({ id: r.id, type: r.type, updated_at: now, device_id: "verify", deleted: 1, body: "{}" }));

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

// What is actually PAINTED in the strip from the top of the app bar down to
// the bottom of the screen. elementFromPoint, not getBoundingClientRect: a
// row clipped inside an overflow container still has a rect down there, it is
// simply not drawn, and checking rects reports two dozen false offenders.
const paintedBelowDock = (page) => page.evaluate(() => {
  const dockTop = Math.round(document.querySelector(".dock").getBoundingClientRect().top);
  const offenders = new Set();
  for (let y = dockTop; y < window.innerHeight; y += 4) {
    for (const x of [12, Math.round(window.innerWidth / 2), window.innerWidth - 12]) {
      const el = document.elementFromPoint(x, y);
      if (el && !el.closest(".dock")) offenders.add(`${el.className || el.tagName}@${y}`);
    }
  }
  return [...offenders];
});

const cookie = await auth();
await seed(cookie);

const browser = await puppeteer.launch({ headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, hasTouch: true, isMobile: true, deviceScaleFactor: 3 });
await page.setCookie({ ...cookie, domain: COOKIE_DOMAIN, path: "/" });
await page.goto(ORIGIN, { waitUntil: "networkidle0" });
await page.reload({ waitUntil: "networkidle0" });
await page.waitForSelector(".dock", { timeout: 15000 });
await page.waitForSelector(".task-row", { timeout: 15000 });
await page.waitForSelector(".habit-row", { timeout: 15000 });

try {
  // ---- the document itself cannot scroll ---------------------------------
  const doc = await page.evaluate(() => {
    const de = document.documentElement;
    window.scrollTo(0, 5000);
    return { scrollY: window.scrollY, overflowsBy: de.scrollHeight - de.clientHeight };
  });
  check("the document does not scroll at all", doc.scrollY === 0 && doc.overflowsBy === 0,
    `scrollY ${doc.scrollY}, overflows by ${doc.overflowsBy}px`);

  // ---- the app bar is the last thing on screen ---------------------------
  const dock = await page.evaluate(() => {
    const d = document.querySelector(".dock");
    const r = d.getBoundingClientRect();
    return { position: getComputedStyle(d).position, gap: Math.round(window.innerHeight - r.bottom) };
  });
  check("the app bar sits in flow, flush with the bottom edge",
    dock.position === "static" && dock.gap === 0, `${dock.position}, ${dock.gap}px gap`);

  // ---- THE bug he photographed -------------------------------------------
  const below = await paintedBelowDock(page);
  check("nothing is painted below the app bar", below.length === 0,
    below.length ? below.slice(0, 6).join(", ") : "clear at every pixel row");

  // ---- the card list is the scroller, and it still works -----------------
  const grid = await page.evaluate(() => {
    const g = document.querySelector(".grid");
    const before = g.scrollTop;
    g.scrollTop = 99999;
    return {
      overflowY: getComputedStyle(g).overflowY,
      alignContent: getComputedStyle(g).alignContent,
      moved: g.scrollTop - before,
    };
  });
  check("the card list scrolls instead", grid.overflowY === "auto" && grid.moved > 0,
    `overflow-y: ${grid.overflowY}, moved ${grid.moved}px`);
  check("cards size to their content rather than stretching to fill",
    grid.alignContent === "start", `align-content: ${grid.alignContent}`);

  // ---- no card paints outside its own box --------------------------------
  //
  // He photographed this one too: the Habits card's rows drawn straight
  // through the Tasks card below them, and both cards' footers stacked on top
  // of each other at the bottom of the list. The cause was `min-height: 0`
  // on .card, which removes a grid item's automatic minimum size and so let
  // the grid's auto rows size a card SMALLER than its content once .grid
  // became a fixed-height scroller.
  //
  // Rects here, not elementFromPoint -- the opposite choice from the check
  // above, and deliberately. That one asks what is PAINTED in a region; this
  // one asks where the layout PUT things. A card whose content reaches past
  // its own border box is wrong whether or not something else happens to be
  // covering the evidence.
  const spills = await page.evaluate(() => {
    const out = [];
    for (const card of document.querySelectorAll(".card")) {
      const bottom = card.getBoundingClientRect().bottom;
      let deepest = bottom;
      for (const d of card.querySelectorAll("*")) {
        const r = d.getBoundingClientRect();
        if (r.height > 0 && r.bottom > deepest) deepest = r.bottom;
      }
      const by = Math.round(deepest - bottom);
      if (by > 1) out.push(`${card.dataset.card} by ${by}px`);
    }
    return out;
  });
  check("no card's content paints outside the card",
    spills.length === 0, spills.join(", ") || "every card contains its own rows");

  // ---- and still nothing below the bar at the very end of the list -------
  const belowEnd = await paintedBelowDock(page);
  check("still nothing below the app bar with the list scrolled to its end",
    belowEnd.length === 0, belowEnd.length ? belowEnd.slice(0, 6).join(", ") : "clear");

  // ---- zoom: the viewport meta -------------------------------------------
  const meta = await page.evaluate(() => document.querySelector('meta[name="viewport"]').content);
  check("the viewport meta refuses scaling",
    meta.includes("maximum-scale=1") && meta.includes("user-scalable=no"), meta);

  // ---- zoom: double-tap ---------------------------------------------------
  const touchAction = await page.evaluate(() => getComputedStyle(document.body).touchAction);
  check("double-tap zoom is off", touchAction === "manipulation", `touch-action: ${touchAction}`);

  // ---- zoom: pinch --------------------------------------------------------
  // gesturestart is WebKit-only and never fires in Chrome, so this asserts the
  // listener is installed and cancels -- which is the part that can regress.
  const pinch = await page.evaluate(() => {
    const e = new Event("gesturestart", { bubbles: true, cancelable: true });
    document.dispatchEvent(e);
    return e.defaultPrevented;
  });
  check("pinch zoom is cancelled", pinch === true, `defaultPrevented: ${pinch}`);

  // ---- zoom: the one that actually bit ------------------------------------
  // iOS zooms the page in when you focus a control under 16px, and does not
  // zoom back out afterwards. Every control in this app was 0.85rem/13.6px.
  const smallOnDash = await page.evaluate(() => {
    const bad = [];
    for (const el of document.querySelectorAll("input, select, textarea")) {
      if (el.type === "checkbox" || el.type === "radio") continue;
      const px = parseFloat(getComputedStyle(el).fontSize);
      if (px < 16) bad.push(`${el.className || el.tagName}: ${px}px`);
    }
    return bad;
  });
  check("no dashboard control small enough to make iOS zoom on focus",
    smallOnDash.length === 0, smallOnDash.join(", ") || "all >= 16px");

  // The dashboard renders exactly one <select>. Every other control lives
  // inside a form that has to be opened -- and those carry the classes that
  // out-specify a bare element selector, so they are precisely the ones a
  // specificity mistake misses.
  await page.evaluate(() => document.querySelector('.tile[data-app="calendar"]').click());
  await page.waitForSelector(".calendar-panel", { timeout: 15000 });
  await page.evaluate(() => document.querySelector(".calendar-add").click());
  await page.waitForSelector(".calendar-sheet", { timeout: 15000 });

  const inForm = await page.evaluate(() => {
    const bad = [];
    let n = 0;
    const sel = ".calendar-sheet input, .calendar-sheet select, .calendar-sheet textarea";
    for (const el of document.querySelectorAll(sel)) {
      if (el.type === "checkbox" || el.type === "radio") continue;
      n += 1;
      const px = parseFloat(getComputedStyle(el).fontSize);
      if (px < 16) bad.push(`${el.className || el.tagName}: ${px}px`);
    }
    return { n, bad };
  });
  check("no form control small enough to make iOS zoom on focus",
    inForm.n > 0 && inForm.bad.length === 0,
    `${inForm.n} controls, ${inForm.bad.join(", ") || "all >= 16px"}`);

  // ---- an open form must not make the page scrollable again --------------
  const formScroll = await page.evaluate(() => {
    const de = document.documentElement;
    return { down: de.scrollHeight - de.clientHeight, across: de.scrollWidth - de.clientWidth };
  });
  check("an open form does not make the page scroll in either direction",
    formScroll.down === 0 && formScroll.across === 0,
    `${formScroll.down}px down, ${formScroll.across}px across`);

  // ---- the dashboard holds still behind an open app ----------------------
  const behind = await page.evaluate(() => {
    const g = document.querySelector(".grid");
    const before = g.scrollTop;
    g.scrollTop = 5000;
    window.scrollTo(0, 5000);
    return { gridMoved: g.scrollTop !== before, windowMoved: window.scrollY !== 0 };
  });
  check("the dashboard cannot scroll behind an open app",
    !behind.gridMoved && !behind.windowMoved,
    `grid moved: ${behind.gridMoved}, window moved: ${behind.windowMoved}`);
} finally {
  await browser.close();
}

const passed = results.filter((r) => r.pass).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
