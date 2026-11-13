import { it, expect, beforeEach } from "vitest";
import { env } from "cloudflare:test";
import {
  listAddresses, createAddress, relabelAddress, deleteAddress,
  resolveOrCreateAddress, listInbox, getMessage, markRead, markUnread,
  deleteMessage, insertMessage, getTmSettings, setDefaultExpiryHours,
  setAddressExpiry, sweepTempmail,
} from "../../src/db/tempmail.js";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM tm_messages").run();
  await env.DB.prepare("DELETE FROM tm_addresses").run();
  await env.DB.prepare("DELETE FROM tm_settings").run();
});

it("creates, relabels and lists addresses with message/unread counts", async () => {
  await createAddress(env.DB, { id: "a1", localPart: "shop", label: null, createdAt: 1, expiresAt: 999999999999 });
  await insertMessage(env.DB, {
    id: "m1", addressId: "a1", fromAddr: null, fromName: null, toAddr: null,
    subject: "hi", textBody: null, htmlBody: null, snippet: "hi",
    attachmentsJson: null, sizeBytes: 10, ingestSignature: "sig1", createdAt: 100,
  });
  await relabelAddress(env.DB, "a1", "Shop stuff");
  const rows = await listAddresses(env.DB);
  expect(rows).toEqual([expect.objectContaining({
    id: "a1", localPart: "shop", label: "Shop stuff",
    messageCount: 1, unreadCount: 1,
  })]);
});

it("deletes an address and cascades its messages", async () => {
  await createAddress(env.DB, { id: "a1", localPart: "gone", label: null, createdAt: 1, expiresAt: 999999999999 });
  await insertMessage(env.DB, {
    id: "m1", addressId: "a1", fromAddr: null, fromName: null, toAddr: null,
    subject: "x", textBody: null, htmlBody: null, snippet: "x",
    attachmentsJson: null, sizeBytes: 1, ingestSignature: "sig2", createdAt: 1,
  });
  await deleteAddress(env.DB, "a1");
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_messages").first();
  expect(n.n).toBe(0);
});

it("resolveOrCreateAddress reuses an existing address and creates a new one under the cap", async () => {
  const existing = await resolveOrCreateAddress(env.DB, { localPart: "known", now: 1, maxAddresses: 500, expiryHours: 24 });
  const again = await resolveOrCreateAddress(env.DB, { localPart: "known", now: 2, maxAddresses: 500, expiryHours: 24 });
  expect(again.id).toBe(existing.id);

  const fresh = await resolveOrCreateAddress(env.DB, { localPart: "brand-new", now: 3, maxAddresses: 500, expiryHours: 24 });
  expect(fresh).not.toBeNull();
  // Verify return shape uses camelCase, not snake_case
  expect(fresh).toHaveProperty("localPart");
  expect(fresh).toHaveProperty("autoCreated");
  expect(fresh).toHaveProperty("createdAt");
  expect(fresh.autoCreated).toBe(true); // rowToAddress converts auto_created to boolean
});

it("resolveOrCreateAddress returns null once the cap is reached, but keeps serving existing ones", async () => {
  await createAddress(env.DB, { id: "known", localPart: "known", label: null, createdAt: 1, expiresAt: 999999999999 });
  const stmts = [];
  for (let i = 0; i < 499; i++) {
    stmts.push(env.DB.prepare(
      "INSERT INTO tm_addresses (id, local_part, auto_created, created_at, expires_at) VALUES (?, ?, 1, 1, 999999999999)"
    ).bind(`f${i}`, `filler${i}`));
  }
  await env.DB.batch(stmts);

  const blocked = await resolveOrCreateAddress(env.DB, { localPart: "brand-new", now: 1, maxAddresses: 500, expiryHours: 24 });
  expect(blocked).toBeNull();

  const allowed = await resolveOrCreateAddress(env.DB, { localPart: "known", now: 1, maxAddresses: 500, expiryHours: 24 });
  expect(allowed.id).toBe("known");
});

it("insertMessage dedupes on ingest_signature (a relay retry is a no-op)", async () => {
  await createAddress(env.DB, { id: "a1", localPart: "x", label: null, createdAt: 1, expiresAt: 999999999999 });
  const row = {
    id: "m1", addressId: "a1", fromAddr: null, fromName: null, toAddr: null,
    subject: "s", textBody: null, htmlBody: null, snippet: "s",
    attachmentsJson: null, sizeBytes: 1, ingestSignature: "dup-sig", createdAt: 1,
  };
  await insertMessage(env.DB, row);
  await insertMessage(env.DB, { ...row, id: "m2", subject: "different" });
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_messages").first();
  expect(n.n).toBe(1);
});

it("paginates the inbox newest-first with a stable keyset cursor", async () => {
  await createAddress(env.DB, { id: "a1", localPart: "x", label: null, createdAt: 1, expiresAt: 999999999999 });
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, snippet, created_at) VALUES ('m1','a1','older','o',100)"),
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, snippet, created_at) VALUES ('m2','a1','newer','n',200)"),
  ]);
  const page = await listInbox(env.DB, { addressId: null, cursor: null, pageSize: 50 });
  expect(page.messages.map((m) => m.subject)).toEqual(["newer", "older"]);
  expect(page.nextCursor).toBeNull();
});

