// Pins the app shell's Content-Security-Policy and the two coding rules that
// keep it cheap.
//
// The policy lives in a <meta> tag in public/index.html, so nothing on the
// server can rewrite it per response -- which means it is easy to loosen or
// tighten by accident and nothing else in the suite notices. This test is the
// thing that notices.
//
// Why style-src has no 'unsafe-inline': client/ sets run-time values (dnd.js's
// drag transform, shell.js's card count, swipe offsets, gym columns, usage
// bars) through CSSOM -- el.style.x and style.setProperty -- which CSP does not
// govern. Verified in headless Chromium 143 on 2026-12-11: those writes apply
// under `style-src 'self'`, while setAttribute("style") and style="..." markup
// are blocked. So client code must use CSSOM or classes, never style attributes,
// and the rules below keep it that way.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";

const ROOT = new URL("../../", import.meta.url).pathname;

function clientFiles(dir = join(ROOT, "client")) {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? clientFiles(full) : [full];
  }).filter((f) => f.endsWith(".js"));
}

const html = readFileSync(join(ROOT, "public/index.html"), "utf8");
const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/);
const policy = Object.fromEntries(
  (csp ? csp[1] : "").split(";").map((d) => {
    const [name, ...values] = d.trim().split(/\s+/);
    return [name, values];
  }),
);

describe("the app shell CSP", () => {
  it("is present in public/index.html", () => {
    expect(csp, "no CSP meta tag in public/index.html").not.toBeNull();
  });

  // Cloudflare injects its analytics beacon into every HTML response on the
  // 374585.xyz zone; without these two sources the page logs a CSP error on
  // every load. Nothing else from off-origin may run or be called.
  it("allows no script but this origin's own bundle and the zone's beacon", () => {
    expect(policy["script-src"]).toEqual(["'self'", "https://static.cloudflareinsights.com"]);
  });

  it("allows no inline style; CSSOM writes do not need it", () => {
    expect(policy["style-src"]).toEqual(["'self'"]);
  });

  it("defaults to this origin only, and names the dangerous sinks", () => {
    expect(policy["default-src"]).toEqual(["'self'"]);
    expect(policy["connect-src"]).toEqual(["'self'", "https://cloudflareinsights.com"]);
    expect(policy["font-src"]).toEqual(["'self'"]);
    expect(policy["img-src"]).toEqual(["'self'", "data:"]);
    expect(policy["base-uri"]).toEqual(["'none'"]);
    expect(policy["form-action"]).toEqual(["'none'"]);
    expect(policy["object-src"]).toEqual(["'none'"]);
  });

  // Browsers ignore frame-ancestors in a meta tag and log an error for it.
  // src/index.js sends it as a header instead (tests/server/health.test.js).
  it("leaves frame-ancestors to the response header", () => {
    expect(policy["frame-ancestors"]).toBeUndefined();
  });

  it("lets no image in from the network -- remote images in mail would track the reader", () => {
    const sources = [...(policy["img-src"] || []), ...(policy["default-src"] || [])];
    expect(sources.some((s) => /^(https?:|\*)/.test(s))).toBe(false);
  });
});

describe("the coding rules that keep the policy working", () => {
  const files = clientFiles();

  it("finds the client files it means to check", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  // iconSvg() takes a key from a fixed internal table, so its markup is
  // constant and cannot carry anything an attacker supplied. Anything else
  // going through innerHTML is an injection path (and a style="..." in it
  // would be blocked by the policy), so the rule is exact rather than advisory.
  it("only ever assigns iconSvg() markup through innerHTML", () => {
    const offenders = [];
    for (const file of files) {
      const lines = readFileSync(file, "utf8").split("\n");
      lines.forEach((line, i) => {
        const m = line.match(/\.innerHTML\s*=\s*(.+?);?\s*$/);
        if (!m) return;
        const rhs = m[1].replace(/`/g, "").trim();
        // A literal key, or the one helper's own `icon` parameter, or a
        // ternary between two literals. The parameter is covered by the next
        // test, which pins what its callers pass.
        if (/^iconSvg\(("[a-z]+"|icon)\)$/.test(rhs)) return;
        if (/^\w+ \? iconSvg\("[a-z]+"\) : iconSvg\("[a-z]+"\)$/.test(rhs)) return;
        offenders.push(`${file.replace(ROOT, "")}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  // The one permitted indirection: item(label, icon, ...) forwards `icon` to
  // iconSvg. Every caller must name an icon from the literal table.
  it("passes iconSvg only literal icon names", () => {
    const text = readFileSync(join(ROOT, "client/ui/mail-threads.js"), "utf8");
    // `append(item(...))` matches the call sites, not the declaration.
    const calls = [...text.matchAll(/append\(item\(\s*("[^"]*"|[A-Za-z_$][\w$.]*)\s*,\s*("[^"]*"|[A-Za-z_$][\w$.]*)?/g)];
    expect(calls.length).toBeGreaterThan(5);
    for (const [, , icon] of calls) {
      expect(icon, `item() called with a non-literal icon: ${icon}`).toMatch(/^"[a-z]+"$/);
    }
  });

  it("sets no style attribute, which style-src 'self' blocks", () => {
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(text, `${file} sets a style attribute`).not.toMatch(/setAttribute\(\s*["'`]style["'`]/);
    }
  });

  it("builds no inline event handler and no javascript: URL", () => {
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(text, `${file} builds an inline handler`).not.toMatch(/\son(error|load|click|mouse[a-z]+|touch[a-z]+)\s*=/);
      expect(text, `${file} has a javascript: URL`).not.toMatch(/javascript:/);
      expect(text, `${file} uses innerHTML twice on one element or document.write`).not.toMatch(/document\.write/);
    }
  });
});