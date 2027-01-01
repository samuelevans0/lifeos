import { key } from "../core/account.js";

// Keep hidden apps in their saved slots. Newly available apps follow the saved ones.
export function mergeDockOrder(saved, visible) {
  const order = [...new Set(saved.filter(id => typeof id === "string"))];
  let i = 0;
  return order.map(id => visible.includes(id) ? visible[i++] : id).concat(visible.slice(i));
}

export function phoneDock(tiles) {
  const phone = matchMedia("(max-width: 860px)");
  const storageKey = key("phone.dock");
  const defaults = [...tiles.children];
  const ids = () => [...tiles.children].map(b => b.dataset.app);
  let saved = [], drag, suppress = false;
  try {
    const value = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(value)) saved = value;
  } catch { /* Storage may be blocked. Keep the in-memory order. */ }

  function save() {
    saved = mergeDockOrder(saved, ids());
    try { localStorage.setItem(storageKey, JSON.stringify(saved)); } catch { /* Session only. */ }
  }

  function move(button, index) {
    const buttons = [...tiles.children];
    if (!buttons[index] || buttons[index] === button) return;
    const old = buttons.map(b => b.offsetLeft);
    const after = buttons.indexOf(button) < index;
    tiles.insertBefore(button, after ? buttons[index].nextSibling : buttons[index]);
    buttons.forEach((b, i) => {
      const shift = old[i] - b.offsetLeft;
      if (shift) b.animate([{ translate: shift + "px" }, { translate: "0px" }], { duration: 145, easing: "ease-out" });
    });
  }

  function finish(commit) {
    if (!drag) return;
    clearTimeout(drag.timer);
    if (drag.active) {
      drag.button.classList.remove("dock-lift");
      if (commit) save();
      else tiles.append(...drag.before);
    }
    drag = null;
  }

  function layout() {
    finish(false);
    const buttons = [...defaults];
    if (phone.matches) {
      const rank = b => saved.indexOf(b.dataset.app) < 0 ? saved.length : saved.indexOf(b.dataset.app);
      buttons.sort((a, b) => rank(a) - rank(b));
    }
    tiles.append(...buttons);
  }
  layout();
  phone.addEventListener("change", layout);
  tiles.addEventListener("contextmenu", e => { if (phone.matches) e.preventDefault(); });
  tiles.addEventListener("pointerdown", e => {
    if (!phone.matches || !e.isPrimary || e.button !== 0 || drag) return;
    suppress = false;
    const button = e.target.closest(".tile");
    if (!button) return;
    button.setPointerCapture(e.pointerId);
    drag = { button, id: e.pointerId, x: e.clientX, y: e.clientY, before: [...tiles.children] };
    drag.timer = setTimeout(() => {
      if (!tiles.isConnected || !button.hasPointerCapture(e.pointerId)) return finish(false);
      // Capture on the stationary parent so moving a button cannot interrupt the gesture.
      tiles.setPointerCapture(e.pointerId);
      drag.active = suppress = true;
      button.classList.add("dock-lift");
    }, 320);
  });
  tiles.addEventListener("pointermove", e => {
    if (drag?.id !== e.pointerId) return;
    if (!drag.active) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 10) {
        suppress = true;
        finish(false);
      }
      return;
    }
    const rect = tiles.getBoundingClientRect();
    const n = tiles.children.length;
    const index = Math.floor((e.clientX - rect.left) * n / rect.width);
    move(drag.button, Math.max(0, Math.min(index, n - 1)));
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    tiles.addEventListener(type, e => {
      if (drag?.id === e.pointerId && (type !== "lostpointercapture" || !drag.active || e.target === tiles)) finish(type === "pointerup");
    });
  }
  tiles.addEventListener("click", e => {
    if (suppress && e.detail) e.stopImmediatePropagation();
    suppress = false;
  }, true);
  tiles.addEventListener("keydown", e => {
    if (!phone.matches || !e.altKey || !["ArrowLeft","ArrowRight"].includes(e.key)) return;
    const button = e.target.closest(".tile");
    if (!button || drag) return;
    e.preventDefault();
    move(button, [...tiles.children].indexOf(button) + (e.key === "ArrowLeft" ? -1 : 1));
    save();
    button.focus();
  });
  return () => { finish(false); phone.removeEventListener("change", layout); };
}
