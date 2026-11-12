// The Settings screen (Task 16), reached from the dock's ST tile
// (client/main.js). Rendered as an overlay on top of the dashboard rather
// than a full shell remount -- client/main.js's wireSync() (Task 15A) holds
// closures tied to the ONE shell DOM tree it wires the sync-status text
// into, and tearing that tree down on every navigation would silently stop
// the sync indicator from ever updating again after the first trip through
// Settings. An overlay leaves the dashboard (and wireSync's element
// references) untouched.
//
// Six sections: five of the six from spec 3.4 (change password, debrief
// time/on-off, manage habits, backup export/import, active sessions) plus
// Notifications (Task 19). Backup's actual section body lives in
// client/ui/backup.js (Task 17) and is only composed in here. Spec 3.4
// calls the habits one "manage habit pauses"; it is now "Manage habits",
// because unarchiving lives there too -- an archived habit is filtered out
// of the Habits card by construction, so this is the only screen left that
// can offer a way back.
//
// Day boundary (spec 3.4's sixth section) was removed in the final
// whole-branch review (item 6): it persisted a `dayBoundary` value that
// nothing read back -- three independent hardcoded "00:00" literals
// (habits.js, tasks.js, this file's own currentToday(), plus
// src/debrief.js's default parameter) computed "today" regardless of what
// the control saved. A control that visibly saves and silently does
// nothing is worse than no control. Threading the value through instead
// was the other option on the table, but it is a genuinely cross-cutting
// change (every todayCivil call site on both the client and the server,
// including a new way for the server to learn the value at all, since
// debrief_state has no column for it) -- exactly the kind of change that
// must not be half-done under time pressure. Deferred to Phase 2 rather
// than rushed.
//
// The one design point that matters (see the task brief and spec 2.4's
// comment on debrief_state): the debrief time is written to TWO places --
// the local, encrypted-free `settings` record (UI state, synced like any
// other record) and the server's `debrief_state` row via
// POST /api/debrief-settings (what the cron tick actually reads). If they
// ever disagree, debrief_state is what fires. So the debrief section's
// displayed time/enabled/timezone always come from a GET to the server,
// NEVER from the local settings record -- showing a locally-cached value
// that could silently differ from what will actually fire would be worse
// than not showing a settings screen at all.
//
// Same CSP-driven discipline as habits.js/tasks.js: no innerHTML (all text
// via textContent), no inline style="..." (CSSOM/classes only, and this
// file uses classes exclusively), every handler wired with addEventListener.
import { createHabitsModel, HabitValidationError } from "../core/habits-model.js";
import { createBodyweightModel, createGymModel, GymValidationError } from "../core/gym-model.js";
import { createNotesModel } from "../core/notes-model.js";
import { importNoteSources, NotesImportError, readNoteSources } from "../core/notes-import.js";
import { buildBackupSection } from "./backup.js";
import { clearCachedInboxes } from "./mail-cache.js";
import { changePassword } from "../core/auth.js";
import { todayCivil } from "../core/civil.js";
import { isValidTime } from "../../shared/time.js";

// Singleton record id, mirroring debrief_state's own `id = 1` singleton
// shape (schema.sql) -- there is exactly one settings record, so a fixed id
// beats generating and remembering a UUID for it.
const SETTINGS_ID = "settings";
const DAY_BOUNDARY = "00:00";

function currentToday() {
  return todayCivil(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone, DAY_BOUNDARY);
}

async function readLocalSettings(store) {
  const row = await store.get(SETTINGS_ID);
  return row ? row.body : {};
}

// The morning-debrief schedule as last read this page load. Settings is
// reopened often and the answer almost never changes between two opens, so
// the second open should not stare at a gap waiting to be told the same
// thing again. Module scope, so it dies with the tab.
let lastDebriefSettings = null;

async function getDebriefSettings(fetchImpl) {
  const res = await fetchImpl("/api/debrief-settings");
  if (!res.ok) throw new Error(`debrief-settings GET failed: ${res.status}`);
  return res.json();
}

async function postDebriefSettings(fetchImpl, payload) {
  const res = await fetchImpl("/api/debrief-settings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `debrief-settings POST failed: ${res.status}`);
  }
  return res.json();
}

async function getSessions(fetchImpl) {
  const res = await fetchImpl("/api/sessions");
  if (!res.ok) throw new Error(`sessions GET failed: ${res.status}`);
  return (await res.json()).sessions;
}

async function revokeAllSessions(fetchImpl) {
  const res = await fetchImpl("/api/sessions/revoke-all", { method: "POST" });
  if (!res.ok) throw new Error(`revoke-all failed: ${res.status}`);
  return res.json();
}

// ---------------------------------------------------------------------------
// Small DOM helpers shared by every section, matching tasks.js/habits.js's
// own field-wrapper conventions.
// ---------------------------------------------------------------------------

function section(heading) {
  const wrap = document.createElement("div");
  wrap.className = "settings-section";
  const h = document.createElement("h3");
  h.className = "settings-section-heading";
  h.textContent = heading;
  wrap.append(h);
  return wrap;
}

function field(labelText) {
  const wrap = document.createElement("div");
  wrap.className = "settings-field";
  const label = document.createElement("label");
  label.className = "settings-label";
  label.textContent = labelText;
  wrap.append(label);
  return wrap;
}

function statusLine(className) {
  const p = document.createElement("p");
  p.className = className;
  p.setAttribute("role", "status");
  return p;
}

// ---------------------------------------------------------------------------
// Change password
// ---------------------------------------------------------------------------

function buildPasswordSection(fetchImpl) {
  const wrap = section("Change password");

  const form = document.createElement("form");
  form.className = "settings-form";

  const currentField = field("Current password");
  const currentInput = document.createElement("input");
  currentInput.type = "password";
  currentInput.className = "settings-input";
  currentInput.autocomplete = "current-password";
  currentInput.required = true;
  currentField.append(currentInput);

  const nextField = field("New password");
  const nextInput = document.createElement("input");
  nextInput.type = "password";
  nextInput.className = "settings-input";
  nextInput.autocomplete = "new-password";
  nextInput.required = true;
  nextField.append(nextInput);

  const confirmField = field("Confirm new password");
  const confirmInput = document.createElement("input");
  confirmInput.type = "password";
  confirmInput.className = "settings-input";
  confirmInput.autocomplete = "new-password";
  confirmInput.required = true;
  confirmField.append(confirmInput);

  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "settings-submit";
  submit.textContent = "Change password";

  const status = statusLine("settings-error");

  form.append(currentField, nextField, confirmField, submit, status);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.className = "settings-error";
    status.textContent = "";

    if (nextInput.value !== confirmInput.value) {
      status.textContent = "New passwords do not match.";
      return;
    }
    if (nextInput.value.length < 12) {
      status.textContent = "New password must be at least 12 characters.";
      return;
    }

    submit.disabled = true;
    try {
      await changePassword(currentInput.value, nextInput.value, fetchImpl);
      status.className = "settings-success";
      status.textContent = "Password changed.";
      form.reset();
    } catch (err) {
      status.className = "settings-error";
      status.textContent = err.message === "wrong-password" ? "Current password is wrong." : "Could not reach the server. Try again.";
    } finally {
      submit.disabled = false;
    }
  });

  wrap.append(form);
  return wrap;
}

