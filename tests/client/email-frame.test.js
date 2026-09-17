import { expect, it } from "vitest";
import { EMAIL_FRAME_SANDBOX } from "../../client/ui/email-frame.js";

it("lets a clicked sanitized email link open normally without granting document access", () => {
  expect(EMAIL_FRAME_SANDBOX).toContain("allow-popups");
  expect(EMAIL_FRAME_SANDBOX).toContain("allow-popups-to-escape-sandbox");
  expect(EMAIL_FRAME_SANDBOX).not.toContain("allow-scripts");
  expect(EMAIL_FRAME_SANDBOX).not.toContain("allow-same-origin");
  expect(EMAIL_FRAME_SANDBOX).not.toContain("allow-forms");
});
