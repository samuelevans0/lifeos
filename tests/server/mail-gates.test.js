import { it, expect } from "vitest";
import { SELF } from "cloudflare:test";

const BASE = "https://os.test";

it("/ingest/mail is reachable with no session cookie and no Origin header", async () => {
  const res = await SELF.fetch(BASE + "/ingest/mail", {
    method: "POST",
    headers: { "x-mail-timestamp": "1", "x-mail-signature": "bad", "x-mail-to": "x@samuelevans.me" },
    body: new Uint8Array([1, 2, 3]),
  });
  // A bad signature still 401s from INSIDE handleMailIngest -- the point of
  // this test is that it reaches the handler at all, not what it decides.
  expect(res.status).toBe(401);
});
