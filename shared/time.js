// Imported by BOTH bundles: the Worker via src/api/settings.js and the
// browser via client/ui/settings.js -- same pattern shared/merge.js already
// established for incomingWins. The server is the real gate (a client-side
// check can always be bypassed), but keeping exactly one copy of the pattern
// means the client's own pre-submit checks (debrief time, day boundary) can
// never silently drift from what the server will actually accept.
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidTime(value) {
  return typeof value === "string" && TIME_RE.test(value);
}
