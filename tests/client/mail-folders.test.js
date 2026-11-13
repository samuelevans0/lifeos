// This project adds no DOM environment (Global Constraints) -- mounting
// behavior for mail.js/mail-folders.js is verified live via
// scripts/verify-mail.mjs (Task 20). This test only pins that every module
// this task touches is a real, loadable ES module with the expected named
// exports, catching a typo in an export name before Task 15+ tries to
// import it.
import { it, expect } from "vitest";

it("mail.js exports mountMail", async () => {
  const mod = await import("../../client/ui/mail.js");
  expect(typeof mod.mountMail).toBe("function");
});

it("mail-folders.js exports mountFolderSidebar and prefetchMail", async () => {
  const mod = await import("../../client/ui/mail-folders.js");
  expect(typeof mod.mountFolderSidebar).toBe("function");
  expect(typeof mod.prefetchMail).toBe("function");
});
