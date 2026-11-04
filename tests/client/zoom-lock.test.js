// The three things that were actually wrong when this shipped, in order of
// how easy each is to reintroduce:
//
//   1. Listening without `{ passive: false }`. Touch-adjacent listeners are
//      passive by default, preventDefault on a passive listener is a no-op
//      with a console warning, and the code reads as correct the whole time.
//   2. Not calling preventDefault at all -- the entire point.
//   3. Throwing when there is no document, which would take boot() down in
//      the plain-node test environment this suite runs in.
import { describe, it, expect } from "vitest";
import { lockZoom } from "../../client/core/zoom-lock.js";

// A document stand-in. There is no jsdom in this project by design, and the
// contract under test is small enough to state directly.
function fakeTarget() {
  const listeners = [];
  return {
    listeners,
    addEventListener: (name, fn, options) => listeners.push({ name, fn, options }),
    removeEventListener: (name, fn) => {
      const i = listeners.findIndex((l) => l.name === name && l.fn === fn);
      if (i >= 0) listeners.splice(i, 1);
    },
  };
}

describe("lockZoom", () => {
  it("listens for all three WebKit pinch events", () => {
    const target = fakeTarget();
    lockZoom(target);
    expect(target.listeners.map((l) => l.name).sort())
      .toEqual(["gesturechange", "gestureend", "gesturestart"]);
  });

  it("registers non-passively, or preventDefault would be ignored", () => {
    const target = fakeTarget();
    lockZoom(target);
    for (const l of target.listeners) expect(l.options.passive).toBe(false);
  });

  it("prevents the default on a pinch", () => {
    const target = fakeTarget();
    lockZoom(target);
    let prevented = 0;
    for (const l of target.listeners) l.fn({ preventDefault: () => { prevented += 1; } });
    expect(prevented).toBe(3);
  });

  it("survives an event with no preventDefault rather than throwing", () => {
    const target = fakeTarget();
    lockZoom(target);
    expect(() => target.listeners[0].fn({})).not.toThrow();
  });

  it("returns a teardown that removes every listener", () => {
    const target = fakeTarget();
    const off = lockZoom(target);
    off();
    expect(target.listeners).toHaveLength(0);
  });

  it("is a no-op off the browser, so importing main.js under node is safe", () => {
    expect(() => lockZoom(undefined)()).not.toThrow();
    expect(() => lockZoom({})()).not.toThrow();
  });
});
