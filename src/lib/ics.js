// An RFC 5545 reader, scoped to what a subscribed calendar actually
// contains. Pure: no network, no clock, no DOM. Text in, events out.
//
// Task 6 adds recurrence on top of this file; this half stops at extracting
// base events and carries RRULE/EXDATE/RECURRENCE-ID through untouched.
//
// It does NOT sanitise text. Every string here comes from whoever writes
// events in the subscribed calendar, and the defence against that is the
// view using textContent -- not this file guessing at what is dangerous.

import {
  addDays, compare, weekdayOf, daysInMonth, diffDays, zonedToUtc, utcToZoned,
} from "../../shared/civil.js";

// Unfolding must happen before anything else. A fold point lands wherever
// octet 75 falls, which is routinely mid-word and can be mid-escape-
// sequence, so any parse that runs before this sees corrupted values.
export function unfold(text) {
  const lines = String(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const out = [];
  for (const line of lines) {
    if ((line.startsWith(" ") || line.startsWith("\t")) && out.length > 0) {
      out[out.length - 1] += line.slice(1);
    } else if (line.length > 0) {
      out.push(line);
    }
  }
  return out;
}

// The name/params half and the value half are separated by the first colon
// that is NOT inside a quoted parameter value. `ATTENDEE;CN="Smith:Jones":
// mailto:...` is the case that breaks a naive indexOf(":").
export function parseLine(line) {
  let split = line.length;
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (c === '"') quoted = !quoted;
    else if (c === ":" && !quoted) { split = i; break; }
  }

  const head = line.slice(0, split);
  const value = split < line.length ? line.slice(split + 1) : "";

  const segments = [];
  let buf = "";
  quoted = false;
  for (const c of head) {
    if (c === '"') { quoted = !quoted; continue; }
    if (c === ";" && !quoted) { segments.push(buf); buf = ""; continue; }
    buf += c;
  }
  segments.push(buf);

  const params = {};
  for (const seg of segments.slice(1)) {
    const eq = seg.indexOf("=");
    if (eq === -1) continue;
    params[seg.slice(0, eq).toUpperCase()] = seg.slice(eq + 1);
  }

  return { name: segments[0].toUpperCase(), params, value };
}

export function unescapeText(value) {
  let out = "";
  for (let i = 0; i < value.length; i += 1) {
    if (value[i] !== "\\") { out += value[i]; continue; }
    const next = value[i + 1];
    if (next === undefined) { out += "\\"; break; }
    i += 1;
    if (next === "n" || next === "N") out += "\n";
    else out += next;
  }
  return out;
}

// P[nW][nD][T[nH][nM][nS]] -> minutes. Google emits DURATION instead of
// DTEND often enough that ignoring it would silently zero-length those
// events.
export function parseDuration(value) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(
    String(value).trim(),
  );
  if (!m) return null;
  const [, sign, w, d, h, min, s] = m;
  if (!w && !d && !h && !min && !s) return null;
  const total =
    Number(w || 0) * 10080 +
    Number(d || 0) * 1440 +
    Number(h || 0) * 60 +
    Number(min || 0) +
    Math.floor(Number(s || 0) / 60);
  return sign === "-" ? -total : total;
}

export function parseIcsDate(value, params, timezone) {
  const v = String(value).trim();

  if (params.VALUE === "DATE" || /^\d{8}$/.test(v)) {
    if (!/^\d{8}$/.test(v)) return null;
    return { date: `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`, time: null, allDay: true };
  }

  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(v);
  if (!m) return null;
  const [, y, mo, d, hh, mm, , zulu] = m;
  const date = `${y}-${mo}-${d}`;
  const time = `${hh}:${mm}`;

  if (zulu) {
    const ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(hh), Number(mm));
    return { ...utcToZoned(ms, timezone), allDay: false };
  }

  if (params.TZID && params.TZID !== timezone) {
    try {
      return { ...utcToZoned(zonedToUtc(date, time, params.TZID), timezone), allDay: false };
    } catch {
      // An unrecognised TZID makes Intl throw. Degrade this ONE event to a
      // floating time rather than lose the whole calendar.
      return { date, time, allDay: false };
    }
  }

  return { date, time, allDay: false };
}

function addMinutes(date, time, minutes) {
  const total = Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) + minutes;
  const dayShift = Math.floor(total / 1440);
  const within = ((total % 1440) + 1440) % 1440;
  return {
    date: dayShift ? addDays(date, dayShift) : date,
    time: `${String(Math.floor(within / 60)).padStart(2, "0")}:${String(within % 60).padStart(2, "0")}`,
  };
}

