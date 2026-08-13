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
