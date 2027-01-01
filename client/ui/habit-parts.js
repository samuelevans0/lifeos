import { amount, MAX_PARTS } from "../core/habit-parts.js";

function node(tag, className, props = {}) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  return Object.assign(el, props);
}

// The "each + adds" field, shared by count habits and parts.
export function stepInput(className, value = 1) {
  return node("input", className, { type: "number", min: "0.01", max: "999999", step: "any", inputMode: "decimal", value });
}

// One line per part on the tile, laid out like a count habit: - on the left,
// the name and count in the middle, + on the right. A goal of 1 is a checkbox; anything larger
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
      current = amount(next);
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
        type: "text", inputMode: "decimal", maxLength: 9, autocomplete: "off",
      });
      input.setAttribute("aria-label", `${part.name} today, goal ${part.target}`);
      const fit = () => { input.style.width = `${Math.max(1, input.value.length) + 0.5}ch`; };
      input.addEventListener("input", fit);
      input.addEventListener("focus", () => input.select());
      input.addEventListener("keydown", (event) => { if (event.key === "Enter") input.blur(); });
      input.addEventListener("change", () => {
        const typed = input.value.trim().replace(",", ".");
        if (/^(\d+\.?\d*|\.\d+)$/.test(typed)) set(typed);
        else show();
      });
      show = () => { input.value = String(current); fit(); };
      // The name and the count are one label, so a tap on either one types.
      const words = node("label", "habit-part-words");
      const total = node("span", "habit-part-amount");
      total.append(input, node("span", "", { textContent: `/${part.target}` }));
      words.append(name, total);
      line.append(step("−", "Decrease", -part.step), words, step("+", "Increase", part.step));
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

// The create/edit list: a name per line, then its goal and step once named. A fresh blank line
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
    const step = stepInput("habits-add-input habit-parts-step", part.step);
    const amounts = node("div", "habit-parts-amounts");
    for (const [text, input] of [["Goal", goal], ["Each + adds", step]]) {
      const label = node("label", "habits-step-field", { textContent: text });
      label.append(input);
      amounts.append(label);
    }
    const remove = node("button", "habit-parts-remove", { type: "button", textContent: "×" });
    remove.setAttribute("aria-label", "Remove this part");
    remove.addEventListener("click", () => {
      row.remove();
      grow();
      nameOf(rows().at(-1)).focus();
    });
    name.addEventListener("input", grow);
    row.append(name, remove, amounts);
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
      step: row.querySelector(".habit-parts-step").value,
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