// ---------------------------------------------------------------------------
// Debrief time and on/off (writes to debrief_state via the server AND the
// local `settings` record -- see the file-level comment on why the DISPLAYED
// values below only ever come from the server GET, never the local record).
// ---------------------------------------------------------------------------

function buildTimezoneInput(initialValue) {
  // Intl.supportedValuesOf is a standard built-in (no dependency) that lets
  // the owner pick from a real IANA list instead of hand-typing one --
  // falls back to a plain text field on a runtime old enough not to have it,
  // since the server validates whatever arrives either way.
  if (typeof Intl.supportedValuesOf === "function") {
    const select = document.createElement("select");
    select.className = "settings-select";
    let zones;
    try {
      zones = Intl.supportedValuesOf("timeZone");
    } catch {
      zones = [];
    }
    if (!zones.includes(initialValue)) zones = [initialValue, ...zones];
    for (const zone of zones) {
      const option = document.createElement("option");
      option.value = zone;
      option.textContent = zone;
      select.append(option);
    }
    select.value = initialValue;
    return select;
  }
  const input = document.createElement("input");
  input.type = "text";
  input.className = "settings-input";
  input.value = initialValue;
  return input;
}

function buildDebriefSection(fetchImpl, store, initial) {
  const wrap = section("Morning debrief");

  const hint = document.createElement("p");
  hint.className = "settings-hint";
  hint.textContent = "This is the server's own copy of the schedule -- the one the cron tick actually reads when deciding whether to send.";
  wrap.append(hint);

  const form = document.createElement("form");
  form.className = "settings-form";

  const enabledRow = document.createElement("label");
  enabledRow.className = "settings-toggle-row";
  const enabledInput = document.createElement("input");
  enabledInput.type = "checkbox";
  enabledInput.className = "settings-checkbox check";
  enabledInput.checked = initial.debriefEnabled;
  const enabledText = document.createElement("span");
  enabledText.textContent = "Send the morning debrief";
  enabledRow.append(enabledInput, enabledText);

  const timeField = field("Time");
  const timeInput = document.createElement("input");
  timeInput.type = "time";
  timeInput.className = "settings-input";
  timeInput.required = true;
  timeInput.value = initial.debriefTime;
  timeField.append(timeInput);

  const tzField = field("Timezone");
  const tzInput = buildTimezoneInput(initial.timezone);
  tzField.append(tzInput);

  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "settings-submit";
  submit.textContent = "Save schedule";

  const status = statusLine("settings-error");

  form.append(enabledRow, timeField, tzField, submit, status);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    status.className = "settings-error";
    status.textContent = "";

    const payload = {
      debriefTime: timeInput.value,
      debriefEnabled: enabledInput.checked,
      timezone: tzInput.value,
    };
    if (!isValidTime(payload.debriefTime)) {
      status.textContent = "Enter a time as HH:MM.";
      return;
    }

    submit.disabled = true;
    try {
      // The server row first -- it's the one that fires. Only once that
      // succeeds does the local echo get written, so a rejected (400) time
      // or zone never lands in the settings record either.
      await postDebriefSettings(fetchImpl, payload);
      const current = await readLocalSettings(store);
      await store.put("settings", SETTINGS_ID, { ...current, ...payload });
      status.className = "settings-success";
      status.textContent = "Saved.";
    } catch (err) {
      status.className = "settings-error";
      status.textContent = err.message || "Could not save the schedule.";
    } finally {
      submit.disabled = false;
    }
  });

  wrap.append(form);
  return wrap;
}

// ---------------------------------------------------------------------------
// Notifications -- the one control this task (19) adds. client/sw.js (once
// registered by client/main.js) already knows how to DISPLAY a push; this
// section is what actually creates the subscription and hands it to
// POST /api/push/subscribe (Task 18). The VAPID PUBLIC key (never the
// private one) comes from GET /api/push/vapid-key (added in this task,
// src/api/push.js) -- pushManager.subscribe() cannot construct a
// subscription without it.
//
// Review finding (final whole-branch review, item 5): spec §3.6's iOS
// requirement -- web push needs the PWA installed to the Home Screen before
// it works AT ALL on iPhone -- previously appeared only in docs/DEPLOY.md,
// which the owner (an iPhone user) never opens from inside the app. Skipping
// the install step doesn't error; the notification just never arrives, with
// nothing in the UI to say why. IOS_NOTIFICATIONS_HINT below is the same
// fact, surfaced where it's actually needed. Exported so
// tests/client/settings.test.js can pin its wording without a live DOM.
// ---------------------------------------------------------------------------

export const IOS_NOTIFICATIONS_HINT =
  "On iPhone, this only works after installing to the Home Screen (Share -> Add to Home Screen) and opening it from there -- Safari itself cannot receive push.";

// pushManager.subscribe()'s applicationServerKey wants raw bytes, and the
// server hands back the VAPID public key as base64url (the same encoding
// src/lib/webpush.js uses everywhere else in this codebase) -- this is the
// standard decode for that shape, no dependency needed.
function urlBase64ToUint8Array(base64url) {
  const padded = base64url + "=".repeat((4 - (base64url.length % 4)) % 4);
  const base64 = padded.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

async function getVapidPublicKey(fetchImpl) {
  const res = await fetchImpl("/api/push/vapid-key");
  if (!res.ok) throw new Error(`vapid-key GET failed: ${res.status}`);
  return (await res.json()).vapidPublicKey;
}

export async function postSubscription(fetchImpl, path, subscription) {
  const res = await fetchImpl(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(subscription.toJSON ? subscription.toJSON() : subscription),
  });
  if (!res.ok) throw new Error(`${path} failed: ${res.status}`);
}

export async function saveSubscriptionForAllAlerts(fetchImpl, subscription) {
  await Promise.all([
    postSubscription(fetchImpl, "/api/push/subscribe", subscription),
    postSubscription(fetchImpl, "/api/mail/push/subscribe", subscription),
  ]);
}

// Reuses an existing subscription if the browser already has one (e.g. the
// owner clicks the button again after a reload) rather than asking the push
// service for a second one -- getSubscription() is the standard way to
// check. Still POSTs it either way: addPushSubscription (src/db/push.js)
// upserts on the unique endpoint, so re-sending an unchanged subscription is
// a no-op, and this is the only path that confirms the *server* actually
// has a copy, not just the browser.
// navigator.serviceWorker.ready never rejects and never resolves on its own
// if registration failed (a fetch of sw.js 404ing, an insecure context, a
// stale worker stuck in "redundant") -- it just hangs forever, and the
// button above stayed disabled with no message (review finding). Racing it
// against a plain timeout is the only way to turn "nothing ever happens" into
// a visible failure. Exported and deliberately dependency-free (setTimeout
// and Promise.race only) so tests/client/settings.test.js can pin the
// rejection behavior directly, without a real ServiceWorkerGlobalScope.
export function withTimeout(promise, ms, message) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

const SERVICE_WORKER_READY_TIMEOUT_MS = 8000;

