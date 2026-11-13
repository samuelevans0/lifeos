// Reminders on events from the SUBSCRIBED calendar.
//
// A feed event cannot carry the opt-in in its own body: the feed is read-only
// and re-fetched wholesale, so any field written onto one would be gone the
// next time the Worker refreshed it. The opt-in therefore lives in a record of
// its own, keyed by the event's iCalendar UID, and syncs like anything else --
// there is no server-side type allowlist, so a new record type costs nothing.
//
// A feed_reminder whose uid is no longer in the feed is INERT, never an error
// and never cleaned up automatically. He may have unsubscribed and
// resubscribed, or the calendar's owner may have moved an event out and back;
// deleting his opt-ins on his behalf would be worse than carrying a dead row.

import { normaliseReminders } from "./reminders.js";

const TYPE = "feed_reminder";

function toRecord(row) {
  return { id: row.id, ...row.body };
}

export function createFeedReminderModel(store) {
  async function list() {
    return (await store.list(TYPE)).map(toRecord);
  }

  return {
    list,

    // uid -> offsets. The map is what the server and the views both want; a
    // list of records is not useful to either.
    async byUid() {
      const map = new Map();
      for (const row of await list()) {
        if (row.uid) map.set(row.uid, Array.isArray(row.reminders) ? row.reminders : []);
      }
      return map;
    },

    // Upsert by uid, and REMOVE when the last offset is cleared. Storing an
    // empty list would leave a record that means nothing and still costs a
    // sync every time it moves between devices.
    //
    // A feed event is always all-day-or-timed according to the feed itself,
    // which the caller knows and this does not -- so the unit is passed in.
    async set(uid, offsets, { allDay = false } = {}) {
      const clean = normaliseReminders(offsets, allDay);
      const existing = (await list()).find((r) => r.uid === uid);

      if (clean.length === 0) {
        if (existing) await store.remove(existing.id);
        return null;
      }

      const id = existing ? existing.id : crypto.randomUUID();
      await store.put(TYPE, id, { uid, reminders: clean });
      return id;
    },
  };
}
