// Leave scrolling and horizontal message actions alone until a downward
// gesture starts at the top of the inbox.
export function pullToRefresh(list, refresh) {
  let origin, distance = 0, busy = false;
  const threshold = 76;
  function reset() {
    origin = null;
    distance = 0;
    list.removeAttribute("data-pull");
    list.style.removeProperty("--pull-y");
    list.style.removeProperty("--pull-turn");
  }
  list.addEventListener("touchstart", event => {
    if (busy) return;
    reset();
    if (event.touches.length !== 1) return;
    for (let el = event.target; el; el = el.parentElement) {
      // Lists are always one pixel scrollable (app.css) and can rest there.
      if (el.scrollTop > 1) return;
      if (el === list) break;
    }
    origin = event.touches[0];
  }, {passive:true});
  list.addEventListener("touchmove", event => {
    if (!origin) return;
    if (event.touches.length !== 1 || event.defaultPrevented || !event.cancelable) return reset();
    const touch = event.touches[0];
    const y = touch.clientY - origin.clientY;
    const x = Math.abs(touch.clientX - origin.clientX);
    if (!distance) {
      if (Math.max(Math.abs(y), x) < 5) return;
      if (y <= x) return reset();
    }
    event.preventDefault();
    distance = Math.max(0, y);
    const offset = 110 * (1 - Math.exp(-distance / 105));
    list.dataset.pull = distance >= threshold ? "ready" : "drag";
    list.style.setProperty("--pull-y", offset + "px");
    list.style.setProperty("--pull-turn", (offset * 5) + "deg");
  }, {passive:false});
  list.addEventListener("touchcancel", () => { if (!busy) reset(); });
  list.addEventListener("touchend", async () => {
    if (!origin || busy) return;
    if (distance < threshold) return reset();
    busy = true;
    origin = null;
    list.dataset.pull = "loading";
    list.setAttribute("aria-busy","true");
    list.style.setProperty("--pull-y","52px");
    try {
      await Promise.all([refresh(), new Promise(resolve => setTimeout(resolve, 380))]);
    } finally {
      list.removeAttribute("aria-busy");
      busy = false;
      reset();
    }
  });
}
