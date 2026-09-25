import { expect, it } from "vitest";
import { frameEmailHtml } from "../../src/lib/email-frame.js";

it("gives a bare email a light reading baseline while hiding blocked images", () => {
  const html = frameEmailHtml("<p>Hello Samuel</p>");
  expect(html).toContain('data-samuelos-email-base');
  expect(html).toContain('background: #fff');
  expect(html).toContain('color: #202124');
  expect(html).toContain('img[data-mail-src]:not([src]) { display: none !important; }');
  expect(html).toContain("<p>Hello Samuel</p>");
});

it("keeps authored email styles later in the cascade", () => {
  const html = frameEmailHtml('<html><head><style>body { color: black; }</style></head><body>Hi</body></html>');
  expect(html.indexOf('data-samuelos-email-base')).toBeLessThan(html.indexOf('body { color: black; }'));
});
