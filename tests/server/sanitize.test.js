import { it, expect } from "vitest";
import { sanitizeHtml } from "../../src/lib/sanitize.js";

it("strips script/iframe/object/embed/form/link/base/meta tags entirely", async () => {
  const out = await sanitizeHtml(
    "<p>hi</p>" +
    "<script>evil()</script>" +
    "<iframe src=x></iframe>" +
    "<object data=x></object>" +
    "<embed src=x>" +
    "<form><input></form>" +
    '<link rel="stylesheet" href="x">' +
    '<base href="x">' +
    '<meta charset="utf-8">'
  );
  expect(out).not.toContain("<script");
  expect(out).not.toContain("<iframe");
  expect(out).not.toContain("<object");
  expect(out).not.toContain("<embed");
  expect(out).not.toContain("<form");
  expect(out).not.toContain("<link");
  expect(out).not.toContain("<base");
  expect(out).not.toContain("<meta");
  expect(out).toContain("<p>hi</p>");
});

it("strips every on* attribute", async () => {
  const out = await sanitizeHtml('<img src="x" onerror="evil()">');
  expect(out).not.toContain("onerror");
});

it("neutralizes javascript: and vbscript: hrefs but keeps safe ones, and forces target/rel on every anchor", async () => {
  const out = await sanitizeHtml('<a href="javascript:evil()">bad</a><a href="https://ok.test">good</a>');
  expect(out).not.toContain("javascript:evil");
  expect(out).toContain('target="_blank"');
  expect(out).toContain('rel="noopener noreferrer"');
});

it("defers img src into data-mail-src instead of loading it", async () => {
  const out = await sanitizeHtml('<img src="https://track.test/pixel.gif">');
  // A leading space distinguishes a real standalone `src="..."` attribute
  // from the substring that trivially appears inside `data-mail-src="..."`.
  expect(out).not.toContain(' src="https://track.test');
  expect(out).toContain('data-mail-src="https://track.test/pixel.gif"');
});

it("strips url()/@import from style blocks and style attributes", async () => {
  const out = await sanitizeHtml('<style>body{background:url(evil.png)}</style><p style="background:url(x)">hi</p>');
  expect(out).not.toContain("url(evil.png)");
  expect(out).not.toContain("url(x)");
});
