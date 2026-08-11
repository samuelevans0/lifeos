// App entry: boot, unlock, route (per the plan's directory map). Task 12
// built the chrome; this task (13) puts the login gate in front of it --
// the screen standing between a stranger with the URL and the owner's data.
// Tasks 14 and 15 replace the placeholder cards with the real Habits and
// Tasks mounts, and Task 16 wires the Settings dock tile.
import { checkSession } from "./core/auth.js";
import { mountLogin } from "./ui/login.js";
import { renderShell } from "./ui/shell.js";

const NAME = "Samuel";

// Card ids match the future `client/ui/habits.js` / `client/ui/tasks.js`
// mounts so Tasks 14/15 can swap the mount() function in place without
// touching the card id or title.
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
  placeholderCard("habits", "Habits", "Wired in Task 14."),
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
// GET /api/sessions (session-gated since Task 7) to find out:
//   "authenticated"   -- a valid session cookie is present; skip the login
//                        screen entirely and go straight to the shell.
//   "unauthenticated" -- no session (401); show the login gate.
//   "offline"         -- the probe request itself failed (no network). Not
//                        the same as "unauthenticated": the local-first
//                        store still holds the owner's data, and a login
//                        form whose submission can't succeed either would
//                        gate off data that's already there for no reason.
//                        Mounts the shell with a quiet offline indicator
//                        instead of a form. Neither branch touches
//                        IndexedDB.
// A 401 mid-use (the session dying while the shell is open) is the other
// half of the brief's "return to login" requirement; there is no such call
// in main.js yet to wire it to -- Tasks 14+ add the first authenticated
// calls once the real Habits/Tasks/Settings mounts land, and should route a
// 401 there back through mountLoginScreen() the same way.
async function boot() {
  const state = await checkSession(fetch);
  if (state === "unauthenticated") {
    mountLoginScreen();
    return;
  }
  mountShell(state === "offline");
}

boot();
