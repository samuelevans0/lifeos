// SamuelOS cron pinger. A separate Worker, PASTED into the Cloudflare
// dashboard by hand (Workers & Pages -> Create Worker -> paste this file's
// contents) -- it is NOT deployed by this repo's `npm run deploy:pages`,
// because a Pages-scoped API token cannot deploy Workers. Full paste-and-
// configure steps live in docs/DEPLOY.md.
//
// Every minute (see wrangler.toml's cron trigger), HMAC-signs a timestamped
// body and POSTs it to `${APP_ORIGIN}/api/tick`. The signature scheme MUST
// match src/lib/hmac.js's documented contract exactly -- that module is the
// source of truth, not this file: header `X-Tick-Signature` carries the hex
// HMAC-SHA256 of the raw body, keyed with TICK_SECRET; the body is exactly
// `{"ts": <unix seconds integer>}`, and signing the body itself (not a
// separate header) is what stops `ts` from being altered independently of
// the signature that vouches for it.
//
// APP_ORIGIN must carry NO trailing slash -- see docs/DEPLOY.md's dedicated
// warning. My Email lost hours to exactly this class of bug on a different
// endpoint (a trailing slash missed the router's exact-match and fell
// through to the static-asset handler's 405).
const enc = new TextEncoder();

async function signBody(secret, body) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export default {
  async scheduled(_event, env, ctx) {
    const body = JSON.stringify({ ts: Math.floor(Date.now() / 1000) });
    const signature = await signBody(env.TICK_SECRET, body);
    ctx.waitUntil(
      fetch(`${env.APP_ORIGIN}/api/tick`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-tick-signature": signature },
        body,
      }),
    );
  },
};
