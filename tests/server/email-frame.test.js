import { expect, it } from "vitest";
import { frameEmailHtml } from "../../src/lib/email-frame.js";

it("gives a bare email a dark SamuelOS reading baseline", () => {
  const html = frameEmailHtml("<p>Hello Samuel</p>");
  expect(html).toContain('data-samuelos-email-base');
  expect(html).toContain('background: #101312');
  expect(html).toContain('color: #d6dbd2');
  expect(html).toContain('font-family: ui-sans-serif');
  expect(html).toContain("<p>Hello Samuel</p>");
});

it("keeps authored email styles later in the cascade", () => {
  const html = frameEmailHtml('<html><head><style>body { color: black; }</style></head><body>Hi</body></html>');
  expect(html.indexOf('data-samuelos-email-base')).toBeLessThan(html.indexOf('body { color: black; }'));
});
