import { appLink } from "./app-link.js";
// Today's training entry sheet. Gym and Bodyweight deliberately share the
// same focused surface: the switch changes the kind of training, not the
// amount of navigation or history shown around it.

import {
  createBodyweightModel,
  createGymModel,
  GymValidationError,
  isComplete,
} from "../core/gym-model.js";
import { todayCivil } from "../core/civil.js";
import { lineIcon } from "./line-icon.js";

function gymDay() {
  return todayCivil(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone, "00:00");
}

function readableDay(day) {
  return new Date(`${day}T12:00:00`).toLocaleDateString(undefined, {
    weekday: "short", month: "short", day: "numeric",
  });
}

// A daily entry should read as one quick scan, not a surprise stack. Five
// sets still fit across the phone card; beyond that, split them as evenly as
// possible into exactly two matching-width rows.
export function setsPerRow(setCount) {
  return setCount <= 5 ? setCount : Math.ceil(setCount / 2);
}

export function showsLastDone(kind) {
  return kind === "gym";
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function mountGym(root, { store, features }) {
  const models = { gym: createGymModel(store), bodyweight: createBodyweightModel(store) };
  let mode = features?.gym === false ? "bodyweight" : "gym";
  let day = gymDay();
  let closed = false;
  const writes = new Map();

  root.textContent = "";
  const overlay = el("div", "gym-overlay");
  const panel = el("section", "gym-panel");
  const head = el("header", "gym-head");
  const heading = el("div", "gym-heading");
  heading.append(el("h1", "gym-title", "Today’s workout"));
  head.append(heading, appLink("settings/gym", "settings", "Gym settings"));

  const body = el("div", "gym-body");
  const switcher = el("div", "gym-switch");
  switcher.setAttribute("role", "group");
  switcher.setAttribute("aria-label", "Training type");
  const gymButton = el("button", "gym-switch-option", "Gym");
  const bodyweightButton = el("button", "gym-switch-option", "Bodyweight");
  for (const button of [gymButton, bodyweightButton]) button.type = "button";
  switcher.append(gymButton, bodyweightButton);
  const list = el("div", "gym-list");
  const status = el("p", "gym-status");
  status.setAttribute("role", "status");
  if (features?.gym !== false && features?.bodyweight !== false) body.append(switcher);
  body.append(list, status);
  panel.append(head, body);
  overlay.append(panel);
  root.append(overlay);

  function setStatus(message = "", error = false) {
    status.className = error ? "gym-status gym-status-error" : "gym-status";
    status.textContent = message;
  }

  function updateSwitch() {
    gymButton.classList.toggle("gym-switch-option-active", mode === "gym");
    bodyweightButton.classList.toggle("gym-switch-option-active", mode === "bodyweight");
    gymButton.setAttribute("aria-pressed", String(mode === "gym"));
    bodyweightButton.setAttribute("aria-pressed", String(mode === "bodyweight"));
  }

  function markComplete(header, complete) {
    const existing = header.querySelector(".gym-complete");
    if (complete && !existing) {
      const mark = el("span", "gym-complete");
      mark.append(lineIcon("check", 20));
      mark.setAttribute("aria-label", "All sets complete");
      header.append(mark);
    }
    if (!complete && existing) existing.remove();
  }

  function inputFor(exercise, set, setIndex, field, header) {
    const wrap = el("label", "gym-field");
    const labels = { weight: "Pounds", reps: "Reps", difficulty: "Difficulty" };
    const input = document.createElement("input");
    input.className = "gym-input";
    input.type = "number";
    input.min = field === "weight" ? "0" : "1";
    input.max = field === "difficulty" ? "10" : "";
    input.step = field === "weight" ? "any" : field === "difficulty" ? "0.5" : "1";
    input.inputMode = field === "weight" || field === "difficulty" ? "decimal" : "numeric";
    input.value = set[field] === "" ? "" : String(set[field]);
    if (set[field] === "" && exercise.previousSets[setIndex]?.[field] !== "") {
      input.placeholder = String(exercise.previousSets[setIndex][field]);
    }
    input.setAttribute("aria-label", `${exercise.name}, set ${setIndex + 1}, ${labels[field].toLowerCase()}`);
    input.addEventListener("input", () => {
      exercise.sets[setIndex][field] = input.value === "" ? "" : Number(input.value);
      markComplete(header, isComplete(exercise.sets, {
        needsWeight: exercise.weightEnabled,
        requireDifficulty: exercise.difficultyEnabled,
      }));
      const key = `${mode}:${exercise.id}`;
      const previous = writes.get(key) || Promise.resolve();
      const write = previous.catch(() => {}).then(() => models[mode].saveSet(exercise.id, day, setIndex, field, input.value));
      writes.set(key, write);
      write.catch((error) => {
        if (error instanceof GymValidationError) setStatus(error.message, true);
        else setStatus("Couldn’t save that set. Try again.", true);
      });
    });
    wrap.append(el("span", "gym-field-label", labels[field]), input);
    return wrap;
  }

  function exerciseView(exercise) {
    const section = el("section", "gym-exercise");
    const header = el("div", "gym-exercise-head");
    header.append(el("h2", "gym-exercise-name", exercise.name));
    markComplete(header, isComplete(exercise.sets, {
      needsWeight: exercise.weightEnabled,
      requireDifficulty: exercise.difficultyEnabled,
    }));

    const sets = el("div", "gym-sets");
    const columns = setsPerRow(exercise.sets.length);
    sets.style.setProperty("--gym-set-columns", String(columns));
    for (let rowStart = 0; rowStart < exercise.sets.length; rowStart += columns) {
      const row = el("div", "gym-set-row");
      exercise.sets.slice(rowStart, rowStart + columns).forEach((set, rowIndex) => {
        const index = rowStart + rowIndex;
        const column = el("div", "gym-set");
        column.append(el("h3", "gym-set-title", `Set ${index + 1}`));
        if (exercise.weightEnabled) column.append(inputFor(exercise, set, index, "weight", header));
        column.append(inputFor(exercise, set, index, "reps", header));
        if (exercise.difficultyEnabled) column.append(inputFor(exercise, set, index, "difficulty", header));
        row.append(column);
      });
      sets.append(row);
    }
    section.append(header, sets);
    if (showsLastDone(mode)) {
      section.append(el("p", "gym-last-done", exercise.lastDone ? `Last time done: ${readableDay(exercise.lastDone)}` : "Not done yet"));
    }
    return section;
  }

  async function refresh() {
    day = gymDay();
    updateSwitch();
    setStatus();
    const exercises = await models[mode].load(day);
    list.textContent = "";
    if (!exercises.length) {
      const name = mode === "gym" ? "Gym" : "Bodyweight";
      list.append(el("p", "gym-empty", `No ${name} exercises yet.`), appLink("settings/gym", "settings", "Add exercises", true));
      return;
    }
    for (const exercise of exercises) list.append(exerciseView(exercise));
  }

  gymButton.addEventListener("click", () => {
    if (mode !== "gym") { mode = "gym"; refresh().catch(() => setStatus("Couldn’t load today’s workout. Reload to try again.", true)); }
  });
  bodyweightButton.addEventListener("click", () => {
    if (mode !== "bodyweight") { mode = "bodyweight"; refresh().catch(() => setStatus("Couldn’t load today’s workout. Reload to try again.", true)); }
  });

  function onKeydown(event) {
    if (event.key === "Escape") location.hash = "";
  }
  document.addEventListener("keydown", onKeydown);
  function onSyncApplied() {
    refresh().catch(() => setStatus("Couldn’t refresh today’s workout. Reload to try again.", true));
  }
  window.addEventListener("samuelos-sync-applied", onSyncApplied);

  const now = new Date();
  const nextMidnight = new Date(now);
  nextMidnight.setHours(24, 0, 1, 0);
  const midnightTimer = setTimeout(() => {
    if (!closed) refresh().catch(() => setStatus("Couldn’t load today’s workout. Reload to try again.", true));
  }, nextMidnight.getTime() - now.getTime());

  refresh().catch(() => setStatus("Couldn’t load today’s workout. Reload to try again.", true));
  return () => {
    closed = true;
    clearTimeout(midnightTimer);
    document.removeEventListener("keydown", onKeydown);
    window.removeEventListener("samuelos-sync-applied", onSyncApplied);
  };
}
