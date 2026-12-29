import { it, expect, beforeEach } from "vitest";
import { SELF, env } from "cloudflare:test";
import { signIngestForTest } from "../../src/lib/tempmail-hmac.js";
import { deleteAddress, sweepTempmail, createAddress } from "../../src/db/tempmail.js";
import { LIMITS, handleIngest } from "../../src/tempmail/ingest.js";

const BASE = "https://os.test";

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM tm_messages").run();
  await env.DB.prepare("DELETE FROM tm_addresses").run();
  await env.DB.prepare("DELETE FROM tm_burned_addresses").run();
});

async function ingest(rawText, { to = "netflix@374585.xyz", from = "no-reply@netflix.test", ts, secret, delivery, over } = {}) {
  const raw = new TextEncoder().encode(rawText);
  const t = ts || Math.floor(Date.now() / 1000).toString();
  const sig = await signIngestForTest(secret || "test-ingest-secret", t, raw);
  const request = new Request(BASE + "/ingest", {
    method: "POST",
    headers: {
      "content-type": "message/rfc822",
      "x-mail-timestamp": t,
      "x-mail-signature": sig,
      "x-mail-from": from,
      "x-mail-to": to,
      ...(delivery ? { "x-mail-delivery": delivery } : {}),
    },
    body: raw,
  });
  return over ? handleIngest(request, { ...env, ...over }) : SELF.fetch(request);
}

const SAMPLE =
  "From: Netflix <no-reply@netflix.test>\r\n" +
  "To: netflix@374585.xyz\r\n" +
  "Subject: Your code is 449128\r\n" +
  "Content-Type: text/html\r\n\r\n" +
  "<p>Code 449128 <script>evil()</script></p>";

it("creates the address on first delivery and stores the sanitized message", async () => {
  const res = await ingest(SAMPLE);
  expect(await res.json()).toEqual({ action: "accept" });
  const addr = await env.DB.prepare("SELECT * FROM tm_addresses WHERE local_part = 'netflix'").first();
  expect(addr.auto_created).toBe(1);
  const msg = await env.DB.prepare("SELECT * FROM tm_messages").first();
  expect(msg.subject).toBe("Your code is 449128");
  expect(msg.html_body).not.toContain("<script");
  expect(msg.snippet).toContain("449128");
});

it("accepts the next secret only while one is set", async () => {
  const over = { INGEST_SECRET_NEXT: "next" };
  expect((await ingest(SAMPLE, { secret: "next" })).status).toBe(401);
  expect((await ingest(SAMPLE, { secret: "wrong", over })).status).toBe(401);
  expect(await (await ingest(SAMPLE, { secret: "next", over })).json()).toEqual({ action: "accept" });
  expect(await (await ingest(SAMPLE, { over })).json()).toEqual({ action: "accept" });
});

it("reuses an existing address instead of duplicating it", async () => {
  const now = Math.floor(Date.now() / 1000);
  await ingest(SAMPLE, { ts: String(now) });
  await ingest(SAMPLE, { ts: String(now + 1) });
  const { results } = await env.DB.prepare("SELECT id FROM tm_addresses").all();
  expect(results.length).toBe(1);
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_messages").first();
  expect(n.n).toBe(2);
});

it("folds plus-addressing onto the base local part", async () => {
  await ingest(SAMPLE, { to: "netflix+signup@374585.xyz" });
  const { results } = await env.DB.prepare("SELECT local_part FROM tm_addresses").all();
  expect(results.map((r) => r.local_part)).toEqual(["netflix"]);
});

it("rejects a wrong domain, a bad signature and a stale timestamp", async () => {
  expect(await (await ingest(SAMPLE, { to: "x@elsewhere.test" })).json())
    .toEqual({ action: "reject", reason: "550 5.1.1 no such mailbox" });
  expect((await ingest(SAMPLE, { secret: "wrong" })).status).toBe(401);
  expect((await ingest(SAMPLE, { ts: "1000000" })).status).toBe(401);
});

it("rejects a malformed local part without creating a row", async () => {
  const res = await ingest(SAMPLE, { to: "a..b@374585.xyz" });
  expect((await res.json()).action).toBe("reject");
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_addresses").first();
  expect(n.n).toBe(0);
});

