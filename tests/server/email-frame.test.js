import { expect, it } from "vitest";
import { frameEmailHtml, mailBodyResponse } from "../../src/lib/email-frame.js";

it("gives a bare email a dark reading baseline while hiding blocked images", () => {
  const html = frameEmailHtml("<p>Hello Samuel</p>");
  expect(html).toContain('data-samuelos-email-base');
  expect(html).toContain('background: #101312 !important');
  expect(html).toContain('color: #d6dbd2 !important');
  expect(html).toContain('body :not(svg):not(svg *)');
  expect(html).toContain('img[data-mail-src]:not([src]) { display: none !important; }');
  expect(html).toContain("<p>Hello Samuel</p>");
});

it("overrides authored light surfaces without stripping the message's layout", async () => {
  const original = '<html><head><style>.card { background: white !important; color: black !important; }</style></head><body style="background:#fff !important"><table><tr><td class="card" style="color:#000 !important">Hi</td></tr></table></body></html>';
  const html = await mailBodyResponse(original).text();
  expect(html).toContain('<table><tr><td class="card"');
  expect(html).toContain('body :not(svg):not(svg *)');
  expect(html).toContain('document.body.querySelectorAll("*").forEach(darken)');
  expect(html).toContain('element.style.setProperty("background", "transparent", "important")');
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
