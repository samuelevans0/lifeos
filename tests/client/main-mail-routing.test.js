// Pure-logic check on the DOCK array and the hash routing table -- this
// project has no jsdom, so DOM-mounting behavior is verified live via
// scripts/verify-mail.mjs (Task 20), not here. This test only pins that
// "mail" is a real, enabled dock entry and that "timer" is gone.
import { it, expect } from "vitest";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../../client/main.js", import.meta.url), "utf8");

it("the dock includes an enabled mail tile and no longer includes timer", () => {
  const dockMatch = source.match(/const DOCK = \[([\s\S]*?)\];/);
  expect(dockMatch).not.toBeNull();
  const dockBody = dockMatch[1];
  expect(dockBody).toMatch(/id:\s*"mail"[\s\S]*?enabled:\s*true/);
  expect(dockBody).not.toMatch(/id:\s*"timer"/);
});

it("onNavigate routes the mail tile to #/mail", () => {
  expect(source).toMatch(/if \(id === "mail"\) location\.hash = "#\/mail";/);
});
