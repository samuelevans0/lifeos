export function greetingFor(hour) {
  if (hour < 12) return "GM";
  if (hour < 17) return "GA";
  if (hour < 21) return "GE";
  return "GN";
}

export function renderShell({
  root,
  name,
  cards,
  dock,
  onNavigate,
  now = new Date(),
  offline = false,
  syncStatus = null,
}) {
  root.textContent = "";

  const header = document.createElement("header");
  header.className = "greeting";
  header.textContent = `${greetingFor(now.getHours())}, ${name}`;

  // A quiet indicator, not a gate: `#root`'s grid-template-rows is exactly
  // `auto 1fr auto` for exactly three direct children (header/grid/dock),
  // so this lives *inside* the auto-sized header row rather than as a
  // fourth root-level sibling, which would silently misalign every row
  // below it. Added by Task 13's follow-up fix -- see docs/PROGRESS.md --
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
  grid.style.setProperty("--cards", String(cards.length));

  for (const card of cards) {
    const section = document.createElement("section");
    section.className = "card";
    section.dataset.card = card.id;

    const h = document.createElement("h2");
    h.textContent = card.title;

    const body = document.createElement("div");
    body.className = "card-body";

    section.append(h, body);
    grid.append(section);
    card.mount(body);
  }

  const bar = document.createElement("nav");
  bar.className = "dock";

  const tiles = document.createElement("div");
  tiles.className = "dock-tiles";

  // Names what an unbuilt tile will be and which phase builds it. Four of
  // the five tiles rendered `disabled` and did nothing when clicked, which
  // the owner correctly read as broken rather than pending -- a disabled
  // control that never says why is indistinguishable from one that is
  // failing.
  const caption = document.createElement("p");
  caption.className = "dock-caption";

  for (const tile of dock) {
    const button = document.createElement("button");
    button.className = "tile";
    button.type = "button";
    button.dataset.app = tile.id;
    button.textContent = tile.icon;

    if (tile.enabled) {
      button.setAttribute("aria-label", tile.label);
      button.addEventListener("click", () => {
        caption.textContent = "";
        onNavigate(tile.id);
      });
    } else {
      // Dim but NOT `disabled`: a disabled button is unfocusable and
      // silently swallows clicks, which is exactly the behaviour being
      // fixed here.
      button.classList.add("tile-pending");
      button.title = `${tile.label} — Phase ${tile.phase}`;
      button.setAttribute("aria-label", `${tile.label}, not built yet, Phase ${tile.phase}`);
      button.addEventListener("click", () => {
        caption.textContent = `${tile.label} — Phase ${tile.phase}`;
      });
    }

    tiles.append(button);
  }

  bar.append(tiles, caption);
  root.append(header, grid, bar);

  return {
    // client/main.js's wireSync() calls this from createSync's onStatus
    // callback, always through syncStatusLabel() first so this file never
    // has to know the raw status vocabulary. A no-op when the shell mounted
    // without a syncStatus (an offline boot, or any future caller that
    // never starts sync) -- there is no element here to update.
    setSyncStatus(text) {
      if (syncNotice) syncNotice.textContent = text;
    },
  };
}