function finishEvent(props, timezone) {
  const dtstart = props.DTSTART;
  if (!dtstart) return null;

  const start = parseIcsDate(dtstart.value, dtstart.params, timezone);
  if (!start) return null;

  let endDate = start.date;
  let end = null;

  if (props.DTEND) {
    const parsed = parseIcsDate(props.DTEND.value, props.DTEND.params, timezone);
    if (parsed) {
      if (start.allDay) {
        // EXCLUSIVE. A one-day all-day event on the 22nd carries
        // DTEND 20260823. Reading it literally makes every all-day event in
        // the feed one day too long, which is the single most common .ics
        // bug there is.
        endDate = addDays(parsed.date, -1);
        if (endDate < start.date) endDate = start.date;
      } else {
        endDate = parsed.date;
        end = parsed.time;
      }
    }
  } else if (props.DURATION) {
    const minutes = parseDuration(props.DURATION.value);
    if (minutes !== null && minutes > 0) {
      if (start.allDay) {
        endDate = addDays(start.date, Math.max(0, Math.round(minutes / 1440) - 1));
      } else {
        const finish = addMinutes(start.date, start.time, minutes);
        endDate = finish.date;
        end = finish.time;
      }
    }
  }

  const exdates = [];
  for (const raw of props.EXDATE_LIST || []) {
    for (const piece of raw.value.split(",")) {
      const parsed = parseIcsDate(piece, raw.params, timezone);
      if (parsed) exdates.push(parsed.date);
    }
  }

  let recurrenceId = null;
  if (props["RECURRENCE-ID"]) {
    const parsed = parseIcsDate(
      props["RECURRENCE-ID"].value, props["RECURRENCE-ID"].params, timezone,
    );
    if (parsed) recurrenceId = parsed.date;
  }

  return {
    uid: props.UID ? props.UID.value : "",
    title: props.SUMMARY ? unescapeText(props.SUMMARY.value) : "(untitled)",
    location: props.LOCATION ? unescapeText(props.LOCATION.value) : "",
    notes: props.DESCRIPTION ? unescapeText(props.DESCRIPTION.value) : "",
    date: start.date,
    endDate,
    start: start.allDay ? null : start.time,
    end,
    allDay: start.allDay,
    rrule: props.RRULE ? props.RRULE.value : null,
    exdates,
    recurrenceId,
  };
}

export function parseVevents(text, { timezone }) {
  const events = [];
  let skipped = 0;

  // depth tracks nesting so a VALARM inside a VEVENT, or a DAYLIGHT inside a
  // VTIMEZONE, is skipped along with everything in it.
  let current = null;
  let depth = 0;

  for (const line of unfold(text)) {
    const { name, params, value } = parseLine(line);

    if (name === "BEGIN") {
      if (value.toUpperCase() === "VEVENT" && !current) {
        current = { EXDATE_LIST: [] };
        depth = 0;
      } else if (current) {
        depth += 1;
      }
      continue;
    }

    if (name === "END") {
      if (value.toUpperCase() === "VEVENT" && current && depth === 0) {
        const built = finishEvent(current, timezone);
        // STATUS:CANCELLED is dropped, not skipped -- it is a well-formed
        // event that says "this is not happening", which is different from
        // one we failed to read.
        const cancelled = current.STATUS && current.STATUS.value.toUpperCase() === "CANCELLED";
        if (built && !cancelled) events.push(built);
        else if (!built) skipped += 1;
        current = null;
      } else if (current && depth > 0) {
        depth -= 1;
      }
      continue;
    }

    if (!current || depth > 0) continue;

    if (name === "EXDATE") current.EXDATE_LIST.push({ params, value });
    else current[name] = { params, value };
  }

  return { events, skipped };
}

// ---------------------------------------------------------------------------
// Recurrence
// ---------------------------------------------------------------------------

// Everything this parser cannot honour. Present so that an event using one is
// REPORTED rather than silently expanded wrong -- see parseIcs's `unsupported`
// return.
const UNSUPPORTED = ["BYSETPOS", "BYWEEKNO", "BYYEARDAY", "BYHOUR", "BYMINUTE", "BYSECOND"];

const DAY_CODES = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

const MAX_STEPS = 4000;
const MAX_PER_EVENT = 800;

const pad2 = (n) => String(n).padStart(2, "0");
const pad4 = (n) => String(n).padStart(4, "0");

