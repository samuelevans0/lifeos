import { describe, it, expect } from "vitest";
import { randomBytes, toHex, deriveAuthToken } from "../../client/core/crypto.js";

const ITER = 1000; // Production uses 600_000; tests use a low count for speed.
const SALT = "0123456789abcdef";

describe("randomBytes / toHex", () => {
  it("returns the requested length", () => {
    expect(randomBytes(32)).toHaveLength(32);
  });
  it("hex-encodes with two chars per byte, zero-padded", () => {
    expect(toHex(new Uint8Array([0, 15, 255]))).toBe("000fff");
  });
  it("does not repeat", () => {
    expect(toHex(randomBytes(32))).not.toBe(toHex(randomBytes(32)));
  });
});

describe("deriveAuthToken", () => {
  it("returns 64 lowercase hex chars", async () => {
    expect(await deriveAuthToken("hunter2", SALT, ITER)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is deterministic for the same password, salt and iteration count", async () => {
    const a = await deriveAuthToken("hunter2", SALT, ITER);
    const b = await deriveAuthToken("hunter2", SALT, ITER);
    expect(a).toBe(b);
  });

  it("differs for a different password", async () => {
    const a = await deriveAuthToken("hunter2", SALT, ITER);
    const b = await deriveAuthToken("hunter3", SALT, ITER);
    expect(a).not.toBe(b);
  });

  it("differs for a different salt", async () => {
    const a = await deriveAuthToken("hunter2", SALT, ITER);
    const b = await deriveAuthToken("hunter2", "fedcba9876543210", ITER);
    expect(a).not.toBe(b);
  });

  it("differs for a different iteration count", async () => {
    // Guards against the count being silently ignored, which would make the
    // 600k production value cosmetic.
    const a = await deriveAuthToken("hunter2", SALT, 1000);
    const b = await deriveAuthToken("hunter2", SALT, 2000);
    expect(a).not.toBe(b);
  });

  it("handles a unicode password", async () => {
    expect(await deriveAuthToken("café ☕ 日本語", SALT, ITER)).toMatch(/^[0-9a-f]{64}$/);
  });
});
