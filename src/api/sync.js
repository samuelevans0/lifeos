import { json, readJson, HttpError, checkOrigin } from "../lib/http.js";
import { requireSession } from "../lib/session.js";
import { since, upsertMany, validateRow } from "../db/records.js";

const MAX_LIMIT = 500;

export async function handleSyncPull(request, env) {
  await requireSession(request, env);
  const url = new URL(request.url);
  const sinceMs = Number(url.searchParams.get("since")) || 0;
  const limit = Math.min(Number(url.searchParams.get("limit")) || 200, MAX_LIMIT);
  return json(await since(env.DB, sinceMs, limit));
}

export async function handleSyncPush(request, env) {
  await requireSession(request, env);
  if (!checkOrigin(request)) throw new HttpError(403, "bad origin");

  const body = await readJson(request, 8 * 1024 * 1024);
  if (!Array.isArray(body.rows)) throw new HttpError(400, "rows must be an array");
  for (const row of body.rows) if (!validateRow(row)) throw new HttpError(400, "malformed row");

  return json(await upsertMany(env.DB, body.rows));
}
