# `src/brief/` — the only server code that reads inside a record body

`records.body` is **opaque to the server everywhere else**. Sync stores it,
serves it, and compares `updated_at`; it never looks in. That is what keeps a
future end-to-end-encryption retrofit cheap: the day the client starts
encrypting bodies, every other server file keeps working unchanged and only
this directory has to be reckoned with.

Two things need to read inside a body, and both are about telling the owner
something when the app is not open:

- **`debrief.js`** — the 9 AM brief. Lists every event and every outstanding
  task by name.
- **`reminders.js`** — per-item reminders, computed on every tick.

This directory used to be a single file, `src/debrief.js`, carrying that rule
in its own header. Phase 4 made it a directory rather than adding a second
documented exception, because a rule with two exceptions is on its way to
having four undocumented ones. **The rule is now "exactly one directory", and
it has two files in it.** If a third responsibility appears, ask whether it
really needs the body or whether it needs a plaintext column — `debrief_state`
and `calendar_feeds` both exist for exactly that reason.

## Everything in here handles untrusted text

Titles reach both files from a **subscribed calendar**, written by whoever owns
it, and they end up on a lock screen. Whitespace is collapsed to one line — a
newline in a title otherwise fakes extra rows in a notification — and length is
capped so one absurd title cannot crowd out the rest. `cleanTitle` is shared
between the two files for that reason; there must not be two versions of it.

## Both agree with the app about when things are

Neither file re-implements recurrence, spans, or timezone conversion. Both
expand through `buildAgendaIndex` and convert through `zonedToUtc` — the same
functions the Calendar app and the dashboard card use. A push that disagreed
with the screen would be worse than no push, and there would be nothing
visible to explain it.