async function enableNotifications(fetchImpl) {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    throw new Error("not-supported");
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("permission-denied");

  const registration = await withTimeout(
    navigator.serviceWorker.ready,
    SERVICE_WORKER_READY_TIMEOUT_MS,
    "service-worker-timeout",
  );
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    const vapidPublicKey = await getVapidPublicKey(fetchImpl);
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
    });
  }
  // There is one browser permission and one PushSubscription for this
  // installed app. The two server tables exist because the morning brief and
  // mail have separate delivery rules, not because the phone needs to opt in
  // twice. Register the same subscription with both: otherwise Mail's own
  // switch can say it is on while its table has no destinations at all.
  await saveSubscriptionForAllAlerts(fetchImpl, subscription);
}

function buildNotificationsSection(fetchImpl) {
  const wrap = section("Notifications");
  // Same convention buildBackupSection (client/ui/backup.js) already
  // established for its own mount point -- a stable selector for anything
  // that needs to find this section specifically (e.g. scripts/shot.mjs's
  // --scroll-into, used to keep the "Enable notifications" button inside
  // the frame of a fixed-viewport screenshot; the panel's own max-height is
  // capped in public/app.css regardless of viewport height, so a taller
  // --height alone can't bring it into view).
  wrap.dataset.section = "notifications";

  const hint = document.createElement("p");
  hint.className = "settings-hint";
  hint.textContent = "Turns the morning debrief above into a push notification on this device.";
  wrap.append(hint);

  const iosHint = document.createElement("p");
  iosHint.className = "settings-hint";
  iosHint.textContent = IOS_NOTIFICATIONS_HINT;
  wrap.append(iosHint);

  const button = document.createElement("button");
  button.type = "button";
  button.className = "settings-submit";
  button.textContent = "Enable notifications";

  const status = statusLine("settings-error");

  // Rule (this task's brief): addEventListener only, NEVER a bare
  // `button.onclick = enablePush` assignment -- an imported/bound handler
  // assigned that way throws at RENDER time, not click time, and blanks
  // this whole overlay. That's the exact bug Undercut shipped and caught in
  // review; addEventListener has no such failure mode.
  button.addEventListener("click", async () => {
    status.className = "settings-error";
    status.textContent = "";
    button.disabled = true;
    try {
      await enableNotifications(fetchImpl);
      status.className = "settings-success";
      status.textContent = "Notifications enabled.";
    } catch (err) {
      status.className = "settings-error";
      if (err.message === "not-supported") status.textContent = "This browser doesn't support push notifications.";
      else if (err.message === "permission-denied") status.textContent = "Notification permission was denied.";
      else if (err.message === "service-worker-timeout")
        status.textContent = "The service worker never became ready. Reload the page and try again.";
      else status.textContent = "Could not enable notifications. Try again.";
    } finally {
      button.disabled = false;
    }
  });

  wrap.append(button, status);
  return wrap;
}

// ---------------------------------------------------------------------------
const MONTHS_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

// "Frozen until 24 Aug", never bare "Frozen". The whole reason indefinite
// freezes were removed is that a freeze you cannot see the end of is one you
// forget is on -- a badge without the date would not have fixed anything.
function freezeLabel(habit, today) {
  const until = habit.frozenUntil;
  if (!until) return "Frozen";
  const when = until === today
    ? "today"
    : `${Number(until.slice(8, 10))} ${MONTHS_SHORT[Number(until.slice(5, 7)) - 1]}`;
  const head = until === today ? "Frozen for today" : `Frozen until ${when}`;
  return habit.freezeReason ? `${head} — ${habit.freezeReason}` : head;
}
// Manage habits -- freeze/unfreeze, and unarchive. Composes
// createHabitsModel's own pause()/resume()/unarchive() and never
// reimplements their semantics (same direct-composition discipline
// habits.js documents for streak.js). Titled "Manage habit pauses" until
// this round, when the archived list joined it -- see buildHabitsSection.
// ---------------------------------------------------------------------------

function buildHabitRow(habit, habitsModel, today, refresh) {
  const row = document.createElement("div");
  row.className = "settings-row";

  const info = document.createElement("div");
  info.className = "settings-row-info";
  const name = document.createElement("span");
  name.className = "settings-row-name";
  name.textContent = habit.name; // textContent only -- never innerHTML.
  info.append(name);

  if (habit.frozen) {
    const badge = document.createElement("span");
    badge.className = "settings-badge";
    badge.textContent = freezeLabel(habit, today);
    info.append(badge);
  }
  row.append(info);

  if (habit.frozen) {
    const unfreezeButton = document.createElement("button");
    unfreezeButton.type = "button";
    unfreezeButton.className = "settings-action";
    unfreezeButton.textContent = "Unfreeze";
    unfreezeButton.setAttribute("aria-label", `Unfreeze ${habit.name} now`);
    unfreezeButton.addEventListener("click", async () => {
      unfreezeButton.disabled = true;
      // Ends it EARLY. A freeze booked to Friday that you are back from on
      // Wednesday should be endable, and the record keeps its reason so the
      // history of why a streak survived a gap stays auditable.
      await habitsModel.unfreeze(habit.id, today);
      await refresh();
    });
    row.append(unfreezeButton);
  } else {
    const reasonInput = document.createElement("input");
    reasonInput.type = "text";
    reasonInput.className = "settings-input settings-row-reason";
    reasonInput.placeholder = "Reason (optional)";
    reasonInput.maxLength = 120;

    // Two ways to freeze and no third. There is deliberately no control
    // here that produces a freeze without an end date -- the model refuses
    // one anyway, but a form that can express a shape the model rejects is
    // a form that hands out errors for no reason.
    const error = document.createElement("p");
    error.className = "settings-error settings-row-error";
    error.hidden = true;

    async function applyFreeze(to) {
      error.hidden = true;
      try {
        await habitsModel.freeze(habit.id, reasonInput.value.trim(), today, to);
      } catch (err) {
        if (!(err instanceof HabitValidationError)) throw err;
        error.textContent = err.message;
        error.hidden = false;
        return;
      }
      await refresh();
    }

    const todayButton = document.createElement("button");
    todayButton.type = "button";
    todayButton.className = "settings-action";
    todayButton.textContent = "Just today";
    todayButton.setAttribute("aria-label", `Freeze ${habit.name} for today only`);
    todayButton.addEventListener("click", async () => {
      todayButton.disabled = true;
      await applyFreeze(today);
      todayButton.disabled = false;
    });

    const untilInput = document.createElement("input");
    untilInput.type = "date";
    untilInput.className = "settings-input settings-row-until";
    // No backdating, the owner's call: a freeze covering days already
    // missed would retroactively repair a broken streak, which is the one
    // thing his original brief ruled out by name.
    untilInput.min = today;
    untilInput.setAttribute("aria-label", `Freeze ${habit.name} until`);

    const untilButton = document.createElement("button");
    untilButton.type = "button";
    untilButton.className = "settings-action";
    untilButton.textContent = "Freeze until";
    untilButton.addEventListener("click", async () => {
      if (!untilInput.value) {
        error.textContent = "Pick the day it lifts, or use Just today.";
        error.hidden = false;
        return;
      }
      untilButton.disabled = true;
      await applyFreeze(untilInput.value);
      untilButton.disabled = false;
    });

    row.append(reasonInput, todayButton, untilInput, untilButton, error);
  }

  return row;
}

