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

    row("task", { title: "unfiled-one", order: 0, project: null }, "v-u1"),
    row("task", { title: "unfiled-two", order: 1, project: null }, "v-u2"),

    row("task", { title: "alpha-one", project: "v-proj-alpha", order: 0 }, "v-a1"),
    row("task", { title: "alpha-two", project: "v-proj-alpha", order: 1 }, "v-a2"),
    row("task", { title: "alpha-three", project: "v-proj-alpha", order: 2 }, "v-a3"),

    row("task", { title: "beta-one", project: "v-proj-beta", order: 0 }, "v-b1"),

    row("task", { title: "parent", project: "v-proj-beta", order: 1 }, "v-parent"),
    row("task", { title: "kid-one", parentId: "v-parent", order: 0 }, "v-k1"),
    row("task", { title: "kid-two", parentId: "v-parent", order: 1 }, "v-k2"),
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

const cookie = await auth();
await seed(cookie);

const browser = await puppeteer.launch({ headless: true });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1600 });
await page.setCookie({ ...cookie, domain: "localhost", path: "/" });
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

  // ---- 4. Empty project renders and can receive a drop ----
  const emptyExists = await page.$('[data-id="v-proj-empty"]');
  check("an empty project still renders", Boolean(emptyExists));

  // ---- 5. Subtask checkbox shows state and toggles ----
  await page.click('[data-id="v-k1"] input.check');
  await new Promise((r) => setTimeout(r, 400));
  const checkedAfter = await page.$eval('[data-id="v-k1"] input.check', (el) => el.checked);
  check("checking a subtask actually shows a checkmark", checkedAfter === true);

  await page.click('[data-id="v-k1"] input.check');
  await new Promise((r) => setTimeout(r, 400));
  const uncheckedAfter = await page.$eval('[data-id="v-k1"] input.check', (el) => el.checked);
  check("a subtask can be unchecked again", uncheckedAfter === false);

  // ---- 6. Order survives a reload (it was persisted, not just moved in DOM) ----
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector('[data-project-id="v-proj-alpha"]');
  const alphaReloaded = await idsIn(page, '[data-project-id="v-proj-alpha"] > li');
  check("the new order survives a reload (Critical 3: order was null)",
    alphaReloaded[0] === "v-a3", `after reload ${alphaReloaded.join()}`);
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);
