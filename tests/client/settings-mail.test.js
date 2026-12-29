// tests/client/settings-mail.test.js
import { it, expect } from "vitest";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../../client/ui/settings.js", import.meta.url), "utf8");

it("settings.js defines and wires a Mail section", () => {
  expect(source).toMatch(/function buildMailSection\(/);
  expect(source).toMatch(/buildMailSection\(fetchImpl\)/);
  expect(source).toContain("Allow AI to send email");
  expect(source).toContain("aiSendEnabled");
});

it("does not lock the device when connecting or disconnecting mail accounts", () => {
  const start = source.indexOf("async function refreshAccounts()");
  const end = source.indexOf("wrap.append(", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  expect(source.slice(start, end)).not.toMatch(/life\.locked/);
});
