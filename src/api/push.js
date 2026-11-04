// POST /api/push/subscribe -- stores a PushSubscription so /api/tick has
// somewhere to deliver the 9 AM debrief. Session-gated centrally by
// src/index.js (this path is not in OPEN_PATHS and is not the /api/tick
// machine-endpoint branch), so no checkOrigin/requireSession call here --
// same reasoning as src/api/settings.js's header comment.
import { json, readJson, HttpError } from "../lib/http.js";
import { addPushSubscription } from "../db/push.js";

export async function handlePushSubscribe(request, env) {
  const body = await readJson(request);
  const endpoint = body.endpoint;
  const p256dh = body.keys && body.keys.p256dh;
  const auth = body.keys && body.keys.auth;

  if (typeof endpoint !== "string" || !endpoint.startsWith("https://")) {
    throw new HttpError(400, "invalid subscription");
  }
  if (typeof p256dh !== "string" || !p256dh || typeof auth !== "string" || !auth) {
    throw new HttpError(400, "invalid subscription");
  }

  await addPushSubscription(env.DB, { endpoint, p256dh, auth });
  return json({ ok: true });
}

// GET /api/push/vapid-key -- Task 19 needs this, not Task 18: the client
// can't call pushManager.subscribe() without an applicationServerKey (the
// VAPID PUBLIC key, RFC 8292), and nothing before this exposed
// env.VAPID_PUBLIC_KEY to the browser. Not secret by design -- it's handed
// to every push service and every subscriber -- but still routed through
// the same session gate as every other route here (src/index.js) rather
// than special-cased, since there's no reason for it to be reachable
// pre-auth either.
//
// Review finding: returning { vapidPublicKey: env.VAPID_PUBLIC_KEY }
// unconditionally means an unset binding at deploy time -- Task 20's
// checklist item, exactly the kind of thing that gets missed once --
// silently answers { } (JSON.stringify drops an undefined value), and the
// failure only surfaces two layers downstream in the browser as a generic
// "Could not enable notifications," with nothing pointing at the real
// cause. Guarded explicitly so the error names the problem at its source.
export async function handleVapidPublicKey(request, env) {
  if (!env.VAPID_PUBLIC_KEY) {
    throw new HttpError(500, "VAPID_PUBLIC_KEY is not configured on this deployment");
  }
  return json({ vapidPublicKey: env.VAPID_PUBLIC_KEY });
}
