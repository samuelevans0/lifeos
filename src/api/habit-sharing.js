import { randomUrlToken, sha256Url } from "../lib/mail-oauth.js";

const guestOrigin = "https://wintershroud.github.io";
const token = /^[A-Za-z0-9_-]{43}$/;
const idFormat = /^[A-Za-z0-9_-]{22}$/;
const expiry = 86400000;

function summary(input) {
  if (!input || !/^\d{4}-\d{2}-\d{2}$/.test(input.day)) return null;
  const { day, done, total, streak } = input;
  if (![done, total, streak].every((n) => Number.isInteger(n) && n >= 0 && n <= 10000) || done > total) return null;
  return JSON.stringify({ day, done, total, streak });
}
async function body(request) {
  if (!request.headers.get("content-type")?.startsWith("application/json")) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  let bytes = 0;
  let raw = "";
  const decoder = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 2048) { await reader.cancel(); return null; }
    raw += decoder.decode(value, { stream: true });
  }
  try { return JSON.parse(raw + decoder.decode()); } catch { return null; }
}
function reply(data, status = 200, cors = false) {
  return Response.json(data, { status, headers: {
    "Cache-Control": "no-store",
    ...(cors ? { "Access-Control-Allow-Origin": guestOrigin, Vary: "Origin" } : {}),
  } });
}

export async function handleHostHabitShare(request, { DB }) {
  if (request.method === "GET") {
    const { results } = await DB.prepare("SELECT id,name,guest IS NOT NULL AS connected,guest_summary FROM habit_shares WHERE guest IS NOT NULL OR created > ? ORDER BY created").bind(Date.now() - expiry).all();
    return reply(results.map(({ guest_summary, ...row }) => ({ ...row, summary: JSON.parse(guest_summary) })));
  }
  const input = await body(request);
  if (!input) return reply(null, 400);
  if (request.method === "POST" && input.action === "invite") {
    const name = typeof input.name === "string" ? input.name.trim() : "";
    if (!name || name.length > 40) return reply(null, 400);
    const code = randomUrlToken();
    const now = Date.now();
    await DB.prepare("DELETE FROM habit_shares WHERE guest IS NULL AND created <= ?").bind(now - expiry).run();
    const row = await DB.prepare("INSERT INTO habit_shares(id,name,invite,created) SELECT ?,?,?,? WHERE (SELECT count(*) FROM habit_shares) < 8 RETURNING id")
      .bind(randomUrlToken(16), name, await sha256Url(code), now).first();
    return row ? reply({ code }) : reply(null, 409);
  }
  if (request.method === "POST" && input.action === "progress") {
    const value = summary(input.summary);
    if (!value) return reply(null, 400);
    await DB.prepare("UPDATE habit_shares SET host_summary=? WHERE guest IS NOT NULL AND host_summary IS NOT ?").bind(value, value).run();
    return reply(true);
  }
  if (request.method === "DELETE" && input.all === true) {
    await DB.prepare("DELETE FROM habit_shares").run();
    return reply(true);
  }
  if (request.method === "DELETE" && idFormat.test(input.id)) {
    await DB.prepare("DELETE FROM habit_shares WHERE id=?").bind(input.id).run();
    return reply(true);
  }
  return reply(null, 400);
}

export async function handleGuestHabitShare(request, { DB }) {
  if (request.headers.get("Origin") !== guestOrigin) return reply(null, 403);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: {
    "Access-Control-Allow-Origin": guestOrigin, "Access-Control-Allow-Methods": "POST",
    "Access-Control-Allow-Headers": "content-type", Vary: "Origin",
  } });
  if (request.method !== "POST") return reply(null, 405, true);
  const input = await body(request);
  if (!input || typeof input.key !== "string" || !token.test(input.key)) return reply(null, 400, true);
  const key = await sha256Url(input.key);
  if (input.action === "join" && typeof input.code === "string" && token.test(input.code)) {
    const invite = await sha256Url(input.code);
    const joined = await DB.prepare("UPDATE habit_shares SET guest=?, invite=NULL WHERE invite=? AND guest IS NULL AND created > ? RETURNING id")
      .bind(key, invite, Date.now() - expiry).first();
    const existing = joined || await DB.prepare("SELECT id FROM habit_shares WHERE guest=?").bind(key).first();
    return existing ? reply(true, 200, true) : reply(null, 404, true);
  }
  if (input.action === "leave") {
    await DB.prepare("DELETE FROM habit_shares WHERE guest=?").bind(key).run();
    return reply(true, 200, true);
  }
  if (input.action === "exchange") {
    const value = input.summary == null ? null : summary(input.summary);
    if (input.summary != null && !value) return reply(null, 400, true);
    const now = Date.now();
    if (value) await DB.prepare("UPDATE habit_shares SET guest_summary=?, guest_at=? WHERE guest=? AND guest_summary IS NOT ? AND guest_at <= ?").bind(value, now, key, value, now - 60000).run();
    const row = await DB.prepare("SELECT host_summary, guest_summary FROM habit_shares WHERE guest=?").bind(key).first();
    return row ? reply({ summary: JSON.parse(row.host_summary), saved: value === null || value === row.guest_summary }, 200, true) : reply(null, 404, true);
  }
  return reply(null, 400, true);
}
