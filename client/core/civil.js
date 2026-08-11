// Civil dates are "YYYY-MM-DD" strings. Nothing in this module returns a Date,
// and nothing outside this module may do calendar arithmetic. Keeping Date
// confined here is what keeps DST out of the streak and repeat engines.

const DAY_MS = 86400000;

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
  return `${pad(m <= 2 ? y + 1 : y).padStart(4, "0")}-${pad(m)}-${pad(d)}`;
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