// The other half of this section, and the reason it is no longer called
// "Manage habit pauses": archiving was one-way. The Habits card filters
// archived habits out of its rows, this section is built off that same
// load(), and nothing anywhere offered a way back -- so an accidental
// archive could only be undone by exporting a backup, hand-editing the
// JSON, and importing it again. An archived habit has to be reachable from
// somewhere, and this is already the screen for "the habits you are not
// actively ticking today."
function buildArchivedRow(habit, habitsModel, refresh) {
  const row = document.createElement("div");
  row.className = "settings-row";

  const info = document.createElement("div");
  info.className = "settings-row-info";
  const name = document.createElement("span");
  name.className = "settings-row-name";
  name.textContent = habit.name; // textContent only -- never innerHTML.
  const meta = document.createElement("span");
  meta.className = "settings-row-meta";
  // The date is worth showing, not decoration: it is exactly the day the
  // habit stopped counting toward the overall streak, so it explains the
  // number on the card (client/core/streak.js's wasLiveOn). A legacy row
  // archived before that date was recorded has nothing honest to print.
  meta.textContent = habit.archivedOn ? `Archived ${habit.archivedOn}` : "Archived";
  info.append(name, meta);
  row.append(info);

  const unarchiveButton = document.createElement("button");
  unarchiveButton.type = "button";
  unarchiveButton.className = "settings-action";
  unarchiveButton.textContent = "Unarchive";
  unarchiveButton.setAttribute("aria-label", `Unarchive ${habit.name}`);
  unarchiveButton.addEventListener("click", async () => {
    unarchiveButton.disabled = true;
    await habitsModel.unarchive(habit.id);
    await refresh();
  });
  row.append(unarchiveButton);

  return row;
}

function buildHabitsSection(store) {
  const wrap = section("Manage habits");
  const habitsModel = createHabitsModel(store);

  const list = document.createElement("div");
  list.className = "settings-list";

  const archivedHeading = document.createElement("p");
  archivedHeading.className = "settings-subheading";
  archivedHeading.textContent = "Archived";

  const archivedList = document.createElement("div");
  archivedList.className = "settings-list";

  wrap.append(list, archivedHeading, archivedList);

  async function refresh() {
    const today = currentToday();
    const state = await habitsModel.load(today);

    list.textContent = "";
    archivedList.textContent = "";

    if (state.habits.length === 0) {
      const empty = document.createElement("p");
      empty.className = "settings-empty";
      // Wording had to change with the archived list below: "No habits yet"
      // is a lie on a screen that is simultaneously listing three of them.
      empty.textContent = state.archived.length > 0 ? "No active habits." : "No habits yet.";
      list.append(empty);
    } else {
      for (const habit of state.habits) list.append(buildHabitRow(habit, habitsModel, today, refresh));
    }

    // The heading and its list are hidden together when nothing is
    // archived -- an "Archived" header over an empty space reads as a
    // rendering failure, which is the exact impression rule 4 of this
    // screen's original brief exists to prevent.
    const hasArchived = state.archived.length > 0;
    archivedHeading.hidden = !hasArchived;
    archivedList.hidden = !hasArchived;
    for (const habit of state.archived) archivedList.append(buildArchivedRow(habit, habitsModel, refresh));
  }

  refresh();
  return wrap;
}

// ---------------------------------------------------------------------------
// Gym exercises and Obsidian import. They live in Settings rather than their
// daily screens: working out and writing are the focused flows; maintaining a
// master list or importing a phone vault is occasional setup work.
// ---------------------------------------------------------------------------

