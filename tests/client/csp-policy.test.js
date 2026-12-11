// Pins the app shell's Content-Security-Policy and the two coding rules that
// keep it cheap.
//
// The policy lives in a <meta> tag in public/index.html, so nothing on the
// server can rewrite it per response -- which means it is easy to loosen or
// tighten by accident and nothing else in the suite notices. This test is the
// thing that notices.
//
// Why style-src carries 'unsafe-inline' at all: twelve places in client/ set a
// value that only exists at run time -- dnd.js's drag transform, shell.js's
// card count, the mail and tempmail swipe offsets, the gym column count, the
// usage bars. `style-src 'self'` makes Chrome refuse every one of them, which
// reads as "the drag does not follow the pointer" and "the home grid is stuck
// at two columns" rather than as a CSP error. Inline CSS cannot execute, and
// nothing in client/ ever puts a variable string into HTML, so the allowance
// buys nothing for an attacker. The coding rules below are what make that
// second half true; drop one and the policy stops being free.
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

  it("allows no script but this origin's own bundle", () => {
    expect(policy["script-src"]).toEqual(["'self'"]);
  });

  it("allows inline styles, because client/ sets computed values through CSSOM", () => {
    expect(policy["style-src"]).toEqual(["'self'", "'unsafe-inline'"]);
  });

  it("defaults to this origin only, and names the dangerous sinks", () => {
    expect(policy["default-src"]).toEqual(["'self'"]);
    expect(policy["connect-src"]).toEqual(["'self'"]);
    expect(policy["font-src"]).toEqual(["'self'"]);
    expect(policy["img-src"]).toEqual(["'self'", "data:"]);
    expect(policy["base-uri"]).toEqual(["'none'"]);
    expect(policy["form-action"]).toEqual(["'none'"]);
    expect(policy["frame-ancestors"]).toEqual(["'none'"]);
    expect(policy["object-src"]).toEqual(["'none'"]);
  });

  it("lets no image in from the network -- remote images in mail would track the reader", () => {
    const sources = [...(policy["img-src"] || []), ...(policy["default-src"] || [])];
    expect(sources.some((s) => /^(https?:|\*)/.test(s))).toBe(false);
  });
});

describe("the coding rules that keep inline styles safe", () => {
  const files = clientFiles();

  it("finds the client files it means to check", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  // iconSvg() takes a key from a fixed internal table, so its markup is
  // constant and cannot carry anything an attacker supplied. Anything else
  // going through innerHTML would make `style-src 'unsafe-inline'` (and the
  // whole policy) a real hole, so the rule is exact rather than advisory.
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
    const calls = [...text.matchAll(/append\(item\(\s*("[^"]*"|[A-Za-z_$][\w$]*)\s*,\s*("[^"]*"|[A-Za-z_$][\w$]*)?/g)];
    expect(calls.length).toBeGreaterThan(5);
    for (const [, , icon] of calls) {
      expect(icon, `item() called with a non-literal icon: ${icon}`).toMatch(/^"[a-z]+"$/);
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