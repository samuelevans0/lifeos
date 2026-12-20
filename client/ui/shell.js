import { key as prefKey } from "../core/account.js";
import { appLink } from "./app-link.js";
import { lineIcon } from "./line-icon.js";
import { horizon } from "./horizon.js";

// Three greetings, on the owner's own boundaries. Takes MINUTES past
// midnight, not an hour: one of the edges is 19:30, and an hour number cannot
// express it.
//
// The day starts at 03:00 rather than at midnight, so the small hours read as
// the tail of the night before -- which is what they are if you are still up.
export function greetingFor(minutes) {
  if (minutes >= 3 * 60 && minutes < 11 * 60) return "GM";
  if (minutes >= 11 * 60 && minutes < 19 * 60 + 30) return "Hello";
  return "GN";
}

export function renderShell({
  root,
  name,
  cards,
  dock,
  onNavigate,
  onIntent,
  isVisible = () => true,
  now = new Date(),
  offline = false,
  syncStatus = null,
}) {
  root.textContent = "";

  const shell = document.createElement("div");
  shell.className = "shell";

  const header = document.createElement("header");
  header.className = "greeting";
  const date = document.createElement("p");
  date.className = "greeting-date";
  const hello = document.createElement("h1");
  hello.className = "greeting-name";
  hello.hidden = globalThis.localStorage?.getItem(prefKey("home.greeting")) === "off";
  function setNow(at) {
    date.textContent = at.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
    hello.textContent = `${greetingFor(at.getHours() * 60 + at.getMinutes())}, ${name}`;
  }
  setNow(now);
  header.append(date, hello, appLink("settings", "settings", "General settings"));
  if (cards.some(card => card.id === "todo")) {
    const quick = document.createElement("button");
    quick.type = "button";
    quick.className = "quick-task";
    quick.setAttribute("aria-label", "Jump to add a to-do");
    quick.append(lineIcon("plus", 20));
    quick.addEventListener("click", () => {
      const input = root.querySelector(".todo-add input");
      input?.focus({ preventScroll: true });
      input?.scrollIntoView({ block: "center" });
    });
    header.append(quick);
  }
  horizon(header);

  // A quiet indicator, not a gate: it lives inside the header, which
  // scrolls with the cards on a phone. Added by Task 13's follow-up fix -- see docs/PROGRESS.md --
  // for the case where the boot-time session probe can't reach the server
  // at all: local-first data is still usable offline, so the shell mounts
  // anyway rather than gating behind a login form whose submission
  // couldn't succeed either.
  //
  // Task 15A's sync-status line (below) reuses this exact class rather than
  // inventing a second style, per the brief. The two never appear together:
  // `offline` only ever comes from screenFor()'s "shell-offline" branch
  // (client/main.js), which never starts a sync engine, so this branch and
  // the syncStatus one are mutually exclusive by construction, not just by
  // the caller's good behavior.
  let syncNotice = null;
  if (offline) {
    const notice = document.createElement("p");
    notice.className = "offline-banner";
    notice.dataset.offline = "true";
    notice.textContent = "Offline · showing cached data";
    header.append(notice);
  } else if (syncStatus !== null) {
    syncNotice = document.createElement("p");
    syncNotice.className = "offline-banner";
    syncNotice.textContent = syncStatus;
    header.append(syncNotice);
  }

  const grid = document.createElement("main");
  grid.className = "grid";
  grid.append(header);
  const empty = appLink("settings", "settings", "Choose home cards in Settings → Features", true);
  empty.classList.add("home-empty");
  grid.append(empty);

  function mountCard(card) {
    const section = document.createElement("section");
    section.className = "card";
    section.dataset.card = card.id;

    const h = document.createElement("h2");
    h.textContent = card.title;
    if (card.id === "habits" || card.id === "todo") h.prepend(lineIcon(card.id, 21));

    const body = document.createElement("div");
    body.className = "card-body";

    section.append(h, body);
    grid.append(section);
    card.mount(body);
    return section;
  }

  const bar = document.createElement("nav");
  bar.className = "dock";

  const tiles = document.createElement("div");
  tiles.className = "dock-tiles";

  // Says which phase builds an unbuilt tile, and only while that tile is the
  // last thing tapped. Phase 4 moved every tile's NAME onto the tile itself
  // (.tile-label below), so this line no longer has to carry it -- it used to
  // reserve 0.9rem of height on every screen to say nothing most of the time.
  const caption = document.createElement("p");
  caption.className = "dock-caption";
  caption.hidden = true;

  for (const tile of [{ id: "home", label: "Home", enabled: true }, ...dock]) {
    const button = document.createElement("button");
    button.className = "tile";
    button.type = "button";
    button.dataset.app = tile.id;

    const mark = document.createElement("span");
    mark.className = "tile-mark";
    mark.append(lineIcon(tile.id, 22));

    const label = document.createElement("span");
    label.className = "tile-label";
    label.textContent = tile.label;

    button.append(mark, label);

    if (tile.enabled) {
      button.setAttribute("aria-label", tile.label);
      // Pointer DOWN, not click: an app whose data lives on the server can
      // start asking for it while the finger is still on the tile. That is
      // the press-to-release time plus the mount -- a real slice of a round
      // trip on a phone, spent before the panel is even on screen. Harmless
      // if the press is then cancelled: it is a GET, and the answer is kept.
      const intent = () => onIntent?.(tile.id);
      // Hover on a computer, press on a phone. Both mean "about to open this",
      // and both happen before the panel mounts -- a hover buys as long as the
      // pointer travels, a press buys the press. The handler is idempotent and
      // the request is a GET, so a hover that goes nowhere costs one cheap call
      // and a press that follows reuses its answer rather than asking again.
      button.addEventListener("pointerenter", intent);
      button.addEventListener("pointerdown", intent);
      button.addEventListener("click", () => {
        caption.hidden = true;
        caption.textContent = "";
        onNavigate(tile.id);
      });
    } else {
      // Dim but NOT `disabled`: a disabled button is unfocusable and
      // silently swallows clicks, which is exactly the behaviour being
      // fixed here.
      button.classList.add("tile-pending");
      button.title = `${tile.label}: not built yet, Phase ${tile.phase}`;
      button.setAttribute("aria-label", `${tile.label}, not built yet, Phase ${tile.phase}`);
      button.addEventListener("click", () => {
        caption.textContent = `${tile.label}: not built yet, Phase ${tile.phase}`;
        caption.hidden = false;
      });
    }

    tiles.append(button);
  }

  const brand = document.createElement("div");
  brand.className = "life-brand";
  brand.textContent = "LifeOS";
  bar.setAttribute("aria-label", "Apps");
  bar.append(brand, tiles, caption);
  shell.append(grid, bar);
  root.append(shell);

  // Preserve drafts, scroll and the open settings panel when a feature changes.
  function updateFeatures() {
    const quick = header.querySelector(".quick-task");
    if (quick) quick.hidden = !isVisible("todo");
    for (const button of tiles.children) {
      button.hidden = button.dataset.app !== "home" && !isVisible(button.dataset.app);
    }
    let previous = header;
    for (const card of cards) {
      const existing = grid.querySelector(`[data-card="${card.id}"]`);
      if (!isVisible(card.id)) {
        existing?.remove();
        continue;
      }
      const section = existing || mountCard(card);
      if (previous.nextElementSibling !== section) previous.after(section);
      previous = section;
    }
    empty.hidden = previous !== header;
  }
  updateFeatures();

  return {
    updateFeatures,
    // The app stays open for days; client/main.js keeps this line current.
    setNow,

    // client/main.js's wireSync() calls this from createSync's onStatus
    // callback, always through syncStatusLabel() first so this file never
    // has to know the raw status vocabulary. A no-op when the shell mounted
    // without a syncStatus (an offline boot, or any future caller that
    // never starts sync) -- there is no element here to update.
    setSyncStatus(text) {
      if (syncNotice) syncNotice.textContent = text;
    },

    // Marks which app is open, so the bar says where you are rather than only
    // where you can go. Called from client/main.js's syncOverlaysWithHash,
    // which is already the single place that decides that -- passing null
    // when neither overlay is up.
    setActiveApp(id) {
      const previous = tiles.querySelector(".tile-active");
      for (const button of tiles.querySelectorAll(".tile")) {
        const on = button.dataset.app === (id ?? "home");
        button.classList.toggle("tile-active", on);
        if (on) button.setAttribute("aria-current", "page");
        else button.removeAttribute("aria-current");
        if (on && previous && previous !== button && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
          const dx = previous.offsetLeft - button.offsetLeft;
          const dy = previous.offsetTop - button.offsetTop;
          button.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: "translate(0,0)" }],
            { duration: 240, easing: "cubic-bezier(.2,.8,.25,1)", pseudoElement: "::before" });
        }
      }
    },
  };
}