function buildExercisesSection(store, kind) {
  const isGym = kind === "gym";
  const wrap = section(isGym ? "Gym exercises" : "Bodyweight exercises");
  const hint = document.createElement("p");
  hint.className = "settings-hint";
  hint.textContent = isGym
    ? "This is your one master Gym list. Turn weight off for exercises like pull-ups."
    : "This is your Bodyweight list. Difficulty starts off for new exercises and can be turned on for any exercise.";

  const model = isGym ? createGymModel(store) : createBodyweightModel(store);
  const form = document.createElement("form");
  form.className = "settings-form";
  const nameField = field("Add an exercise");
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.className = "settings-input";
  nameInput.maxLength = 80;
  nameInput.placeholder = "Lat pulldowns";
  nameField.append(nameInput);
  const setsField = field("Sets");
  const setsInput = document.createElement("input");
  setsInput.type = "number";
  setsInput.className = "settings-input settings-set-count";
  setsInput.min = "1";
  setsInput.max = "12";
  setsInput.step = "1";
  setsInput.value = "3";
  setsField.append(setsInput);
  // Gym chooses weight per exercise and difficulty once for the whole list;
  // Bodyweight never has weight and chooses difficulty per exercise.
  const optionKey = isGym ? "weightEnabled" : "difficultyEnabled";
  const optionField = document.createElement("label");
  optionField.className = "settings-toggle-row";
  const optionInput = document.createElement("input");
  optionInput.type = "checkbox";
  optionInput.className = "settings-checkbox check";
  optionInput.checked = isGym;
  const optionText = document.createElement("span");
  optionText.textContent = isGym ? "Track weight for every set" : "Track difficulty for every set";
  optionField.append(optionInput, optionText);
  const add = document.createElement("button");
  add.type = "submit";
  add.className = "settings-submit";
  add.textContent = "Add exercise";
  const status = statusLine("settings-hint");
  form.append(nameField, setsField, optionField, add, status);

  const list = document.createElement("div");
  list.className = "settings-list";
  const archivedHeading = document.createElement("p");
  archivedHeading.className = "settings-subheading";
  archivedHeading.textContent = "Archived";
  const archivedList = document.createElement("div");
  archivedList.className = "settings-list";
  wrap.append(hint);
  if (isGym) {
    const listDifficulty = document.createElement("label");
    listDifficulty.className = "settings-toggle-row";
    const listDifficultyInput = document.createElement("input");
    listDifficultyInput.type = "checkbox";
    listDifficultyInput.className = "settings-checkbox check";
    listDifficultyInput.disabled = true;
    const listDifficultyText = document.createElement("span");
    listDifficultyText.textContent = "Track difficulty in Gym";
    listDifficulty.append(listDifficultyInput, listDifficultyText);
    model.difficultyEnabled().then((on) => {
      listDifficultyInput.checked = on;
      listDifficultyInput.disabled = false;
    }).catch(() => {});
    listDifficultyInput.addEventListener("change", async () => {
      listDifficultyInput.disabled = true;
      try {
        await model.setDifficultyEnabled(listDifficultyInput.checked);
        status.className = "settings-success";
        status.textContent = listDifficultyInput.checked ? "Gym difficulty on." : "Gym difficulty off.";
      } catch {
        listDifficultyInput.checked = !listDifficultyInput.checked;
        status.className = "settings-error";
        status.textContent = "Couldn’t save that setting.";
      } finally {
        listDifficultyInput.disabled = false;
      }
    });
    wrap.append(listDifficulty);
  }
  wrap.append(form, list, archivedHeading, archivedList);

  async function refresh() {
    const [exercises, archived] = await Promise.all([model.listExercises(), model.listArchived()]);
    list.textContent = "";
    archivedList.textContent = "";
    archivedHeading.hidden = !archived.length;
    archivedList.hidden = !archived.length;
    for (const exercise of archived) {
      const row = document.createElement("div");
      row.className = "settings-row";
      const name = document.createElement("span");
      name.className = "settings-row-name";
      name.textContent = exercise.name;
      const unarchive = document.createElement("button");
      unarchive.type = "button";
      unarchive.className = "settings-action";
      unarchive.textContent = "Unarchive";
      unarchive.setAttribute("aria-label", `Unarchive ${exercise.name}`);
      unarchive.addEventListener("click", async () => {
        unarchive.disabled = true;
        await model.unarchive(exercise.id);
        await refresh();
      });
      row.append(name, unarchive);
      archivedList.append(row);
    }
    if (!exercises.length) {
      const empty = document.createElement("p");
      empty.className = "settings-empty";
      empty.textContent = archived.length ? "No active exercises." : "No exercises yet.";
      list.append(empty);
      return;
    }
    exercises.forEach((exercise, index) => {
      const row = document.createElement("div");
      row.className = "settings-row settings-gym-row";
      const edit = document.createElement("input");
      edit.type = "text";
      edit.className = "settings-input settings-gym-name";
      edit.maxLength = 80;
      edit.value = exercise.name;
      edit.setAttribute("aria-label", `Exercise name: ${exercise.name}`);
      const setCount = document.createElement("input");
      setCount.type = "number";
      setCount.className = "settings-input settings-set-count";
      setCount.min = "1";
      setCount.max = "12";
      setCount.step = "1";
      setCount.value = String(exercise.setCount || 3);
      setCount.setAttribute("aria-label", `Sets for ${exercise.name}`);
      const track = document.createElement("label");
      track.className = "settings-toggle-row settings-exercise-toggle";
      const trackInput = document.createElement("input");
      trackInput.type = "checkbox";
      trackInput.className = "settings-checkbox check";
      trackInput.checked = isGym ? exercise.weightEnabled !== false : !!exercise.difficultyEnabled;
      const trackText = document.createElement("span");
      trackText.textContent = isGym ? "Weight" : "Difficulty";
      track.append(trackInput, trackText);
      const save = document.createElement("button");
      save.type = "button";
      save.className = "settings-action";
      save.textContent = "Save";
      save.addEventListener("click", async () => {
        try {
          save.disabled = true;
          await model.rename(exercise.id, edit.value);
          await model.configure(exercise.id, {
            setCount: setCount.value,
            [optionKey]: trackInput.checked,
          });
          status.className = "settings-success";
          status.textContent = "Saved.";
          await refresh();
        } catch (error) {
          status.className = "settings-error";
          status.textContent = error instanceof GymValidationError ? error.message : "Couldn’t save that exercise.";
        } finally {
          save.disabled = false;
        }
      });
      const up = document.createElement("button");
      up.type = "button";
      up.className = "settings-action";
      up.textContent = "Up";
      up.disabled = index === 0;
      up.addEventListener("click", async () => { await model.move(exercise.id, -1); await refresh(); });
      const down = document.createElement("button");
      down.type = "button";
      down.className = "settings-action";
      down.textContent = "Down";
      down.disabled = index === exercises.length - 1;
      down.addEventListener("click", async () => { await model.move(exercise.id, 1); await refresh(); });
      // Archiving hides the exercise from the workout but keeps it and its
      // logs, so it needs no confirmation: Unarchive below undoes it.
      const archive = document.createElement("button");
      archive.type = "button";
      archive.className = "settings-action";
      archive.textContent = "Archive";
      archive.setAttribute("aria-label", `Archive ${exercise.name}`);
      archive.addEventListener("click", async () => {
        archive.disabled = true;
        await model.remove(exercise.id);
        await refresh();
      });
      row.append(edit, setCount, track, save, up, down, archive);
      list.append(row);
    });
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      add.disabled = true;
      await model.add(nameInput.value, { setCount: setsInput.value, [optionKey]: optionInput.checked });
      nameInput.value = "";
      setsInput.value = "3";
      optionInput.checked = isGym;
      status.className = "settings-success";
      status.textContent = "Exercise added.";
      await refresh();
    } catch (error) {
      status.className = "settings-error";
      status.textContent = error instanceof GymValidationError ? error.message : "Couldn’t add that exercise.";
    } finally {
      add.disabled = false;
    }
  });

  refresh().catch(() => {
    status.className = "settings-error";
    status.textContent = "Couldn’t load your exercise list.";
  });
  return wrap;
}

function buildGymExercisesSection(store) {
  return buildExercisesSection(store, "gym");
}

function buildBodyweightExercisesSection(store) {
  return buildExercisesSection(store, "bodyweight");
}

function buildNotesImportSection(store) {
  const wrap = section("Import Obsidian notes");
  const hint = document.createElement("p");
  hint.className = "settings-hint";
  hint.textContent = "Choose Markdown files or a full vault ZIP from Files. Folder paths come with the notes, and you can move notes between folders afterward. Attachments and Obsidian settings are skipped; up to 2,500 notes import at once. The originals stay unchanged.";
  const chooser = document.createElement("input");
  chooser.type = "file";
  chooser.accept = ".md,.markdown,.zip,text/markdown,application/zip";
  chooser.multiple = true;
  chooser.className = "settings-file-input";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "settings-submit";
  button.textContent = "Choose notes or ZIP";
  const status = statusLine("settings-hint");
  const model = createNotesModel(store);
  button.addEventListener("click", () => chooser.click());
  chooser.addEventListener("change", async () => {
    if (!chooser.files?.length) return;
    button.disabled = true;
    status.className = "settings-hint";
    status.textContent = "Importing notes…";
    try {
      const sources = await readNoteSources(chooser.files);
      const { imported, alreadyThere } = await importNoteSources(model, sources);
      status.className = "settings-success";
      status.textContent = alreadyThere
        ? `${imported} new note${imported === 1 ? "" : "s"} imported; ${alreadyThere} already there.`
        : `${imported} note${imported === 1 ? "" : "s"} imported.`;
    } catch (error) {
      status.className = "settings-error";
      status.textContent = error instanceof NotesImportError ? error.message : "Couldn’t import those notes. Try again.";
    } finally {
      chooser.value = "";
      button.disabled = false;
    }
  });
  wrap.append(hint, chooser, button, status);
  return wrap;
}

// ---------------------------------------------------------------------------
// Backup export/import -- Task 17. buildBackupSection (client/ui/backup.js)
// owns the whole section, including the `dataset.section = "backup"` mount
// point this file originally reserved; settings.js only wires it in.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Active sessions + sign out everywhere
// ---------------------------------------------------------------------------

function formatSessionMeta(session) {
  const created = new Date(session.created_at).toLocaleString();
  const expires = new Date(session.expires_at).toLocaleString();
  return `Signed in ${created} · expires ${expires}`;
}

