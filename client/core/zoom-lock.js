// Stops the page being pinch-zoomed on iOS.
//
// There are three separate ways a phone zooms this app, and they need three
// separate fixes -- fixing one and assuming it covered the others is the trap:
//
//   1. Pinch.        <- this file
//   2. Double-tap.   `touch-action: manipulation` in app.css.
//   3. Focusing an input whose font-size is under 16px, which iOS zooms into
//      unasked and never zooms back out of. Every control in this app was
//      0.85rem (13.6px). Fixed by the 16px rule in app.css's mobile block.
//
// `user-scalable=no` in the viewport meta does NOT cover (1): Safari has
// deliberately ignored it since iOS 10 on accessibility grounds, and there is
// no meta tag that brings it back. The only lever left is preventDefault on
// the non-standard `gesture*` events, which are WebKit-only -- which is fine,
// because WebKit is the only engine that ignores the meta tag.
//
// Deliberately NOT blocking ctrl+wheel or ctrl+plus: those are desktop
// browser zoom, they are an accessibility control, and the ask was about the
// phone. Nothing here fires on a desktop pointer.
export function lockZoom(target) {
  if (!target || typeof target.addEventListener !== "function") return () => {};

  const block = (event) => {
    // A pinch has already been recognised by the time gesturestart fires, so
    // there is no tap or scroll this can swallow by mistake.
    if (typeof event.preventDefault === "function") event.preventDefault();
  };

  // passive: false is the whole point. Touch-adjacent listeners default to
  // passive in every current browser, and preventDefault on a passive
  // listener is ignored with only a console warning -- the code would look
  // correct and do nothing.
  const options = { passive: false };
  const names = ["gesturestart", "gesturechange", "gestureend"];
  for (const name of names) target.addEventListener(name, block, options);

  return () => {
    for (const name of names) target.removeEventListener(name, block, options);
  };
}
