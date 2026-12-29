import { expect, it } from "vitest";
import { revealImages } from "../../src/lib/reveal-images.js";

it("reveals pictures, including thin spacers", () => {
  const out = revealImages('<img alt="a > b" width="600" data-mail-src="https://x.test/a.png?x=1&amp;y=2"><img width="600" height="1" data-mail-src="https://x.test/line.gif">');
  expect(out).toContain(' src="https://x.test/a.png?x=1&amp;y=2"');
  expect(out).toContain(' src="https://x.test/line.gif"');
});

it("leaves one-pixel trackers and unloadable addresses deferred", () => {
  for (const tag of [
    '<img width="1" height="1" data-mail-src="https://x.test/open.gif">',
    "<img height=0 width=0 data-mail-src=\"https://x.test/open.gif\">",
    '<img style="display:none;width:1px;height:1px" data-mail-src="https://x.test/open.gif">',
    '<img style="height:1px !important;width:1px !important" data-mail-src="https://x.test/open.gif">',
    '<img width="200" data-mail-src="cid:logo@x">',
  ]) expect(revealImages(tag)).toBe(tag);
});

it("does not mistake a 100-pixel image for a tracker", () => {
  expect(revealImages('<img width="100" height="16" style="max-width:1px;" data-mail-src="https://x.test/a.png">')).toContain(' src="https://x.test/a.png"');
});
