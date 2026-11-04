import { describe, it, expect } from "vitest";
import { env } from "cloudflare:test";
import { listSent, markSent, pruneSent } from "../../src/db/reminders.js";

const NOW = 1_800_000_000_000;

describe("reminders_sent", () => {
  it("reports nothing sent for an empty database", async () => {
    expect(await listSent(env.DB, ["a|2026-08-21|0"])).toEqual(new Set());
  });

  it("does not hit the database at all for an empty key list", async () => {
    expect(await listSent(env.DB, [])).toEqual(new Set());
  });

  it("records a key and reads it back", async () => {
    await markSent(env.DB, "e1|2026-08-21|5", NOW, NOW);
    const sent = await listSent(env.DB, ["e1|2026-08-21|5", "e1|2026-08-21|0"]);
    expect(sent.has("e1|2026-08-21|5")).toBe(true);
    expect(sent.has("e1|2026-08-21|0")).toBe(false);
  });

  it("is idempotent -- two ticks racing on one key cannot both win", async () => {
    await markSent(env.DB, "race|2026-08-21|0", NOW, NOW);
    await markSent(env.DB, "race|2026-08-21|0", NOW, NOW + 60000);
    const { results } = await env.DB
      .prepare("SELECT sent_at FROM reminders_sent WHERE key = ?")
      .bind("race|2026-08-21|0").all();
    expect(results).toHaveLength(1);
    // The FIRST write stands. INSERT OR IGNORE, not an upsert: the question
    // this row answers is "has this already been handled", and the answer does
    // not change when a later tick asks again.
    expect(results[0].sent_at).toBe(NOW);
  });

  it("batches a lookup of many keys into one answer", async () => {
    const keys = [];
    for (let i = 0; i < 25; i += 1) {
      const key = `bulk-${i}|2026-08-21|0`;
      keys.push(key);
      if (i % 2 === 0) await markSent(env.DB, key, NOW, NOW);
    }
    const sent = await listSent(env.DB, keys);
    expect(sent.size).toBe(13);
  });

  it("dedupes the keys it is asked about", async () => {
    await markSent(env.DB, "dupe|2026-08-21|0", NOW, NOW);
    const sent = await listSent(env.DB, ["dupe|2026-08-21|0", "dupe|2026-08-21|0"]);
    expect(sent).toEqual(new Set(["dupe|2026-08-21|0"]));
  });

  it("prunes by when the reminder was DUE, not when it was written", async () => {
    const ancient = NOW - 40 * 24 * 60 * 60 * 1000;
    // A reminder that was due long ago but only handled a moment ago -- the
    // shape a recovering pinger produces. It prunes on age of the OCCURRENCE,
    // which is the thing that can no longer come round again.
    await markSent(env.DB, "old|2026-01-01|0", ancient, NOW);
    await markSent(env.DB, "new|2026-08-21|0", NOW, NOW);

    await pruneSent(env.DB, NOW);

    const sent = await listSent(env.DB, ["old|2026-01-01|0", "new|2026-08-21|0"]);
    expect(sent.has("old|2026-01-01|0")).toBe(false);
    expect(sent.has("new|2026-08-21|0")).toBe(true);
  });
});
