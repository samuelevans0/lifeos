import { it, expect } from "vitest";
import { verifyIngestSignature, signIngestForTest } from "../../src/lib/tempmail-hmac.js";

const SECRET = "test-ingest-secret";

it("accepts a correctly signed request within the skew window", async () => {
  const now = Math.floor(Date.now() / 1000);
  const raw = new TextEncoder().encode("hello");
  const sig = await signIngestForTest(SECRET, String(now), raw);
  expect(await verifyIngestSignature(SECRET, String(now), raw, sig, now)).toBe(true);
});

it("rejects a tampered signature", async () => {
  const now = Math.floor(Date.now() / 1000);
  const raw = new TextEncoder().encode("hello");
  expect(await verifyIngestSignature(SECRET, String(now), raw, "0".repeat(64), now)).toBe(false);
});

it("rejects a timestamp outside the 300s skew window", async () => {
  const now = Math.floor(Date.now() / 1000);
  const raw = new TextEncoder().encode("hello");
  const staleTs = String(now - 400);
  const sig = await signIngestForTest(SECRET, staleTs, raw);
  expect(await verifyIngestSignature(SECRET, staleTs, raw, sig, now)).toBe(false);
});

it("rejects a non-numeric timestamp", async () => {
  const raw = new TextEncoder().encode("hello");
  const sig = await signIngestForTest(SECRET, "not-a-number", raw);
  expect(await verifyIngestSignature(SECRET, "not-a-number", raw, sig)).toBe(false);
});
