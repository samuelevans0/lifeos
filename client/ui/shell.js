export function greetingFor(hour) {
  if (hour < 12) return "GM";
  if (hour < 17) return "GA";
  if (hour < 21) return "GE";
  return "GN";
}

export function renderShell({ root, name, cards, dock, onNavigate, now = new Date() }) {
  root.textContent = "";

  const header = document.createElement("header");
  header.className = "greeting";
  header.textContent = `${greetingFor(now.getHours())}, ${name}`;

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
  for (const tile of dock) {
    const button = document.createElement("button");
    button.className = "tile";
    button.type = "button";
    button.dataset.app = tile.id;
    button.disabled = !tile.enabled;
    button.setAttribute("aria-label", tile.label);
    button.textContent = tile.icon;
    if (tile.enabled) button.addEventListener("click", () => onNavigate(tile.id));
    bar.append(button);
  }

  root.append(header, grid, bar);
}