function buildSessionsSection(fetchImpl) {
  const wrap = section("Active sessions");

  const list = document.createElement("div");
  list.className = "settings-list";
  wrap.append(list);

  const signOutButton = document.createElement("button");
  signOutButton.type = "button";
  signOutButton.className = "settings-danger";
  signOutButton.textContent = "Sign out everywhere";

  const status = statusLine("settings-error");

  signOutButton.addEventListener("click", async () => {
    status.className = "settings-error";
    status.textContent = "";
    signOutButton.disabled = true;
    try {
      await revokeAllSessions(fetchImpl);
      clearCachedInboxes();
      // This device's own cookie was just revoked along with every other
      // one (handleRevokeAll clears it in the response) -- reloading is
      // simpler and more honest than trying to fake a logged-out UI state
      // in place, and lets the normal boot()/checkSession() path put up the
      // login screen exactly the way a session expiring mid-use already
      // does (client/main.js's wireSync/startSyncing).
      window.location.reload();
    } catch {
      status.className = "settings-error";
      status.textContent = "Could not reach the server. Try again.";
      signOutButton.disabled = false;
    }
  });

  wrap.append(signOutButton, status);

  getSessions(fetchImpl)
    .then((sessions) => {
      list.textContent = "";
      if (sessions.length === 0) {
        const empty = document.createElement("p");
        empty.className = "settings-empty";
        empty.textContent = "No active sessions.";
        list.append(empty);
        return;
      }
      for (const s of sessions) {
        const row = document.createElement("div");
        row.className = "settings-row";
        const info = document.createElement("div");
        info.className = "settings-row-info";
        const name = document.createElement("span");
        name.className = "settings-row-name";
        name.textContent = s.label || s.device_id || "Unknown device";
        const meta = document.createElement("span");
        meta.className = "settings-row-meta";
        meta.textContent = formatSessionMeta(s);
        info.append(name, meta);
        row.append(info);
        list.append(row);
      }
    })
    .catch(() => {
      list.textContent = "";
      const error = document.createElement("p");
      error.className = "settings-error";
      error.textContent = "Couldn't load sessions.";
      list.append(error);
    });

  return wrap;
}

// ---------------------------------------------------------------------------
// mountSettings -- the sole export. Builds its own overlay/panel chrome
// (title + close control) rather than expecting a caller-supplied one: the
// interface is deliberately just (el, { store, fetchImpl }), so there is
// nowhere else for that chrome to come from. Closing sets location.hash =
// "" and lets client/main.js's hashchange listener unmount this screen --
// see that file's syncSettingsWithHash for the other half of the contract.
//
// Returns an unmount() function. Every listener attached to a node inside
// `el` is cleaned up automatically when client/main.js's closeSettings()
// clears el's content -- but the Escape handler below is registered on
// `document`, which is never inside that subtree, so it survives a plain
// `el.textContent = ""` and a fresh one gets added on the next open. Left
// alone, one accumulates per open/close cycle for the whole session.
// unmount() is the caller's way to remove exactly that listener; nothing
// else needs it, since everything else dies with the DOM it's attached to.
//
// Deliberately NOT an async function, even though it loads network- and
// IndexedDB-backed section content: every listener (including the Escape
// one unmount() releases) is attached SYNCHRONOUSLY before this returns, so
// the caller has a working unmount() the instant the call returns -- no
// window where a rapid open-then-close could race a still-pending listener
// registration. Section content loads afterward through a detached async
// IIFE the caller never awaits or holds a reference to.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Subscribed calendar (Phase 3)
// ---------------------------------------------------------------------------

// Everything below the form exists because "the feed has no events this week"
// and "the feed has been 404ing since Tuesday" look identical otherwise --
// the same reason debrief_state carries last_tick_at separately from
// last_result.
const CALENDAR_HINT =
  "Paste the secret address of a calendar you already have. In Apple Calendar "
  + "that is Share Calendar, then Public Calendar. In Google it is Settings for "
  + "my calendars, then the secret address in iCal format. Events from it show "
  + "up here but cannot be edited here.";

function feedSummary(feed) {
  if (!feed) return "No calendar subscribed.";
  const parts = [`${feed.eventCount} event${feed.eventCount === 1 ? "" : "s"}`];
  if (feed.skipped > 0) parts.push(`${feed.skipped} skipped`);
  parts.push(
    feed.lastSuccessAt
      ? `last updated ${new Date(feed.lastSuccessAt).toLocaleString()}`
      : "never successfully fetched",
  );
  return parts.join(" - ");
}

function buildCalendarSection(fetchImpl) {
  const wrap = section("Subscribed calendar");
  // Distinguishing class so a screenshot or a harness can target this one
  // section: every section otherwise shares .settings-section.
  wrap.classList.add("settings-section-calendar");

  const hint = document.createElement("p");
  hint.className = "settings-hint";
  hint.textContent = CALENDAR_HINT;
  wrap.append(hint);

  const form = document.createElement("form");
  form.className = "settings-form";

  const urlField = field("Calendar address");
  const urlInput = document.createElement("input");
  urlInput.type = "text";
  urlInput.className = "settings-input";
  urlInput.placeholder = "https://...  or  webcal://...";
  urlInput.autocomplete = "off";
  urlInput.spellcheck = false;
  urlField.append(urlInput);

  const labelField = field("Name it");
  const labelInput = document.createElement("input");
  labelInput.type = "text";
  labelInput.className = "settings-input";
  labelInput.maxLength = 60;
  labelInput.placeholder = "Phone";
  labelField.append(labelInput);

  const actions = document.createElement("div");
  actions.className = "settings-actions";

  const save = document.createElement("button");
  save.type = "submit";
  save.className = "settings-submit";
  save.textContent = "Save and fetch";

  const refresh = document.createElement("button");
  refresh.type = "button";
  refresh.className = "settings-action";
  refresh.textContent = "Refresh now";

  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "settings-action";
  remove.textContent = "Remove";

  actions.append(save, refresh, remove);

  const status = statusLine("settings-hint");

  const problems = document.createElement("ul");
  problems.className = "settings-problems";

  form.append(urlField, labelField, actions, status, problems);
  wrap.append(form);

  function paint(feed) {
    urlInput.value = feed ? feed.url : "";
    labelInput.value = feed ? feed.label : "";
    refresh.hidden = !feed;
    remove.hidden = !feed;

    if (feed && feed.lastError) {
      status.className = "settings-error";
      status.textContent = `${feed.lastError} - ${feedSummary(feed)}`;
    } else {
      status.className = "settings-hint";
      status.textContent = feedSummary(feed);
    }

    problems.textContent = "";
    if (feed && feed.unsupported && feed.unsupported.length) {
      const head = document.createElement("li");
      head.className = "settings-problem-head";
      head.textContent =
        `${feed.unsupported.length} event${feed.unsupported.length === 1 ? "" : "s"} `
        + "use a repeat rule I don't fully understand. Worth double-checking these:";
      problems.append(head);
      for (const item of feed.unsupported.slice(0, 8)) {
        const li = document.createElement("li");
        li.className = "settings-problem";
        // textContent, always: this title comes from whoever writes events in
        // the subscribed calendar.
        li.textContent = item.title;
        problems.append(li);
      }
    }
  }

  async function callFeed(path, init) {
    const res = await fetchImpl(path, init);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
    return body;
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    save.disabled = true;
    status.className = "settings-hint";
    status.textContent = "Fetching...";
    try {
      const body = await callFeed("/api/calendar-feed", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: urlInput.value, label: labelInput.value }),
      });
      paint(body.feed);
    } catch (err) {
      status.className = "settings-error";
      status.textContent = err.message;
    } finally {
      save.disabled = false;
    }
  });

  refresh.addEventListener("click", async () => {
    refresh.disabled = true;
    status.className = "settings-hint";
    status.textContent = "Fetching...";
    try {
      const body = await callFeed("/api/calendar-feed/refresh", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      paint(body.feed);
    } catch (err) {
      status.className = "settings-error";
      status.textContent = err.message;
    } finally {
      refresh.disabled = false;
    }
  });

  // Two-step, like every other destructive control in this app.
  let armed = false;
  remove.addEventListener("click", async () => {
    if (!armed) {
      armed = true;
      remove.textContent = "Sure?";
      remove.classList.add("settings-action-armed");
      return;
    }
    try {
      await callFeed("/api/calendar-feed", { method: "DELETE" });
      paint(null);
    } catch (err) {
      status.className = "settings-error";
      status.textContent = err.message;
    } finally {
      armed = false;
      remove.textContent = "Remove";
      remove.classList.remove("settings-action-armed");
    }
  });

  paint(null);

  callFeed("/api/calendar-feed")
    .then((body) => paint(body.feed))
    .catch(() => {
      // Offline. The section still renders, it just cannot say anything
      // useful yet. Leaving it silently blank would read as "no calendar
      // subscribed", which is a different and wrong statement.
      status.className = "settings-hint";
      status.textContent = "Can't reach the server to check the calendar.";
    });

  return wrap;
}

