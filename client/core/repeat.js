import { addDays, weekdayOf, daysInMonth, compare } from "./civil.js";

// nextOccurrence(rule, fromIso): Compute the next occurrence of a repeating task.
// Every kind returns a date strictly after fromIso, or null.
// Repeats: days, weeks, weekdays, monthlyDate (with clamping), monthlyNth (with skipping), yearly.

function pad(n) {
  return String(n).padStart(2, "0");
}

function build(y, m, d) {
  return `${String(y).padStart(4, "0")}-${pad(m)}-${pad(d)}`;
}

function shiftMonths(iso, count) {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7));
  const d = Number(iso.slice(8, 10));
  const total = (y * 12 + (m - 1)) + count;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  // Clamp, never overflow: 31 Jan + 1 month is 28/29 Feb, not 2/3 March.
  return build(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

// The date of the nth `weekday` in the given month, or null if it does not exist.
function nthWeekdayOfMonth(year, month, weekday, nth) {
  const first = build(year, month, 1);
  const offset = (weekday - weekdayOf(first) + 7) % 7;
  const day = 1 + offset + (nth - 1) * 7;
  return day <= daysInMonth(year, month) ? build(year, month, day) : null;
}

export function nextOccurrence(rule, fromIso) {
  if (!rule || typeof rule !== "object") return null;
  const n = Number(rule.n) > 0 ? Number(rule.n) : 1;

  switch (rule.kind) {
    case "days":
      return addDays(fromIso, n);

    case "weeks":
      return addDays(fromIso, n * 7);

    case "weekdays": {
      const days = Array.isArray(rule.weekdays) ? [...new Set(rule.weekdays)].sort((a, b) => a - b) : [];
      if (days.length === 0) return null;
      for (let i = 1; i <= 7; i++) {
        const candidate = addDays(fromIso, i);
        if (days.includes(weekdayOf(candidate))) return candidate;
      }
      return null;
    }

    case "monthlyDate":
      return shiftMonths(fromIso, n);

    case "monthlyNth": {
      const weekday = Array.isArray(rule.weekdays) ? rule.weekdays[0] : undefined;
      const nth = Number(rule.nth) > 0 ? Number(rule.nth) : 1;
      if (weekday === undefined) return null;
      let y = Number(fromIso.slice(0, 4));
      let m = Number(fromIso.slice(5, 7));
      // Search forward to find the next nth weekday strictly after fromIso.
      // The constant 48 is the number of candidate months to check. Since we advance
      // by n months per iteration, the total months searched is 48 × n, which grows
      // with n — this is intentional, providing longer search horizons for rules with
      // larger month increments.
      for (let i = 0; i < 48; i++) {
        const hit = nthWeekdayOfMonth(y, m, weekday, nth);
        if (hit && compare(hit, fromIso) > 0) return hit;
        m += n;
        while (m > 12) { m -= 12; y += 1; }
      }
      return null;
    }

    case "yearly": {
      const y = Number(fromIso.slice(0, 4)) + n;
      const m = Number(fromIso.slice(5, 7));
      const d = Number(fromIso.slice(8, 10));
      return build(y, m, Math.min(d, daysInMonth(y, m)));
    }

    default:
      return null;
  }
}