it("keyset-paginates across a created_at tie without dropping or duplicating a row", async () => {
  await createAddress(env.DB, { id: "a1", localPart: "x", label: null, createdAt: 1, expiresAt: 999999999999 });
  // Create 4 messages: two with created_at=300 (tie), one at 200, one at 100
  // ORDER BY created_at DESC, id DESC means: newer-first, then highest id first
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, snippet, created_at) VALUES ('m4','a1','oldest','o',100)"),
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, snippet, created_at) VALUES ('m3','a1','middle','m',200)"),
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, snippet, created_at) VALUES ('m2','a1','tied-b','tb',300)"),
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, snippet, created_at) VALUES ('m1','a1','tied-a','ta',300)"),
  ]);

  // Page 1: pageSize=2 should return m2 and m1 (both at created_at=300, sorted by id DESC so m2 comes before m1)
  const page1 = await listInbox(env.DB, { addressId: null, cursor: null, pageSize: 2 });
  expect(page1.messages.map((m) => m.id)).toEqual(["m2", "m1"]);
  expect(page1.nextCursor).not.toBeNull();

  // Page 2: use the cursor from page 1 to fetch remaining messages
  const page2 = await listInbox(env.DB, { addressId: null, cursor: page1.nextCursor, pageSize: 2 });
  expect(page2.messages.map((m) => m.id)).toEqual(["m3", "m4"]);
  // Should be no third page (nextCursor null) since we've fetched all rows
  expect(page2.nextCursor).toBeNull();

  // Verify no duplication across pages
  const allPagedIds = [...page1.messages.map((m) => m.id), ...page2.messages.map((m) => m.id)];
  expect(allPagedIds).toEqual(["m2", "m1", "m3", "m4"]);
  expect(new Set(allPagedIds).size).toBe(4); // All unique
});

it("marks a message read on getMessage and can be marked unread again", async () => {
  await createAddress(env.DB, { id: "a1", localPart: "x", label: null, createdAt: 1, expiresAt: 999999999999 });
  await env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m1','a1','s',1)").run();
  let row = await getMessage(env.DB, "m1");
  expect(row.readAt).toBeNull();
  await markRead(env.DB, "m1", 999);
  row = await getMessage(env.DB, "m1");
  expect(row.readAt).toBe(999);
  await markUnread(env.DB, "m1");
  row = await getMessage(env.DB, "m1");
  expect(row.readAt).toBeNull();
});

it("deleteMessage removes exactly one row", async () => {
  await createAddress(env.DB, { id: "a1", localPart: "x", label: null, createdAt: 1, expiresAt: 999999999999 });
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m1','a1','a',1)"),
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m2','a1','b',2)"),
  ]);
  await deleteMessage(env.DB, "m1");
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_messages").first();
  expect(n.n).toBe(1);
});

it("getTmSettings defaults to 24 hours when no row exists, and setDefaultExpiryHours upserts", async () => {
  expect(await getTmSettings(env.DB)).toEqual({ defaultExpiryHours: 24, lastSweepAt: null });
  await setDefaultExpiryHours(env.DB, 6);
  expect((await getTmSettings(env.DB)).defaultExpiryHours).toBe(6);
});

it("createAddress and resolveOrCreateAddress both store and return expiresAt", async () => {
  await createAddress(env.DB, { id: "a1", localPart: "manual", label: null, createdAt: 1000, expiresAt: 1000 + 3600 });
  const rows = await listAddresses(env.DB);
  expect(rows[0].expiresAt).toBe(1000 + 3600);

  const auto = await resolveOrCreateAddress(env.DB, { localPart: "auto", now: 2000, maxAddresses: 500, expiryHours: 2 });
  expect(auto.expiresAt).toBe(2000 + 2 * 3600);
});

it("setAddressExpiry re-arms an existing address's timer", async () => {
  await createAddress(env.DB, { id: "a1", localPart: "x", label: null, createdAt: 1000, expiresAt: 1000 + 3600 });
  await setAddressExpiry(env.DB, "a1", 5000);
  const rows = await listAddresses(env.DB);
  expect(rows[0].expiresAt).toBe(5000);
});

it("sweepTempmail deletes an expired address and cascades its messages, but leaves an unexpired one (and its messages) alone", async () => {
  const NOW = 1_000_000_000;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at, expires_at) VALUES ('expired','expired',1,1,?)").bind(NOW - 10),
    env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at, expires_at) VALUES ('alive','alive',0,1,?)").bind(NOW + 10000),
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m1','expired','old',1)"),
    env.DB.prepare("INSERT INTO tm_messages (id, address_id, subject, created_at) VALUES ('m2','alive','keep',1)"),
  ]);
  await sweepTempmail(env.DB, NOW);
  const addresses = await env.DB.prepare("SELECT id FROM tm_addresses").all();
  expect(addresses.results.map((r) => r.id)).toEqual(["alive"]);
  const messages = await env.DB.prepare("SELECT id FROM tm_messages").all();
  expect(messages.results.map((r) => r.id)).toEqual(["m2"]);
});

it("sweepTempmail treats auto-created and hand-minted addresses identically -- auto_created no longer matters to it", async () => {
  const NOW = 1_000_000_000;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at, expires_at) VALUES ('auto-expired','a',1,1,?)").bind(NOW - 10),
    env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at, expires_at) VALUES ('manual-expired','m',0,1,?)").bind(NOW - 10),
  ]);
  await sweepTempmail(env.DB, NOW);
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_addresses").first();
  expect(n.n).toBe(0);
});
