// Limits for what anyone on the internet can try: passwords, the connector's
// access code and its client registrations. Counted in the login_failures
// table per client (IPv4 address, or IPv6 /64) and in total.
//
// A caller already over a limit is refused from two reads and no write, so an
// attack costs at most totalLimit counted tries per window however many
// addresses it uses. Every try that is let through is counted atomically
// before it is judged, so parallel ones cannot all slip in under the limit.
import { json } from "./http.js";

// No caller's window is longer than this, so older rows are always spent.
const LONGEST_WINDOW_MS = 60 * 60 * 1000;

// IPv6 users usually hold a whole /64, so one address per guess is free for
// them; count the /64 instead.
export function limitKey(ip) {
  if (!ip || !ip.includes(":")) return ip || "unknown";
  const [head, tail] = ip.toLowerCase().split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const groups = tail === undefined ? front : [...front, ...Array(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

const COUNT = `INSERT INTO login_failures (ip, count, window_start) VALUES (?1, 1, ?2)
  ON CONFLICT(ip) DO UPDATE SET
    count = CASE WHEN window_start <= ?3 THEN 1 ELSE count + 1 END,
    window_start = CASE WHEN window_start <= ?3 THEN ?2 ELSE window_start END
  RETURNING count, window_start`;

const mineKey = (request, name) => name + limitKey(request.headers.get("CF-Connecting-IP"));

// Counts one try. Returns the seconds to wait when the caller is over a limit,
// or 0 to go ahead. Without totalLimit only the caller's own tries count.
export async function countAttempt(db, request, { name = "", limit, totalLimit, windowMs }) {
  const now = Date.now();
  const since = now - windowMs;
  const total = `${name}*`;
  const caps = new Map([[mineKey(request, name), limit]]);
  if (totalLimit) caps.set(total, totalLimit);
  const keys = [...caps.keys()];
  const waitFor = (rows) => {
    if (!rows.length) return 0;
    return Math.max(1, Math.ceil((Math.max(...rows.map((r) => r.window_start)) + windowMs - now) / 1000));
  };

  const { results } = await db
    .prepare(`SELECT ip, count, window_start FROM login_failures WHERE ip IN (${keys.map(() => "?").join(", ")})`)
    .bind(...keys).all();
  const live = results.filter((r) => r.window_start > since);
  const refused = live.filter((r) => r.count >= caps.get(r.ip));
  if (refused.length) return waitFor(refused);

  const statements = keys.map((key) => db.prepare(COUNT).bind(key, now, since));
  // Clearing spent rows once per window keeps the scan rare.
  if (totalLimit && !live.some((r) => r.ip === total)) {
    statements.push(db.prepare("DELETE FROM login_failures WHERE window_start <= ?").bind(now - LONGEST_WINDOW_MS));
  }
  const counted = await db.batch(statements);
  return waitFor(keys.flatMap((key, i) => counted[i].results.filter((r) => r.count > caps.get(key))));
}

export const clearAttempts = (db, request, name = "") =>
  db.prepare("DELETE FROM login_failures WHERE ip = ?").bind(mineKey(request, name)).run();

export const tooMany = (seconds) => json({ error: "too many attempts" }, 429, { "retry-after": String(seconds) });
