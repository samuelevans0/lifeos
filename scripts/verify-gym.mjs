// Exercises the real Training overlay against local Wrangler. Every check uses
// the screen rather than only the model: the Gym/Bodyweight switch, ghost
// values, per-set difficulty, delayed completion mark, and desktop layout all
// need a browser to prove.

import puppeteer from "puppeteer";
import path from "node:path";
import { addDays, todayCivil } from "../client/core/civil.js";
import { getAuthenticatedCookie } from "./shot.mjs";

const ORIGIN = process.env.SOS_ORIGIN || "http://localhost:8787";
const day = todayCivil(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone, "00:00");
const previousDay = addDays(day, -1);

function row(id, type, body, offset) {
  return { id, type, body: JSON.stringify(body), updated_at: Date.now() + offset, device_id: "verify-gym", deleted: 0 };
}

async function main() {
  const cookie = await getAuthenticatedCookie(ORIGIN);
  const headers = { "content-type": "application/json", origin: ORIGIN, cookie: `sos_session=${cookie}` };
  const existing = await (await fetch(`${ORIGIN}/api/sync?since=0&limit=500`, { headers })).json();
  const baseline = Date.now() - 1000;
  const cleanup = (existing.rows || [])
    .filter((item) => item.id.startsWith("verify-gym-") || item.id.includes(":verify-gym-"))
    .map((item, index) => ({ id: item.id, type: item.type, body: "{}", updated_at: baseline + index, device_id: "verify-gym", deleted: 1 }));
  const bench = "verify-gym-bench";
  const pull = "verify-gym-pull";
  const pushup = "verify-bodyweight-pushup";
  const rows = [...cleanup,
    row(bench, "gym_exercise", { name: "Bench press", order: 0, setCount: 3, difficultyEnabled: true, archived: false }, cleanup.length + 1),
    row(pull, "gym_exercise", { name: "Lat pulldowns", order: 1, setCount: 3, difficultyEnabled: true, archived: false }, cleanup.length + 2),
    row(pushup, "bodyweight_exercise", { name: "Push-ups", order: 0, setCount: 2, difficultyEnabled: false, archived: false }, cleanup.length + 3),
    row(`gym-log:${bench}:${previousDay}`, "gym_log", {
      exerciseId: bench, day: previousDay,
      sets: [{ weight: 135, reps: 8, difficulty: 7 }, { weight: 145, reps: 8, difficulty: 8 }, { weight: 155, reps: 6, difficulty: 9 }],
    }, cleanup.length + 4),
  ];
  const seed = await fetch(`${ORIGIN}/api/sync`, { method: "POST", headers, body: JSON.stringify({ rows }) });
  if (!seed.ok) throw new Error(`seed ${seed.status}`);

  const browser = await puppeteer.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.setCookie({ name: "sos_session", value: cookie, domain: new URL(ORIGIN).hostname, path: "/" });
    await page.goto(`${ORIGIN}/#/gym`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".gym-exercise", { timeout: 10000 });
    const initial = await page.evaluate(() => ({
      dock: document.querySelectorAll(".tile").length,
      fields: document.querySelectorAll(".gym-exercise").length && document.querySelectorAll(".gym-exercise")[0].querySelectorAll(".gym-input").length,
      complete: document.querySelectorAll(".gym-complete").length,
      placeholder: document.querySelector(".gym-input")?.getAttribute("placeholder"),
      last: document.querySelector(".gym-last-done")?.textContent,
      title: document.querySelector(".gym-title")?.textContent,
      titleHeight: document.querySelector(".gym-title")?.getBoundingClientRect().height,
      columns: getComputedStyle(document.querySelector(".gym-list")).gridTemplateColumns.split(" ").length,
    }));
    if (initial.dock !== 6 || initial.fields !== 9 || initial.complete !== 0 || initial.placeholder !== "135" || !initial.last?.startsWith("Last time done:") || initial.title !== "Today’s workout" || initial.titleHeight < 20 || initial.columns < 2) {
      throw new Error(`initial Gym state wrong: ${JSON.stringify(initial)}`);
    }

    const firstExerciseInputs = await page.$$(".gym-exercise:first-of-type .gym-input");
    for (const [index, value] of ["135", "8", "7.5", "145", "8", "8", "155", "6", "9"].entries()) await firstExerciseInputs[index].type(value);
    await page.waitForFunction(() => document.querySelectorAll(".gym-complete").length === 1, { timeout: 10000 });
    const noExtras = await page.evaluate(() => !document.querySelector(".gym-panel [class*='tab'], .gym-panel [class*='history'], .gym-panel [class*='plan']"));
    if (!noExtras) throw new Error("Gym showed unrequested navigation.");
    await page.screenshot({ path: "work/gym-desktop.png" });
    await page.click(".gym-switch-option:last-child");
    await page.waitForFunction(() => document.querySelector(".gym-kicker")?.textContent === "Training" && document.querySelectorAll(".gym-exercise").length === 1);
    const bodyweight = await page.evaluate(() => ({
      fields: document.querySelectorAll(".gym-input").length,
      labels: [...document.querySelectorAll(".gym-field-label")].map((node) => node.textContent),
    }));
    if (bodyweight.fields !== 2 || bodyweight.labels.some((label) => label === "Pounds" || label.startsWith("Difficulty"))) {
      throw new Error(`Bodyweight state wrong: ${JSON.stringify(bodyweight)}`);
    }
    console.log("PASS Training desktop: Gym has difficulty and a delayed check; Bodyweight has reps only when difficulty is off");

    await page.goto(`${ORIGIN}/#/settings`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => [...document.querySelectorAll(".settings-section-heading")]
      .some((heading) => heading.textContent === "Gym exercises"), { timeout: 10000 });
    const importHeading = await page.evaluate(() => [...document.querySelectorAll(".settings-section-heading")]
      .find((heading) => heading.textContent === "Import Obsidian notes"));
    const bodyweightHeading = await page.evaluate(() => [...document.querySelectorAll(".settings-section-heading")]
      .find((heading) => heading.textContent === "Bodyweight exercises"));
    if (!importHeading || !bodyweightHeading) throw new Error("Settings did not show the exercise lists and Obsidian import section.");
    await page.$eval(".settings-section-heading", () => {}); // Ensure the Settings panel is mounted before finding its file control.
    const chooser = await page.$(".settings-file-input");
    await chooser.uploadFile(path.resolve("tests/fixtures/obsidian-phone-note.md"));
    await page.waitForFunction(() => [...document.querySelectorAll(".settings-success")]
      .some((message) => message.textContent === "1 note imported."), { timeout: 10000 });
    await page.evaluate((heading) => [...document.querySelectorAll(".settings-section-heading")]
      .find((node) => node.textContent === heading)?.scrollIntoView({ block: "start" }), "Import Obsidian notes");
    await page.screenshot({ path: "work/settings-import-desktop.png" });
    console.log("PASS Settings: Gym and Bodyweight lists plus Markdown import are present; selected Markdown imports as a note");
  } finally {
    await browser.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