export function parseRrule(value) {
  const parts = {};
  for (const piece of String(value).split(";")) {
    const eq = piece.indexOf("=");
    if (eq === -1) continue;
    parts[piece.slice(0, eq).toUpperCase()] = piece.slice(eq + 1);
  }

  const unsupported = [];
  for (const key of UNSUPPORTED) if (parts[key]) unsupported.push(key);

  // A SINGLE BYMONTH just restates the start date's month and is honoured by
  // expanding from DTSTART, so reporting it would be crying wolf. SEVERAL
  // months in one rule (a quarterly reminder) genuinely is under-expanded,
  // and that is detectable here without knowing the start date.
  if (parts.BYMONTH && parts.BYMONTH.split(",").length > 1) unsupported.push("BYMONTH");

  const freq = parts.FREQ ? parts.FREQ.toUpperCase() : null;
  const byday = parts.BYDAY ? parts.BYDAY.split(",").map((d) => d.trim().toUpperCase()) : [];

  let bymonthday = null;
  if (parts.BYMONTHDAY) {
    const values = parts.BYMONTHDAY.split(",");
    if (values.length > 1) unsupported.push("BYMONTHDAY");
    bymonthday = Number(values[0]);
    if (!Number.isFinite(bymonthday)) bymonthday = null;
  }

  let until = null;
  if (parts.UNTIL) {
    const m = /^(\d{4})(\d{2})(\d{2})/.exec(parts.UNTIL.trim());
    if (m) until = `${m[1]}-${m[2]}-${m[3]}`;
  }

  const interval = Number(parts.INTERVAL) > 0 ? Number(parts.INTERVAL) : 1;
  const count = Number(parts.COUNT) > 0 ? Number(parts.COUNT) : null;

  return { freq, interval, count, until, byday, bymonthday, unsupported };
}

function mondayIndex(iso) {
  return (weekdayOf(iso) + 6) % 7;
}

// The nth `weekday` of a month, or null when it does not exist (a fifth
// Tuesday in a month with four). nth of -1 means the last one.
function nthWeekdayOf(year, month, weekday, nth) {
  const first = `${pad4(year)}-${pad2(month)}-01`;
  const total = daysInMonth(year, month);
  if (nth === -1) {
    const last = `${pad4(year)}-${pad2(month)}-${pad2(total)}`;
    return addDays(last, -(((weekdayOf(last) - weekday) + 7) % 7));
  }
  const firstMatch = addDays(first, ((weekday - weekdayOf(first)) + 7) % 7);
  const target = addDays(firstMatch, (nth - 1) * 7);
  return target.slice(0, 7) === first.slice(0, 7) ? target : null;
}

