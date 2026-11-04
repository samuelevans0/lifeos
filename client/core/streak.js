import { addDays, compare } from "./civil.js";

const MAX_LOOKBACK_DAYS = 3650;

// A day's verdict is decided ON that day and never revisited.
//
// This used to compare the entry's value against the habit's CURRENT target,
// so raising a goal from 8 to 10 silently un-completed every past day that
// hit 8 and wiped the streak that went with them. Same shape as the archive
// bug ([[Archiving must be symmetric with creating]]): a historical fact
// being re-judged by present configuration.
//
// It cuts both ways deliberately. LOWERING a target does not retroactively
// grant days either, which is the "don't let me restore streaks" rule the
// owner set by name -- otherwise dropping a goal to 1 would resurrect months
// of misses at a stroke.
//
// metTarget is stamped by the model when the entry is written. Entries
// from before it existed have no stamp and fall back to the old comparison,
// which is the best available answer for a day whose verdict was never
// recorded.
export function isComplete(habit, entry) {
  if (!entry) return false;
  if (typeof entry.metTarget === "boolean") return entry.metTarget;
  const value = Number(entry.value) || 0;
  // Quantity habits are expected to carry target >= 1; habit creation (Task 14) enforces this contract.
  if (habit.kind === "quantity") return value >= (Number(habit.target) || 1);
  return value >= 1;
}

export function isPaused(pauses, habitId, dateIso) {
  for (const p of pauses) {
    if (p.habitId !== "ALL" && p.habitId !== habitId) continue;
    if (compare(dateIso, p.from) < 0) continue;
    if (p.to && compare(dateIso, p.to) > 0) continue;
    return true;
  }
  return false;
}

function indexEntries(entries) {
  const byKey = new Map();
  for (const e of entries) byKey.set(`${e.habitId}|${e.date}`, e);
  return byKey;
}

// Walk backwards from `today`. `classify(date)` returns one of three verdicts,
// and the three-way split is the whole subtlety of this module:
//
//   "count"  the day was earned -- add it to the streak
//   "skip"   the day is neutral (paused) -- bridge over it without adding
//   "break"  the run ends here
//
// A two-way boolean cannot express this. Treating a paused day as `true`
// inflates the streak by the length of every pause; treating it as `false`
// breaks the run a pause exists to protect.
//
// Today is special: a day that is merely "not done yet" must not end the run,
// so a "break" verdict on today is tolerated and the walk continues to
// yesterday.
function walkBack(today, earliest, classify) {
  let streak = classify(today) === "count" ? 1 : 0;
  let cursor = addDays(today, -1);

  for (let i = 0; i < MAX_LOOKBACK_DAYS; i++) {
    if (earliest && compare(cursor, earliest) < 0) break;
    const verdict = classify(cursor);
    if (verdict === "break") break;
    if (verdict === "count") streak += 1;
    cursor = addDays(cursor, -1);
  }
  return streak;
}

// Was this habit alive on civil day `date`? The rule is deliberately
// symmetric with creation, because archival used to be the one asymmetric
// operation in this module and that asymmetry was a hole in the "no streak
// restore" rule:
//
//   required on D  <=>  createdOn <= D  AND  (not archived OR D < archivedOn)
//
// A habit created on C counts from C forward and cannot retroactively break
// an older run; a habit archived on A counts up to but not including A and
// cannot retroactively repair one. The whole decision is made PER DAY,
// inside the walk -- the previous code filtered archived habits out once,
// globally, before the walk started, which meant archiving re-evaluated
// days that had already happened. Archiving a habit you were failing turned
// every past day it was the only miss into a completed day and the headline
// number jumped; archiving your oldest habit moved the walk's floor forward
// and the number dropped; archiving the last one zeroed it. All three are
// the same bug, and all three are pinned in tests/client/streak.test.js.
//
// LEGACY ROWS -- `archived: true` with no `archivedOn` -- are read as
// archived TODAY, not as archived forever ago. Both readings were on the
// table and this one was chosen on the direction of its error: reading a
// missing archivedOn as "forever ago" reproduces exactly the pre-fix
// behaviour (the habit is excluded from every past day), which is the
// inflation this fix exists to remove, and it would let a hand-edited
// `archived: true` in an imported backup erase real misses. Reading it as
// "today" can only ever make the number the same or SMALLER than the truth,
// never larger -- and "never inflate" is the property the owner actually
// asked for ("dont let me restore streaks"). It also self-heals: the next
// archive() writes a real date, and unarchive() clears both fields.
function wasLiveOn(habit, date, today) {
  if (compare(date, habit.createdOn) < 0) return false;
  if (!habit.archived) return true;
  return compare(date, habit.archivedOn || today) < 0;
}

// One day's verdict for the OVERALL run: "count" (every required habit was
// done), "break" (at least one was not), "skip" (nothing was required, so the
// day is neutral).
//
// Extracted rather than duplicated. Phase 3's calendar tints each past day by
// this, and a second implementation of "did the run hold that day" is exactly
// the drift that a three-way verdict exists to prevent -- a boolean copy would
// silently turn every paused day into a miss.
function overallClassifier({ habits, byKey, pauses, today }) {
  return (date) => {
    const required = habits.filter(
      (h) => wasLiveOn(h, date, today) && !isPaused(pauses, h.id, date),
    );
    // Nothing was required of you that day, so it is neutral rather than
    // earned. That is what a pause is for -- and, since archival is decided
    // per day, it is also what every day after you archive your last habit
    // is: the run stops growing, but nothing destroys it.
    if (required.length === 0) return "skip";
    return required.every((h) => isComplete(h, byKey.get(`${h.id}|${date}`))) ? "count" : "break";
  };
}

// The same classifier, for callers that hold raw entries rather than the
// index computeStreaks builds internally.
export function makeOverallVerdict({ habits, entries, pauses, today }) {
  return overallClassifier({ habits, byKey: indexEntries(entries), pauses, today });
}

export function computeStreaks({ habits, entries, pauses, today }) {
  const live = habits.filter((h) => !h.archived);
  const byKey = indexEntries(entries);
  const perHabit = {};

  // Per-habit streaks are reported for currently-live habits only: they are
  // rendered one-per-row on the card, and the card renders no archived rows.
  for (const habit of live) {
    perHabit[habit.id] = walkBack(today, habit.createdOn, (date) => {
      if (compare(date, habit.createdOn) < 0) return "break";
      if (isComplete(habit, byKey.get(`${habit.id}|${date}`))) return "count";
      return isPaused(pauses, habit.id, date) ? "skip" : "break";
    });
  }

  if (habits.length === 0) return { overall: 0, perHabit };

  // Reduced over EVERY habit that was ever live, archived ones included --
  // not over the currently-live subset. The floor is a property of the
  // history being walked, so archiving the oldest habit must not move it;
  // days that habit was alive for are still days the walk has to reach.
  const earliest = habits.reduce(
    (min, h) => (compare(h.createdOn, min) < 0 ? h.createdOn : min),
    habits[0].createdOn,
  );

  const overall = walkBack(today, earliest, overallClassifier({ habits, byKey, pauses, today }));

  return { overall, perHabit };
}
