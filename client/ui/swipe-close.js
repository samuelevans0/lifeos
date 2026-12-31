// Swipe an open left-hand drawer away. The drawer follows the finger; a swipe
// past a third of its width, or a quick flick, closes it and anything less
// slides it back. Vertical scrolling and held folder drags are left alone.
export function swipeClose(drawer, scrim, close) {
  let start = null, x = 0, last = null, speed = 0, settling = false;

  function place(value) {
    x = value;
    drawer.style.translate = `${x}px 0`;
    scrim.style.opacity = String(1 + x / drawer.offsetWidth);
  }
  function clear() {
    start = last = null;
    x = speed = 0;
    drawer.style.removeProperty("translate");
    scrim.style.removeProperty("opacity");
  }
  async function settle(closing) {
    settling = true;
    start = null;
    const end = closing ? -drawer.offsetWidth : 0;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timing = { duration: still ? 0 : 180, easing: "cubic-bezier(.18,.84,.24,1)", fill: "forwards" };
    const moves = [
      drawer.animate([{ translate: `${x}px 0` }, { translate: `${end}px 0` }], timing),
      scrim.animate([{ opacity: scrim.style.opacity }, { opacity: closing ? 0 : 1 }], timing),
    ];
    await Promise.allSettled(moves.map(move => move.finished));
    if (closing) close();
    clear();
    for (const move of moves) move.cancel();
    settling = false;
  }

  function onStart(event) {
    if (settling) return;
    if (last) { settle(false); return; }
    start = event.touches.length === 1 ? event.touches[0] : null;
  }
  function onMove(event) {
    if (!start || settling) return;
    const touch = event.touches[0];
    const dx = touch.clientX - start.clientX;
    if (!last) {
      const dy = Math.abs(touch.clientY - start.clientY);
      if (Math.max(Math.abs(dx), dy) < 8) return;
      if (dx >= 0 || -dx <= dy || !event.cancelable || document.body.classList.contains("dnd-active")) {
        start = null;
        return;
      }
      // Opening may still be running, and would override the finger.
      for (const move of drawer.getAnimations()) move.finish();
    } else if (event.timeStamp > last.time) {
      speed = (touch.clientX - last.x) / (event.timeStamp - last.time);
    }
    last = { x: touch.clientX, time: event.timeStamp };
    event.preventDefault();
    place(Math.max(-drawer.offsetWidth, Math.min(0, dx)));
  }
  function onEnd(event) {
    if (!last || settling) { start = null; return; }
    const flick = event.timeStamp - last.time < 80 ? speed : 0;
    settle(event.type === "touchend" && flick < 0.3 && (flick < -0.4 || -x > drawer.offsetWidth / 3));
  }
  for (const el of [drawer, scrim]) {
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onEnd);
  }
}
