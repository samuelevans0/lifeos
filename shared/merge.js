// Imported by BOTH bundles: the Worker via src/db/records.js and the browser
// via client/core/store.js. Newer wins; an exact tie goes to the LOWER
// device_id, so two devices converge on the same answer without talking to
// each other. There is deliberately only one copy of this function.
export function incomingWins(incoming, stored) {
  if (!stored) return true;
  if (incoming.updated_at !== stored.updated_at) return incoming.updated_at > stored.updated_at;
  return incoming.device_id < stored.device_id;
}