// ---------------------------------------------------------------------------
// Mail (Phase 5b)
// ---------------------------------------------------------------------------

async function getMailSettings(fetchImpl) {
  const res = await fetchImpl("/api/mail/settings");
  if (!res.ok) throw new Error(`mail settings GET failed: ${res.status}`);
  return res.json();
}

function buildMailFolderRow(folder, fetchImpl, refresh) {
  const row = document.createElement("div");
  row.className = "settings-row";

  const info = document.createElement("div");
  info.className = "settings-row-info";
  const name = document.createElement("span");
  name.className = "settings-row-name";
  name.textContent = folder.name;
  info.append(name);
  row.append(info);

  if (folder.isSystem) {
    const badge = document.createElement("span");
    badge.className = "settings-badge";
    badge.textContent = "System";
    info.append(badge);
    return row;
  }

  const renameButton = document.createElement("button");
  renameButton.type = "button";
  renameButton.className = "settings-action";
  renameButton.textContent = "Rename";
  renameButton.addEventListener("click", async () => {
    const next = window.prompt("Rename folder", folder.name);
    if (!next || !next.trim()) return;
    await fetchImpl(`/api/mail/folders/${folder.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: next.trim() }),
    });
    await refresh();
  });

  const deleteButton = document.createElement("button");
  deleteButton.type = "button";
  deleteButton.className = "settings-danger";
  deleteButton.textContent = "Delete";
  deleteButton.addEventListener("click", async () => {
    await fetchImpl(`/api/mail/folders/${folder.id}`, { method: "DELETE" });
    await refresh();
  });

  row.append(renameButton, deleteButton);
  return row;
}

function buildMailSection(fetchImpl) {
  const wrap = section("Mail");

  const hint = document.createElement("p");
  hint.className = "settings-hint";
  hint.textContent = "Push notifications for your regular inbox, separate from the morning debrief and Temp Mail. AI connectors may always search, read, and save drafts; sending stays off until you enable it below.";
  wrap.append(hint);

  const toggleRow = document.createElement("label");
  toggleRow.className = "settings-toggle-row";
  const toggleInput = document.createElement("input");
  toggleInput.type = "checkbox";
  toggleInput.className = "settings-checkbox check";
  const toggleText = document.createElement("span");
  toggleText.textContent = "Notify me about new mail";
  toggleRow.append(toggleInput, toggleText);

  const aiSendRow = document.createElement("label");
  aiSendRow.className = "settings-toggle-row settings-toggle-row-guard";
  const aiSendInput = document.createElement("input");
  aiSendInput.type = "checkbox";
  aiSendInput.className = "settings-checkbox check";
  const aiSendText = document.createElement("span");
  aiSendText.textContent = "Allow AI to send email";
  aiSendRow.append(aiSendInput, aiSendText);

  const aiSendHint = document.createElement("p");
  aiSendHint.className = "settings-hint settings-guard-hint";
  aiSendHint.textContent = "Off by default. With this off, Claude and ChatGPT can draft mail but cannot send, reply, or forward it. Every send still needs a separate approval in the conversation.";

  const status = statusLine("settings-hint");

  async function saveMailSettings(changedInput, payload) {
    status.className = "settings-hint";
    status.textContent = "Saving...";
    try {
      const res = await fetchImpl("/api/mail/settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error("save failed");
      const body = await res.json();
      toggleInput.checked = !!body.pushEnabled;
      aiSendInput.checked = !!body.aiSendEnabled;
      status.className = "settings-success";
      status.textContent = "Saved.";
    } catch {
      status.className = "settings-error";
      status.textContent = "Could not save. Try again.";
      changedInput.checked = !changedInput.checked;
    }
  }

  toggleInput.addEventListener("change", async () => {
    await saveMailSettings(toggleInput, { pushEnabled: toggleInput.checked });
  });

  aiSendInput.addEventListener("change", async () => {
    await saveMailSettings(aiSendInput, { aiSendEnabled: aiSendInput.checked });
  });

  const folderHeading = document.createElement("p");
  folderHeading.className = "settings-subheading";
  folderHeading.textContent = "Folders";
  const folderList = document.createElement("div");
  folderList.className = "settings-list";

  async function refreshFolders() {
    const res = await fetchImpl("/api/mail/folders");
    const { folders } = await res.json();
    folderList.textContent = "";
    for (const folder of folders) folderList.append(buildMailFolderRow(folder, fetchImpl, refreshFolders));
  }

  const accountHeading = document.createElement("p");
  accountHeading.className = "settings-subheading";
  accountHeading.textContent = "Connected accounts";
  const accountHint = document.createElement("p");
  accountHint.className = "settings-hint";
  accountHint.textContent = "Read and send Gmail or Outlook mail here after signing in with that provider.";
  const accountList = document.createElement("div");
  accountList.className = "settings-list";
  const accountActions = document.createElement("div");
  accountActions.className = "settings-actions";
  const accountStatus = statusLine("settings-hint");

  async function refreshAccounts() {
    const res = await fetchImpl("/api/mail/accounts");
    if (!res.ok) throw new Error("Could not load connected accounts.");
    const { accounts, available } = await res.json();
    accountList.textContent = "";
    for (const account of accounts) {
      const row = document.createElement("div");
      row.className = "settings-row";
      const info = document.createElement("div");
      info.className = "settings-row-info";
      const name = document.createElement("span");
      name.className = "settings-row-name";
      name.textContent = `${account.provider === "gmail" ? "Gmail" : "Outlook"} · ${account.email}`;
      const detail = document.createElement("span");
      detail.className = "settings-hint";
      detail.textContent = account.status === "reauthorize" ? "Sign in again to resume mail" : "Connected";
      info.append(name, detail);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "settings-button";
      remove.textContent = "Disconnect";
      let armed = false;
      remove.addEventListener("click", async () => {
        if (!armed) { armed = true; remove.textContent = "Confirm disconnect"; return; }
        remove.disabled = true;
        try {
          const response = await fetchImpl(`/api/mail/accounts/${account.id}`, { method: "DELETE" });
          if (!response.ok) throw new Error("Could not disconnect this account.");
          clearCachedInboxes();
          await refreshAccounts();
        } catch (err) { accountStatus.textContent = err.message; remove.disabled = false; }
      });
      row.append(info, remove);
      accountList.append(row);
    }
    accountActions.textContent = "";
    for (const [provider, label] of [["gmail", "Connect Gmail"], ["outlook", "Connect Outlook"]]) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "settings-button";
      button.textContent = available?.[provider] ? label : `${label} (setup needed)`;
      button.disabled = !available?.[provider];
      button.addEventListener("click", async () => {
        button.disabled = true;
        accountStatus.textContent = "Opening sign-in…";
        try {
          const response = await fetchImpl(`/api/mail/accounts/connect/${provider}`, { method: "POST" });
          const body = await response.json();
          if (!response.ok) throw new Error(body.error || "Could not start sign-in.");
          clearCachedInboxes();
          window.location.assign(body.url);
        } catch (err) { accountStatus.textContent = err.message; button.disabled = false; }
      });
      accountActions.append(button);
    }
  }

  wrap.append(toggleRow, aiSendRow, aiSendHint, status,
    accountHeading, accountHint, accountList, accountActions, accountStatus,
    folderHeading, folderList);

  getMailSettings(fetchImpl)
    .then((body) => {
      toggleInput.checked = !!body.pushEnabled;
      aiSendInput.checked = !!body.aiSendEnabled;
    })
    .catch(() => {
      status.className = "settings-hint";
      status.textContent = "Can't reach the server to check the current setting.";
    });

  refreshFolders().catch(() => {
    const error = document.createElement("p");
    error.className = "settings-error";
    error.textContent = "Couldn't load folders.";
    folderList.replaceChildren(error);
  });

  refreshAccounts().catch((err) => { accountStatus.textContent = err.message; });

  return wrap;
}

// ---------------------------------------------------------------------------
// Temp Mail default expiry (Phase 5a)
// ---------------------------------------------------------------------------

async function getTempmailSettings(fetchImpl) {
  const res = await fetchImpl("/api/tempmail/settings");
  if (!res.ok) throw new Error(`tempmail settings GET failed: ${res.status}`);
  return res.json();
}

function buildTempmailSection(fetchImpl) {
  const wrap = section("Temp Mail");

  const hint = document.createElement("p");
  hint.className = "settings-hint";
  hint.textContent =
    "How long a brand-new temp address lasts before it's wiped, unless you " +
    "give it a different number when you make it. Changing this never " +
    "affects an address that already exists -- extend or delete those from " +
    "the Temp Mail app itself.";
  wrap.append(hint);

  const form = document.createElement("form");
  form.className = "settings-form";

  const hoursField = field("Default expiry (hours)");
  const hoursInput = document.createElement("input");
  hoursInput.type = "number";
  hoursInput.min = "1";
  hoursInput.max = "720";
  hoursInput.className = "settings-input";
  hoursField.append(hoursInput);

  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "settings-submit";
  submit.textContent = "Save";

  const status = statusLine("settings-hint");

  form.append(hoursField, submit, status);
  wrap.append(form);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    submit.disabled = true;
    status.className = "settings-hint";
    status.textContent = "";
    try {
      const res = await fetchImpl("/api/tempmail/settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ defaultExpiryHours: Number(hoursInput.value) }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Could not save.");
      hoursInput.value = body.defaultExpiryHours;
      status.className = "settings-success";
      status.textContent = "Saved.";
    } catch (err) {
      status.className = "settings-error";
      status.textContent = err.message;
    } finally {
      submit.disabled = false;
    }
  });

  getTempmailSettings(fetchImpl)
    .then((body) => { hoursInput.value = body.defaultExpiryHours; })
    .catch(() => {
      status.className = "settings-hint";
      status.textContent = "Can't reach the server to check the current setting.";
    });

  return wrap;
}

export function mountSettings(el, { store, fetchImpl = fetch }) {
  el.textContent = "";

  const overlay = document.createElement("div");
  overlay.className = "settings-overlay";

  const panel = document.createElement("div");
  panel.className = "settings-panel";

  const head = document.createElement("div");
  head.className = "settings-head";
  const title = document.createElement("h1");
  title.className = "settings-title";
  title.textContent = "Settings";
  const closeButton = document.createElement("button");
  closeButton.type = "button";
  closeButton.className = "settings-close";
  closeButton.textContent = "Close";
  closeButton.setAttribute("aria-label", "Close settings");
  closeButton.addEventListener("click", () => {
    window.location.hash = "";
  });
  head.append(title, closeButton);

  const body = document.createElement("div");
  body.className = "settings-body";

  panel.append(head, body);
  overlay.append(panel);

  // Clicking the scrim (not the panel itself) closes, same convention as
  // Escape -- both just clear the hash; syncSettingsWithHash does the rest.
  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) window.location.hash = "";
  });

  function onKeydown(event) {
    if (event.key !== "Escape") return;
    window.location.hash = "";
  }
  document.addEventListener("keydown", onKeydown);

  el.append(overlay);

  // Seven of these eight sections need nothing from the server -- they are
  // built from what is already in the browser. They used to wait behind
  // getDebriefSettings() anyway, which is one round trip, so opening Settings
  // showed an empty panel for the length of it every single time. They go up
  // now, immediately, and the morning-debrief section fills its own slot when
  // its answer arrives.
  const debriefSlot = document.createElement("div");
  body.append(
    buildPasswordSection(fetchImpl),
    debriefSlot,
    buildNotificationsSection(fetchImpl),
    buildCalendarSection(fetchImpl),
    buildTempmailSection(fetchImpl),
    buildMailSection(fetchImpl),
    buildHabitsSection(store),
    buildGymExercisesSection(store),
    buildBodyweightExercisesSection(store),
    buildNotesImportSection(store),
    buildBackupSection(store),
    buildSessionsSection(fetchImpl),
  );

  function fillDebrief(initial) {
    debriefSlot.replaceChildren(buildDebriefSection(fetchImpl, store, initial));
  }

  // Whatever the schedule was last time this page load, shown at once. It is
  // then confirmed or corrected by the fetch below.
  if (lastDebriefSettings) fillDebrief(lastDebriefSettings);

  (async () => {
    try {
      const initial = await getDebriefSettings(fetchImpl);
      lastDebriefSettings = initial;
      fillDebrief(initial);
    } catch (err) {
      // The failure is confined to the section that actually failed. Wiping
      // the whole panel took Backup, Sessions and Change password down with
      // it -- none of which had asked the server for anything.
      if (!lastDebriefSettings) {
        const error = document.createElement("p");
        error.className = "settings-error";
        error.textContent = "Couldn't load the morning debrief schedule. Reload to try again.";
        debriefSlot.replaceChildren(error);
      }
      console.error("settings failed to load:", err);
    }
  })();

  return () => document.removeEventListener("keydown", onKeydown);
}
