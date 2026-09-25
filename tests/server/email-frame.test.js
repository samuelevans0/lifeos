import { expect, it } from "vitest";
import { frameEmailHtml, mailBodyResponse } from "../../src/lib/email-frame.js";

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

it("allows only the unique trusted sizing script in a Mail body", async () => {
  const first = mailBodyResponse("<p>Short message</p>");
  const second = mailBodyResponse("<p>Short message</p>");
  const html = await first.text();
  const nonce = html.match(/<script nonce="([^"]+)"/)[1];
  expect(nonce).toHaveLength(24);
  expect(first.headers.get("content-security-policy")).toContain(`script-src 'nonce-${nonce}'`);
  expect(first.headers.get("content-security-policy")).not.toContain("'unsafe-inline' 'self'");
  expect((await second.text()).match(/<script nonce="([^"]+)"/)[1]).not.toBe(nonce);
  expect(html).toContain('type: "samuelos:mail-body-height"');
  expect(html.startsWith("<!doctype html>")).toBe(true);
  expect(html).toContain("height: auto !important");
});
