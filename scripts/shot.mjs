// Authenticated screenshot helper for local dev, adapted from the proven
// ../Undercut/scripts/shot.mjs pattern: POST setup, fall back to login on
// 409, pull the session cookie off the response, send it back on `goto`.
//
// SamuelOS differs from that reference in one way: the server never sees a
// raw password. The client derives a PBKDF2 `authToken` first (same
// function production login uses -- see client/core/auth.js, Task 13) and
// sends only that.
//
// Usage: node scripts/shot.mjs "/" out.png [--width=1440] [--height=900]
//   [--scroll-into=<CSS selector>] [--reload]
// On Git Bash, prefix with MSYS_NO_PATHCONV=1 -- confirmed to mangle a bare
// "/" route into a Windows path (e.g. "/C:/Program Files/Git/"), not just a
// "#"-prefixed hash route as originally noted here.
//
// --scroll-into exists because internally-scrolling panels (Settings'
// .settings-panel, capped at `max-height: min(42rem, 90vh)` in
// public/app.css) don't grow with a taller --height once the viewport
// clears that cap -- the only way to get a below-the-fold control into a
// fixed-size screenshot is to scroll the panel itself before capturing, not
// the page.
//
// --reload exists because Habits/Tasks mount from IndexedDB exactly once,
// synchronously, when the shell paints (client/main.js's habitsCard()/
// tasksCard()) -- on a browser profile with nothing local yet, that first
// paint runs before the sync engine's first pull has written anything to
// IndexedDB, and nothing re-renders the card afterward when the pull
// finishes. A single reload (after the first load's sync has already
// landed rows locally) makes the second mount's own load() read data that
// is now already there, the same steady state any real second app open
// would show -- not a workaround specific to this script's timing.
import puppeteer from "puppeteer";
import { pathToFileURL } from "node:url";
import { deriveAuthToken, randomBytes, toHex } from "../client/core/crypto.js";

const ORIGIN = process.env.SOS_ORIGIN || "http://localhost:8787";
const PASSWORD = process.env.SOS_PASSWORD || "screenshot-password-1234";

// This vault only ever gates local screenshot runs -- there is no reason to
// pay production's 600,000-iteration PBKDF2 cost (client/core/auth.js) on
// every invocation. Setup chooses this count and stores it; a later login
// (the 409 fallback below) reads it back from /api/kdf rather than assuming
// it, exactly like real login does.
const KDF_ITERATIONS = 1000;

const args = process.argv.slice(2);
const route = args[0] ?? "/";
const output = args[1] ?? "shot.png";
const width = parseInt(args.find((a) => a.startsWith("--width="))?.split("=")[1] ?? "1440", 10);
const height = parseInt(args.find((a) => a.startsWith("--height="))?.split("=")[1] ?? "900", 10);
const scrollInto = args.find((a) => a.startsWith("--scroll-into="))?.split("=").slice(1).join("=");
const reload = args.includes("--reload");

async function authenticate(origin = ORIGIN) {
  // The origin header matters: the app rejects cross-origin writes
  // (src/lib/http.js checkOrigin).
  const headers = { "content-type": "application/json", origin };

  const kdfSalt = toHex(randomBytes(16));
  const authToken = await deriveAuthToken(PASSWORD, kdfSalt, KDF_ITERATIONS);

  let res = await fetch(`${origin}/api/setup`, {
    method: "POST",
    headers,
    body: JSON.stringify({ authToken, kdfSalt, kdfIterations: KDF_ITERATIONS }),
  });

  if (res.status === 409) {
    // Already claimed by an earlier run in this dev session -- log in
    // instead, deriving against the salt/iterations the server actually
    // stored rather than the constants above.
    const kdfRes = await fetch(`${origin}/api/kdf`);
    const kdf = await kdfRes.json();
    const loginToken = await deriveAuthToken(PASSWORD, kdf.kdfSalt, kdf.kdfIterations);
    res = await fetch(`${origin}/api/login`, {
      method: "POST",
      headers,
      body: JSON.stringify({ authToken: loginToken }),
    });
  }

  if (!res.ok) throw new Error(`auth failed: ${res.status} ${await res.text()}`);

  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) throw new Error("no set-cookie header in the auth response");
  const [name, value] = setCookie.split(";")[0].split("=");
  return { name, value };
}

// Reusable by other scripts (e.g. scripts/verify-tempmail.mjs) that need an
// authenticated session cookie without reimplementing the setup/login-409
// dance above. Returns just the cookie value, matching the "sos_session"
// name src/lib/session.js always uses -- callers that need the name too can
// call authenticate() directly, but none currently do.
export async function getAuthenticatedCookie(origin = ORIGIN) {
  const { value } = await authenticate(origin);
  return value;
}

async function main() {
  const { name, value } = await authenticate();
  const browser = await puppeteer.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width, height });
    await page.setCookie({ name, value, domain: "localhost", path: "/" });

    const path = route.startsWith("/") || route.startsWith("#") ? route : `/${route}`;
    await page.goto(`${ORIGIN}${path}`, { waitUntil: "networkidle2", timeout: 30000 });
    await page.waitForSelector("#root .card", { timeout: 10000 });
    if (reload) {
      // See the file-level comment on --reload: give the first load's sync
      // pull a moment to finish writing to IndexedDB, then reload so the
      // second mount reads what's now already local.
      await new Promise((r) => setTimeout(r, 2000));
      await page.reload({ waitUntil: "networkidle2", timeout: 30000 });
      await page.waitForSelector("#root .card", { timeout: 10000 });
    }
    if (scrollInto) {
      await page.waitForSelector(scrollInto, { timeout: 10000 });
      await page.evaluate((sel) => document.querySelector(sel)?.scrollIntoView({ block: "start" }), scrollInto);
    }
    // Let layout/fonts (and the scroll above, if any) settle before capturing.
    await new Promise((r) => setTimeout(r, 300));
    await page.screenshot({ path: output, fullPage: false });
    console.log(`saved ${output} (${width}x${height})`);
  } finally {
    await browser.close();
  }
}

// Only run the screenshot flow when this file is executed directly (`node
// scripts/shot.mjs ...`), not when it's imported for getAuthenticatedCookie.
// pathToFileURL (not a hand-rolled `file://` + path swap) so this also works
// on Windows, where import.meta.url is `file:///C:/...` -- three slashes,
// not two, ahead of a drive letter.
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  await main();
}
