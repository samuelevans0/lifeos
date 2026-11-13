// Civil dates are "YYYY-MM-DD" strings. Nothing in this module returns a Date,
// and nothing outside this module may do calendar arithmetic. Keeping Date
// confined here is what keeps DST out of the streak and repeat engines.

function toParts(iso) {
  return [Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), Number(iso.slice(8, 10))];
}

function pad(n) {
  return String(n).padStart(2, "0");
}

export function daysInMonth(year, month) {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    return leap ? 29 : 28;
  }
  return [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

// Days since 1970-01-01 for a civil date. Howard Hinnant's days_from_civil.
function toEpochDay(iso) {
  const [y, m, d] = toParts(iso);
  const yAdj = m <= 2 ? y - 1 : y;
  const era = Math.floor(yAdj / 400);
  const yoe = yAdj - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
}

function fromEpochDay(z) {
  let zz = z + 719468;
  const era = Math.floor(zz / 146097);
  const doe = zz - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp + (mp < 10 ? 3 : -9);
  return `${String(m <= 2 ? y + 1 : y).padStart(4, "0")}-${pad(m)}-${pad(d)}`;
}

export function addDays(iso, n) {
  return fromEpochDay(toEpochDay(iso) + n);
}

export function diffDays(aIso, bIso) {
  return toEpochDay(aIso) - toEpochDay(bIso);
}

export function weekdayOf(iso) {
  // 1970-01-01 was a Thursday (4).
  return (((toEpochDay(iso) + 4) % 7) + 7) % 7;
}

export function compare(aIso, bIso) {
  return aIso < bIso ? -1 : aIso > bIso ? 1 : 0;
}

// The wall-clock date and time in `timezone` at instant `now`, as
// { date: "YYYY-MM-DD", minutes: <minutes since local midnight> }.
function wallClock(now, timezone) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  });
  const parts = {};
  for (const p of fmt.formatToParts(now)) parts[p.type] = p.value;
  const hour = parts.hour === "24" ? 0 : Number(parts.hour);
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: hour * 60 + Number(parts.minute),
  };
}

export function todayCivil(now, timezone, dayBoundary = "00:00") {
  const { date, minutes } = wallClock(now, timezone);
  const boundary = Number(dayBoundary.slice(0, 2)) * 60 + Number(dayBoundary.slice(3, 5));
  return minutes < boundary ? addDays(date, -1) : date;
}

// The offset of `timezone` from UTC at instant `ms`, in minutes.
// Intl can tell us the wall clock at an instant; formatting that wall clock
// back AS IF it were UTC and subtracting gives the offset. `ms` must be a
// whole number of seconds, which every caller below guarantees.
function offsetAt(ms, timezone) {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  });
  const p = {};
  for (const part of fmt.formatToParts(ms)) p[part.type] = part.value;
  const hour = p.hour === "24" ? 0 : Number(p.hour);
  const asUtc = Date.UTC(
    Number(p.year), Number(p.month) - 1, Number(p.day),
    hour, Number(p.minute), Number(p.second),
  );
  return (asUtc - ms) / 60000;
}

// Does instant `ms` actually read as `dateIso` `time` in `timezone`?
// This is the check that makes the DST cases below decidable instead of
// guessed: a candidate is right only if it renders back to what was asked
// for.
function rendersAs(ms, timezone, dateIso, time) {
  const { date, minutes } = wallClock(ms, timezone);
  return date === dateIso
    && minutes === Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
}

// The UTC instant at which the wall clock in `timezone` reads
// `dateIso` `time`.
//
// The naive instant is treated as if it were UTC, so the first offset lookup
// can land on the wrong side of a DST transition. Rather than blindly
// re-basing (which converges on the WRONG side of a spring-forward gap --
// 02:30 on a US spring-forward date resolves backwards to 01:30 EST), each
// candidate is verified by rendering it back.
//
// The two pathological cases resolve rather than throw:
//   - A time that happens twice (fall back) takes the FIRST occurrence:
//     the first candidate verifies, so it is returned.
//   - A time that does not exist (spring forward) has NO valid candidate,
//     and resolves FORWARD past the gap -- 02:30 becomes 03:30 EDT. That is
//     what moment-timezone, Luxon and Temporal's "compatible" mode all do.
// A feed can legally contain either, and losing the whole calendar over one
// malformed event would be a far worse failure than picking a defensible
// instant.
export function zonedToUtc(dateIso, time, timezone) {
  const y = Number(dateIso.slice(0, 4));
  const m = Number(dateIso.slice(5, 7));
  const d = Number(dateIso.slice(8, 10));
  const hh = Number(time.slice(0, 2));
  const mm = Number(time.slice(3, 5));
  const naive = Date.UTC(y, m - 1, d, hh, mm);

  const first = naive - offsetAt(naive, timezone) * 60000;
  if (rendersAs(first, timezone, dateIso, time)) return first;

  const second = naive - offsetAt(first, timezone) * 60000;
  if (rendersAs(second, timezone, dateIso, time)) return second;

  // Neither renders back, so the requested wall clock is inside a gap.
  // `first` is the one computed with the pre-transition offset, which lands
  // after the gap.
  return first;
}

// The wall clock in `timezone` at instant `ms`, split the way the rest of
// this app stores time: a civil date and a "HH:MM" string.
export function utcToZoned(ms, timezone) {
  const { date, minutes } = wallClock(ms, timezone);
  const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
  const mm = String(minutes % 60).padStart(2, "0");
  return { date, time: `${hh}:${mm}` };
}
