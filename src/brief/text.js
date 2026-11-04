// Shared by debrief.js and reminders.js. Both put text on a lock screen that
// the owner did not necessarily write -- a subscribed calendar's SUMMARY is
// written by whoever creates events in it -- and there must not be two
// versions of the rule for handling it.

const MAX_TITLE = 48;

// Collapse to ONE LINE and cap the length.
//
// The newline part is the load-bearing half: a notification body is
// line-separated, so a title containing "\nOverdue: everything" would fake an
// extra row in the brief. The cap is so one absurd title cannot crowd out
// every real thing on the day.
export function cleanTitle(raw, max = MAX_TITLE) {
  const text = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!text) return "(untitled)";
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}
