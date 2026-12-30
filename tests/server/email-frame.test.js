import { expect, it } from "vitest";
import { frameEmailHtml, mailBodyResponse, mailFrameShell, preparedBody } from "../../src/lib/email-frame.js";

it("gives a bare email a dark reading baseline while hiding blocked images", () => {
  const html = frameEmailHtml("<p>Hello Samuel</p>");
  expect(html).toContain('data-samuelos-email-base');
  expect(html).toContain('background: #060609 !important');
  expect(html).toContain('color: #d6dbd2 !important');
  expect(html).toContain('body :not(svg):not(svg *)');
  expect(html).toContain('img[data-mail-src]:not([src]) { display: none !important; }');
  expect(html).toContain("<p>Hello Samuel</p>");
});

it("overrides a plain message's own text colours so it stays readable on dark", async () => {
  const html = await mailBodyResponse('<div style="color:#000;background:#fff">Hi</div>').text();
  expect(html).toContain('body :not(svg):not(svg *)');
  expect(html).toContain('document.body.querySelectorAll("*").forEach(darken)');
});

it("shows mail its sender designed in its own colours, on white", async () => {
  for (const original of [
    '<table><tr><td style="color:#000">Hi</td></tr></table>',
    '<div style="background-color:#9146ff;color:#fff">Hi</div>',
    '<style>.card { background: url(https://x.test/ufo.png) }</style><div class="card">Hi</div>',
    '<div bgcolor="#9146ff">Hi</div>',
  ]) {
    const html = await mailBodyResponse(original, true).text();
    expect(html).toContain(original);
    expect(html).toContain('background: #fff; color: #000;');
    expect(html).not.toContain("#060609");
    expect(html).not.toContain("darken");
  }
});

it("fetches from the sender's server only when images are on", () => {
  const policy = (on) => mailBodyResponse("<p>Hi</p>", on).headers.get("content-security-policy");
  expect(policy(false)).toContain("img-src data:;");
  expect(policy(false)).toContain("font-src data:;");
  expect(policy(true)).toContain("img-src https: http: data:;");
  expect(policy(true)).toContain("default-src 'none'");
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

it("restores saved masked addresses as text and prevents another proxy rewrite", async () => {
  const encoded = "23" + Array.from("hello@example.org", c => (c.charCodeAt(0) ^ 35).toString(16).padStart(2, "0")).join("");
  const response = mailBodyResponse(`<span data-cfemail="${encoded}">[email protected]</span>`);
  expect(response.headers.get("cache-control")).toContain("no-transform");
  expect(await response.text()).toContain("hello@example.org");
});

it("keeps Outlook replies with a quoted layout or signature on the padded dark reader", () => {
  for (const quote of ['<div id="divRplyFwdMsg">', '<hr><b>From:</b> Sender<br><b>Sent:</b> Today']) {
    const html = frameEmailHtml('<div style="background-color:rgb(255, 255, 255)">Thanks</div><table><tr><td>Signature</td></tr></table>' + quote + '<table bgcolor="#eee"></table>');
    expect(html).toContain("padding: 1.1rem");
  }
});

it("lets only its own scripts run in the page prepared mail is written into", async () => {
  const shell = await mailFrameShell();
  const policy = shell.headers.get("content-security-policy");
  const scripts = policy.match(/script-src ([^;]+)/)[1];
  expect(scripts).not.toMatch(/unsafe|nonce|https?:|\*/);
  const hash = async (html) => {
    const script = html.match(/<script[^>]*>([\s\S]*?)<\/script>/)[1];
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script));
    return `'sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}'`;
  };
  expect(scripts).toContain(await hash(await shell.text()));
  for (const html of ["<p>Hi</p>", '<table bgcolor="#eee"><tr><td>Sale</td></tr></table>']) {
    expect(scripts).toContain(await hash((await preparedBody("a", html)).html));
  }
});
