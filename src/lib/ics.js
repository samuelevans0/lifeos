// An RFC 5545 reader, scoped to what a subscribed calendar actually
// contains. Pure: no network, no clock, no DOM. Text in, events out.
//
// Task 6 adds recurrence on top of this file; this half stops at extracting
// base events and carries RRULE/EXDATE/RECURRENCE-ID through untouched.
//
// It does NOT sanitise text. Every string here comes from whoever writes
// events in the subscribed calendar, and the defence against that is the
// view using textContent -- not this file guessing at what is dangerous.

import { addDays, zonedToUtc, utcToZoned } from "../../shared/civil.js";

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