it("stops creating new addresses at the cap but keeps serving existing ones", async () => {
  await env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at, expires_at) VALUES ('a1','known',0,1,999999999999)").run();
  const stmts = [];
  for (let i = 0; i < 499; i++) {
    stmts.push(env.DB.prepare("INSERT INTO tm_addresses (id, local_part, auto_created, created_at, expires_at) VALUES (?, ?, 1, 1, 999999999999)")
      .bind(`f${i}`, `filler${i}`));
  }
  await env.DB.batch(stmts);
  const blocked = await ingest(SAMPLE, { to: "brand-new@374585.xyz" });
  expect((await blocked.json()).action).toBe("reject");
  const allowed = await ingest(SAMPLE, { to: "known@374585.xyz" });
  expect(await allowed.json()).toEqual({ action: "accept" });
});

it("truncates an oversized body on a byte boundary, never splitting a character", async () => {
  const big = "From: a@b.test\r\nSubject: big\r\n\r\n" + "é".repeat(200000);
  await ingest(big, { to: "big@374585.xyz" });
  const msg = await env.DB.prepare("SELECT text_body FROM tm_messages").first();
  const bytes = new TextEncoder().encode(msg.text_body).byteLength;
  expect(bytes).toBeLessThanOrEqual(LIMITS.storedBodyBytes + 32);
  expect(msg.text_body).toContain("[truncated]");
  expect(msg.text_body).not.toContain("�");
});

it("accepts a message with a malformed numeric HTML entity instead of 500ing", async () => {
  // &#x110000; is one past the max valid Unicode codepoint (0x10FFFF) --
  // String.fromCodePoint throws RangeError for it, and htmlToSnippetText
  // runs on every inbound HTML-only message with no surrounding try/catch,
  // so this is attacker-reachable (anyone who can mail a 374585.xyz
  // address can trigger it) and must not turn into a 500.
  const raw =
    "From: a@b.test\r\nSubject: bad entity\r\nContent-Type: text/html\r\n\r\n" +
    "<p>broken &#x110000; entity</p>";
  const res = await ingest(raw, { to: "badentity@374585.xyz" });
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ action: "accept" });
});

it("dedupes a relay retry via ingest_signature", async () => {
  const now = String(Math.floor(Date.now() / 1000));
  await ingest(SAMPLE, { ts: now, to: "retry@374585.xyz" });
  const res2 = await ingest(SAMPLE, { ts: now, to: "retry@374585.xyz" });
  expect(await res2.json()).toEqual({ action: "accept" });
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_messages").first();
  expect(n.n).toBe(1);
});

for (const mode of ["manual", "scheduled", "before sweep"]) {
  it(`rejects later delivery to a burned address (${mode})`, async () => {
    await ingest(SAMPLE);
    const address = await env.DB.prepare("SELECT id FROM tm_addresses").first();
    if (mode === "manual") await deleteAddress(env.DB, address.id);
    else {
      const now = Math.floor(Date.now() / 1000);
      await env.DB.prepare("UPDATE tm_addresses SET expires_at = ? WHERE id = ?").bind(now - 1, address.id).run();
      if (mode === "scheduled") await sweepTempmail(env.DB, now);
    }
    for (const to of ["netflix@374585.xyz", "NETFLIX+signup@374585.xyz"]) {
      expect((await (await ingest(SAMPLE, { to })).json()).action).toBe("reject");
    }
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_addresses").first()).n).toBe(0);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM tm_messages").first()).n).toBe(0);
    await createAddress(env.DB, { id: "recreated", localPart: "netflix", createdAt: 1, expiresAt: null });
    expect((await (await ingest(SAMPLE)).json()).action).toBe("accept");
  });
}

it("refuses everything when INGEST_SECRET is unset, even a body signed with the key \"undefined\"", async () => {
  const raw = new TextEncoder().encode(SAMPLE);
  const t = Math.floor(Date.now() / 1000).toString();
  const sig = await signIngestForTest("undefined", t, raw);
  const res = await handleIngest(new Request(BASE + "/ingest", {
    method: "POST",
    headers: { "x-mail-timestamp": t, "x-mail-signature": sig, "x-mail-from": "a@example.test", "x-mail-to": "netflix@374585.xyz" },
    body: raw,
  }), { ...env, INGEST_SECRET: undefined });
  expect(res.status).toBe(401);
});

it("acknowledges a retry after a lost response without storing another copy", async () => {
  const delivery = crypto.randomUUID();
  for (let i = 0; i < 2; i++) {
    expect(await (await ingest(SAMPLE, { delivery })).json()).toEqual({ action: "accept" });
  }
  expect((await env.DB.prepare("SELECT count(*) AS n FROM tm_messages").first()).n).toBe(1);
});
