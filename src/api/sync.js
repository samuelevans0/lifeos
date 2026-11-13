import { json, readJson, HttpError } from "../lib/http.js";
import { since, upsertMany, validateRow } from "../db/records.js";

const MAX_LIMIT = 500;

export async function handleSyncPull(request, env) {
  const url = new URL(request.url);
  const sinceMs = Number(url.searchParams.get("since")) || 0;
  // Compound cursor tie-break -- see the comment on since() (src/db/
  // records.js) for why a bare updated_at cursor silently drops rows at a
  // page boundary. Absent entirely (a first pull, or an older cached
  // cursor) falls through to the old bare-timestamp query, unchanged.
  const sinceId = url.searchParams.get("sinceId") || "";
  // `Number(null) || 200` (absent param) must default to 200, but
  // `Number("0") || 200` (an explicit limit=0) must NOT -- `||` can't tell
  // those apart because 0 is falsy. Distinguish "absent" from "explicitly 0"
  // first, then only fall back to 200 for a genuinely non-numeric value.
  const rawLimit = url.searchParams.get("limit");
  const parsedLimit = rawLimit === null ? 200 : Number(rawLimit);
  const limit = Math.min(Number.isFinite(parsedLimit) ? Math.max(parsedLimit, 0) : 200, MAX_LIMIT);
  return json(await since(env.DB, sinceMs, sinceId, limit));
}

export async function handleSyncPush(request, env) {
  const body = await readJson(request, 8 * 1024 * 1024);
  if (!Array.isArray(body.rows)) throw new HttpError(400, "rows must be an array");
  for (const row of body.rows) if (!validateRow(row)) throw new HttpError(400, "malformed row");

  return json(await upsertMany(env.DB, body.rows));
}
