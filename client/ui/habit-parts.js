import { MAX_PARTS } from "../core/habit-parts.js";

function node(tag, className, props = {}) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  return Object.assign(el, props);
}

// One line per part on the tile. A goal of 1 is a checkbox; anything larger
// is a stepper whose number can be typed, since nobody taps + fifty times.
// onSet(partId, value) saves and refreshes. Returns { el, paint(parts) }.
export function partLines(habit, onSet) {
  const list = node("ul", "habit-parts");
  const painters = habit.parts.map((part) => {
    const line = node("li", "habit-part");
    const name = node("span", "habit-part-name", { textContent: part.name });
    let current = part.value;
    let saving = 0;
    let show;

    async function set(next) {
      current = Math.max(0, Math.trunc(Number(next)) || 0);
      draw();
      saving += 1;
      try {
        await onSet(part.id, current);
      } finally {
        saving -= 1;
      }
    }

    function draw() {
      line.classList.toggle("habit-part-done", current >= part.target);
      show();
    }

    if (part.target === 1) {
      const label = node("label", "habit-part-tick");
      const box = node("input", "check", { type: "checkbox" });
      box.addEventListener("change", () => set(box.checked ? 1 : 0));
      show = () => { box.checked = current >= 1; };
      label.append(name, box);
      line.append(label);
    } else {
      const step = (text, label, by) => {
        const button = node("button", "habit-step", { type: "button", textContent: text });
        button.setAttribute("aria-label", `${label} ${part.name}`);
        button.addEventListener("click", () => set(current + by));
        return button;
      };
      const input = node("input", "habit-part-count", {
        type: "text", inputMode: "numeric", maxLength: 6, autocomplete: "off",
      });
      input.setAttribute("aria-label", `${part.name} today, goal ${part.target}`);
      const fit = () => { input.style.width = `${Math.max(1, input.value.length) + 0.5}ch`; };
      input.addEventListener("input", fit);
      input.addEventListener("focus", () => input.select());
      input.addEventListener("keydown", (event) => { if (event.key === "Enter") input.blur(); });
      input.addEventListener("change", () => {
        if (/^\d+$/.test(input.value.trim())) set(input.value);
        else show();
      });
      show = () => { input.value = String(current); fit(); };
      // The name and the count are one label, so a tap on either one types.
      const words = node("label", "habit-part-words");
      const amount = node("span", "habit-part-amount");
      amount.append(input, node("span", "", { textContent: `/${part.target}` }));
      words.append(name, amount);
      const steps = node("div", "habit-part-steps");
      steps.append(step("−", "Decrease", -1), step("+", "Increase", 1));
      line.append(words, steps);
    }
    list.append(line);
    draw();

    return (value) => {
      // Mid-save or mid-typing, what is on screen is newer than the store.
      if (saving > 1 || line.querySelector("input[type=text]:focus")) return;
      if (value === current) return;
      current = value;
      draw();
    };
  });
  return { el: list, paint: (parts) => painters.forEach((paint, i) => paint(parts[i].value)) };
}

// The create/edit list: a name and a goal per line. A fresh blank line
// appears as soon as the last one is used, and blank lines are ignored.
export function partsEditor() {
  const el = node("fieldset", "habit-parts-editor");
  const heading = node("legend", "habits-add-label", { textContent: "What counts, and how many a day" });
  const lines = node("div", "habit-parts-lines");
  el.append(heading, lines);

  const rows = () => [...lines.children];
  const nameOf = (row) => row.querySelector(".habit-parts-name");
  const goalOf = (row) => row.querySelector(".habit-parts-goal");

  function addLine(part = {}) {
    const first = lines.children.length === 0;
    const row = node("div", "habit-parts-line");
    row.dataset.partId = part.id || "";
    const name = node("input", "habits-add-input habit-parts-name", {
      type: "text", maxLength: 60, value: part.name || "", placeholder: first ? "Push-ups" : "Add another",
    });
    name.setAttribute("aria-label", "Part name");
    const goal = node("input", "habits-add-input habit-parts-goal", {
      type: "number", min: "1", max: "999999", step: "1", inputMode: "numeric",
      value: part.target ?? "", placeholder: first ? "20" : "1",
    });
    goal.setAttribute("aria-label", "Daily goal");
    const remove = node("button", "habit-parts-remove", { type: "button", textContent: "×" });
    remove.setAttribute("aria-label", "Remove this part");
    remove.addEventListener("click", () => {
      row.remove();
      grow();
      nameOf(rows().at(-1)).focus();
    });
    name.addEventListener("input", grow);
    row.append(name, goal, remove);
    lines.append(row);
  }

  function grow() {
    const all = rows();
    all.forEach((row) => nameOf(row).setCustomValidity(""));
    if (all.length < MAX_PARTS && (!all.length || nameOf(all.at(-1)).value.trim())) addLine();
  }

  const read = () => rows()
    .map((row) => ({
      id: row.dataset.partId || undefined,
      name: nameOf(row).value.trim(),
      target: goalOf(row).value,
    }))
    .filter((part) => part.name);

  return {
    el,
    read,
    set(parts = []) {
      lines.textContent = "";
      parts.forEach((part) => addLine(part));
      grow();
    },
    // Says so on the field itself when nothing was filled in.
    valid() {
      if (read().length) return true;
      const name = nameOf(rows()[0]);
      name.setCustomValidity("Add at least one thing to count.");
      name.reportValidity();
      return false;
    },
  };
}
