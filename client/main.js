// App entry: boot, unlock, route (per the plan's directory map). Task 12
// only builds the chrome, so this boots straight to the shell with
// placeholder cards -- Task 13 adds the auth gate in front of it, Tasks 14
// and 15 replace the placeholder cards with the real Habits and Tasks
// mounts, and Task 16 wires the Settings dock tile.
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

function boot() {
  const root = document.getElementById("root");
  renderShell({ root, name: NAME, cards: CARDS, dock: DOCK, onNavigate });
}

boot();