export function expandRrule(rule, startDate, { from, to, max = MAX_PER_EVENT }) {
  const out = [];
  if (!rule || !rule.freq || !startDate) return out;

  let produced = 0;
  let done = false;

  // One gate for every candidate, so COUNT and UNTIL mean the same thing
  // whichever branch generated the date. COUNT counts occurrences from the
  // SERIES start, including ones before the window -- that is what makes
  // "the first five" still mean the first five when you page forward.
  const offer = (date) => {
    if (done) return;
    if (rule.until && compare(date, rule.until) > 0) { done = true; return; }
    if (rule.count !== null && produced >= rule.count) { done = true; return; }
    produced += 1;
    if (compare(date, to) > 0) { done = true; return; }
    if (compare(date, from) >= 0) {
      out.push(date);
      if (out.length >= max) done = true;
    }
  };

  if (rule.freq === "DAILY" || (rule.freq === "WEEKLY" && rule.byday.length === 0)) {
    const step = rule.freq === "DAILY" ? rule.interval : rule.interval * 7;
    let cursor = startDate;
    for (let i = 0; i < MAX_STEPS && !done; i += 1) {
      offer(cursor);
      cursor = addDays(cursor, step);
    }
    return out;
  }

  if (rule.freq === "WEEKLY") {
    const days = rule.byday
      .map((code) => DAY_CODES[code.slice(-2)])
      .filter((d) => d !== undefined)
      .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
    // Nothing readable in BYDAY. Return empty rather than spinning MAX_STEPS
    // times producing nothing.
    if (days.length === 0) return out;

    let weekStart = addDays(startDate, -mondayIndex(startDate));
    for (let w = 0; w < MAX_STEPS && !done; w += 1) {
      for (const day of days) {
        const date = addDays(weekStart, (day + 6) % 7);
        // The series cannot begin before its own DTSTART.
        if (compare(date, startDate) < 0) continue;
        offer(date);
        if (done) break;
      }
      weekStart = addDays(weekStart, 7 * rule.interval);
    }
    return out;
  }

  if (rule.freq === "MONTHLY") {
    const startYear = Number(startDate.slice(0, 4));
    const startMonth = Number(startDate.slice(5, 7));
    const startDay = Number(startDate.slice(8, 10));
    const ordinal = rule.byday.length ? /^(-?\d+)?([A-Z]{2})$/.exec(rule.byday[0]) : null;

    for (let i = 0; i < MAX_STEPS && !done; i += 1) {
      const index = (startYear * 12 + (startMonth - 1)) + i * rule.interval;
      const year = Math.floor(index / 12);
      const month = (index % 12) + 1;

      let date = null;
      if (ordinal) {
        const nth = ordinal[1] ? Number(ordinal[1]) : 1;
        const weekday = DAY_CODES[ordinal[2]];
        if (weekday !== undefined) date = nthWeekdayOf(year, month, weekday, nth);
      } else {
        const day = rule.bymonthday ?? startDay;
        // Skip, never clamp. RFC 5545 says a monthly rule on the 31st simply
        // does not occur in February -- clamping would silently move it.
        if (day >= 1 && day <= daysInMonth(year, month)) {
          date = `${pad4(year)}-${pad2(month)}-${pad2(day)}`;
        }
      }

      if (!date) {
        // A month with no occurrence consumes nothing from COUNT, but it must
        // not stall the walk either. MAX_STEPS is what guarantees termination.
        if (compare(`${pad4(year)}-${pad2(month)}-01`, to) > 0) break;
        continue;
      }
      if (compare(date, startDate) < 0) continue;
      offer(date);
    }
    return out;
  }

  if (rule.freq === "YEARLY") {
    const startYear = Number(startDate.slice(0, 4));
    const month = Number(startDate.slice(5, 7));
    const day = Number(startDate.slice(8, 10));
    for (let i = 0; i < MAX_STEPS && !done; i += 1) {
      const year = startYear + i * rule.interval;
      if (compare(`${pad4(year)}-01-01`, to) > 0) break;
      // 29 February simply does not occur in a common year.
      if (day > daysInMonth(year, month)) continue;
      offer(`${pad4(year)}-${pad2(month)}-${pad2(day)}`);
    }
    return out;
  }

  return out;
}

function occurrenceOf(raw, date) {
  const span = raw.endDate ? diffDays(raw.endDate, raw.date) : 0;
  return {
    uid: raw.uid,
    title: raw.title,
    location: raw.location,
    notes: raw.notes,
    date,
    endDate: span > 0 ? addDays(date, span) : date,
    start: raw.start,
    end: raw.end,
    allDay: raw.allDay,
  };
}

export function parseIcs(text, { timezone, from, to, maxTotal = 5000 }) {
  const { events: raws, skipped } = parseVevents(text, { timezone });
  const unsupported = [];
  const events = [];

  // A VEVENT carrying RECURRENCE-ID is an override of ONE occurrence of its
  // parent UID. Collected first so the parent's expansion can suppress that
  // date -- without this, moving one instance of a weekly meeting shows it
  // twice, at the old time and the new one.
  const overridden = new Map();
  for (const raw of raws) {
    if (!raw.recurrenceId) continue;
    const set = overridden.get(raw.uid) || new Set();
    set.add(raw.recurrenceId);
    overridden.set(raw.uid, set);
  }

  const inWindow = (d) => compare(d, from) >= 0 && compare(d, to) <= 0;

  for (const raw of raws) {
    if (events.length >= maxTotal) break;

    if (!raw.rrule || raw.recurrenceId) {
      // A one-off, or a moved single occurrence. A multi-day span counts as
      // in-window if any part of it overlaps.
      const end = raw.endDate || raw.date;
      if (inWindow(raw.date) || inWindow(end)
        || (compare(raw.date, from) < 0 && compare(end, to) > 0)) {
        events.push(occurrenceOf(raw, raw.date));
      }
      continue;
    }

    const rule = parseRrule(raw.rrule);
    if (rule.unsupported.length) {
      unsupported.push({ uid: raw.uid, title: raw.title, parts: rule.unsupported });
    }

    const skip = new Set(raw.exdates || []);
    for (const date of overridden.get(raw.uid) || []) skip.add(date);

    const room = Math.min(MAX_PER_EVENT, maxTotal - events.length);
    for (const date of expandRrule(rule, raw.date, { from, to, max: room })) {
      if (skip.has(date)) continue;
      events.push(occurrenceOf(raw, date));
    }
  }

  return { events, unsupported, skipped };
}
