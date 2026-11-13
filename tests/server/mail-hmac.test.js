// tests/server/mail-hmac.test.js
import { it, expect } from "vitest";
import { verifyIngestSignature, signIngestForTest } from "../../src/lib/mail-hmac.js";

const enc = new TextEncoder();

it("verifies a correctly signed payload", async () => {
  const raw = enc.encode("hello world");
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await signIngestForTest("secret1", ts, raw);
  expect(await verifyIngestSignature("secret1", ts, raw, sig)).toBe(true);
});

it("rejects a tampered signature", async () => {
  const raw = enc.encode("hello world");
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await signIngestForTest("secret1", ts, raw);
  expect(await verifyIngestSignature("secret1", ts, raw, sig.slice(0, -1) + (sig.at(-1) === "0" ? "1" : "0"))).toBe(false);
});

it("rejects the wrong secret", async () => {
  const raw = enc.encode("hello world");
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = await signIngestForTest("secret1", ts, raw);
  expect(await verifyIngestSignature("wrong-secret", ts, raw, sig)).toBe(false);
});

it("rejects a stale timestamp outside the skew window", async () => {
  const raw = enc.encode("hello world");
  const ts = String(Math.floor(Date.now() / 1000) - 10000);
  const sig = await signIngestForTest("secret1", ts, raw);
  expect(await verifyIngestSignature("secret1", ts, raw, sig)).toBe(false);
});

it("is independent of Tempmail's mail-hmac secret space (same algorithm, different keys never cross-verify)", async () => {
  const raw = enc.encode("hello world");
  const ts = String(Math.floor(Date.now() / 1000));
  const sigForMail = await signIngestForTest("mail-secret", ts, raw);
  expect(await verifyIngestSignature("tempmail-secret", ts, raw, sigForMail)).toBe(false);
});
