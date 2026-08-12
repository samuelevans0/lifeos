// App entry: boot, unlock, route (per the plan's directory map). Task 12
// built the chrome; Task 13 put the login gate in front of it. This task
// (14) replaces the Habits placeholder with the real card, backed by a
// single shared IndexedDB store; Task 15 does the same for Tasks, and
// Task 16 wires the Settings dock tile.
import { openDb } from "./core/idb.js";
import { checkSession, screenFor, deviceId } from "./core/auth.js";
import { createStore } from "./core/store.js";
import { mountLogin } from "./ui/login.js";
import { renderShell } from "./ui/shell.js";
import { createHabitsModel, mountHabits } from "./ui/habits.js";

const NAME = "Samuel";

// One IndexedDB connection for the whole app, opened lazily on first card
// mount and reused after -- both the Habits and (Task 15) Tasks cards read
// through the same local-first store. Store construction is local-only
// (client/core/store.js never calls fetch); no network/session concern
// here, so it can happen regardless of the shell's online/offline state.
let storePromise;
function getStore() {
  if (!storePromise) {
    storePromise = (async () => {
      const db = await openDb();
      const id = await deviceId();
      return createStore({ db, deviceId: id });
    })();
  }
  return storePromise;
}

function habitsCard() {
  return {
    id: "habits",
    title: "Habits",
    mount(el) {
      // shell.js calls mount() synchronously and does not await it (same
      // pattern as mountLogin's async mountLoginScreen call below) -- the
      // card paints itself in as soon as the store/model are ready. A
      // rejection anywhere in this chain (openDb()/deviceId() failing, or
      // mountHabits itself throwing) would otherwise be a silent unhandled
      // promise rejection -- the card simply never paints, with nothing
      // visible to the owner and nothing in the console he'd think to look
      // at. Caught and surfaced instead (review finding, Task 14 fix round).
      getStore()
        .then((store) => mountHabits(el, createHabitsModel(store)))
        .catch((err) => {
          console.error("habits card failed to mount:", err);
          el.textContent = "";
          const message = document.createElement("p");
          message.className = "habits-error";
          message.textContent = "Couldn't load habits. Reload to try again.";
          el.append(message);
        });
    },
  };
}

// Card ids match the future `client/ui/tasks.js` mount so Task 15 can swap
// its mount() function in place without touching the card id or title.
function placeholderCard(id, title, note) {
  return {
    id,
    title,
    mount(el) {
      const status = document.createElement("p");
      status.textContent = note;
      status.style.fontFamily = "var(--mono)";
      status.style.fontSize = "0.75rem";
      status.style.color = "var(--dim)";
      status.style.marginBottom = "0.75rem";
      el.append(status);

      // Enough rows to overflow the card's fixed height, so the internal
      // scroll (`.card-body { overflow-y: auto }`) is actually visible in a
      // screenshot rather than asserted from the CSS alone.
      const list = document.createElement("ul");
      list.style.listStyle = "none";
      list.style.display = "grid";
      list.style.gap = "0.6rem";
      for (let i = 1; i <= 24; i++) {
        const row = document.createElement("li");
        row.style.borderBottom = "1px solid var(--line)";
        row.style.paddingBottom = "0.6rem";
        row.style.color = "var(--ink)";
        row.style.fontSize = "0.9rem";
        row.textContent = `row ${i}`;
        list.append(row);
      }
      el.append(list);
    },
  };
}

const CARDS = [
  habitsCard(),
  placeholderCard("tasks", "Tasks", "Wired in Task 15."),
];

// Five slots per the Canva layout sketch: Notes, Calendar, Temp Mail, Timer,
// Settings. None are wired yet -- Settings becomes real in Task 16, the
// other four in later phases -- so every tile stays disabled here rather
// than firing onNavigate at a screen that does not exist.
const DOCK = [
  { id: "notes", label: "Notes", icon: "NT", enabled: false },
  { id: "calendar", label: "Calendar", icon: "CA", enabled: false },
  { id: "tempmail", label: "Temp Mail", icon: "TM", enabled: false },
  { id: "timer", label: "Timer", icon: "TR", enabled: false },
  { id: "settings", label: "Settings", icon: "ST", enabled: false },
];

function onNavigate(id) {
  // No dock destination exists yet -- every tile above is disabled, so
  // shell.js never attaches a click listener that could call this. Kept as
  // the shape onNavigate grows into starting Task 16.
  console.log(`navigate: ${id}`);
}

const root = document.getElementById("root");

function mountShell(offline = false) {
  renderShell({ root, name: NAME, cards: CARDS, dock: DOCK, onNavigate, offline });
}

function mountLoginScreen() {
  mountLogin(root, { onAuthenticated: () => mountShell(false), fetchImpl: fetch });
}

// Product requirement: "password lock, but stay signed in via cookies." The
// session cookie is good for 90 days, so a fresh page load must not force
// the password prompt while it's still valid -- checkSession() probes
// GET /api/sessions (session-gated since Task 7) to find out whether the
// cookie is still good, still missing/expired, or unreachable. screenFor()
// (client/core/auth.js) turns that answer into one of three screens --
// "shell", "login", "shell-offline" -- and is unit-tested directly, since
// this file cannot be (no DOM environment; views are verified by
// screenshot). boot() itself stays a thin mount step around that decision
// on purpose: the logic worth pinning with a test already lives in
// screenFor, not here. Neither the "shell" nor the "shell-offline" branch
// touches IndexedDB.
// A 401 mid-use (the session dying while the shell is open) is the other
// half of the brief's "return to login" requirement; there is still no such
// call in main.js to wire it to. Task 14 (Habits) checked this directly:
// client/core/store.js is local-only IndexedDB, never fetch, and the Habits
// card's interface doesn't consume client/core/sync.js -- so this task adds
// no authenticated call site either. The first one lands whenever
// client/core/sync.js's push()/pull() actually get wired into boot() (not
// yet scheduled to a specific task as of Task 14); that call site should
// route a 401 back through mountLoginScreen() the same way.
async function boot() {
  const screen = screenFor(await checkSession(fetch));
  if (screen === "login") {
    mountLoginScreen();
    return;
  }
  mountShell(screen === "shell-offline");
}

boot();
