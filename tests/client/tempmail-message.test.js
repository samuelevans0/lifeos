import { it, expect } from "vitest";
import { revealImages } from "../../client/ui/tempmail-message.js";

it("adds a real src alongside data-mail-src, without dropping the marker attribute", () => {
  const html = '<p>hi</p><img data-mail-src="https://track.test/pixel.gif">';
  const out = revealImages(html);
  expect(out).toContain('src="https://track.test/pixel.gif" data-mail-src="https://track.test/pixel.gif"');
});

it("handles multiple images independently", () => {
  const html = '<img data-mail-src="https://a.test/1.png"><img data-mail-src="https://b.test/2.png">';
  const out = revealImages(html);
  expect(out).toContain('src="https://a.test/1.png"');
  expect(out).toContain('src="https://b.test/2.png"');
});

it("leaves html with no deferred images untouched", () => {
  const html = "<p>no images here</p>";
  expect(revealImages(html)).toBe(html);
});
