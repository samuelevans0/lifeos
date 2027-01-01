// The Habits card -- the first thing the owner sees each morning, above
// Tasks (client/main.js). Two exports, kept deliberately separate:
// createHabitsModel(store) is store-backed but DOM-free, so
// tests/client/habits-model.test.js can exercise it directly; mountHabits(el,
// model) is the view and holds no business logic of its own.
//
// All streak math is imported from client/core/streak.js (Task 4) and never
// reimplemented here -- the model only *composes* computeStreaks/isComplete/
// isPaused, the three functions the task brief names as this file's sole
// consumption surface for streak semantics. The one place this file comes
// close to "streak logic" is the 30-day history strip in load(): that calls
// isComplete/isPaused per (habit, day), the same direct-composition pattern
// src/debrief.js already uses for "habits left" (Task 11) -- it never
// touches computeStreaks' walk-back/continuity/createdOn-floor machinery.
// It stays unable to disagree with the trusted streak number for one
// concrete reason, not just by intent: its per-day classification checks
// isComplete BEFORE isPaused, in the same order streak.js's own per-habit
// classify closure does (see computeStreaks' walkBack callback) -- a day
// completed during a pause renders "hit", never "paused". Checking the two
// in the opposite order was a real bug caught in review: it let a habit
// completed during a pause show green everywhere else on the card (the
// streak number, the checkbox) while the grid alone painted that day
// amber, three parts of one card disagreeing about the same day.
import { amount, cleanParts, cleanStep, partCounts, partsEntry } from "./habit-parts.js";
import { computeStreaks, isComplete, isPaused } from "./streak.js";
import { orderBetween, renormalize, OrderPrecisionError } from "./order.js";
import { isValidTime } from "../../shared/time.js";
import { addDays, compare, todayCivil } from "./civil.js";

// Thrown for a freeze that is well-formed enough to reach validation but must
// never be persisted -- a distinct class so callers can tell a validation
// failure to show the owner apart from anything unexpected. Same shape as
// tasks-model.js's RepeatValidationError.
export class HabitValidationError extends Error {}


const GRID_DAYS = 30;
function cleanKind(kind) {
  return kind === "quantity" || kind === "multi" ? kind : "check";
}

function entryId(habitId, date) {
  return `entry:${habitId}:${date}`;
}

function toRecord(row) {
  return { id: row.id, ...row.body };
}

function findEntry(entries, habitId, date) {
  return entries.find((e) => e.habitId === habitId && e.date === date);
}

// The current civil date in the browser's own timezone. Exported so
// mountHabits and any future caller share one definition rather than each
// re-deriving "today" slightly differently.
export function currentToday(now = new Date(), boundary = "00:00") {
  return todayCivil(now, Intl.DateTimeFormat().resolvedOptions().timeZone, boundary);
}

export function createHabitsModel(store) {
  let boundary = "00:00";

  async function readAll() {
    const [habitRows, entryRows, pauseRows] = await Promise.all([
      store.list("habit"),
      store.list("habit_entry"),
      store.list("habit_pause"),
    ]);
    return {
      habits: habitRows.map(toRecord).sort((a, b) => a.order - b.order),
      entries: entryRows.map(toRecord),
      pauses: pauseRows.map(toRecord),
    };
  }

  // Counts are read, changed and written back, so those writes queue: two
  // quick taps on different parts must not overwrite each other.
  let writing = Promise.resolve();
  function inTurn(job) {
    const result = writing.then(job);
    writing = result.catch(() => {});
    return result;
  }

  async function putParts(habit, today, counts) {
    await store.put("habit_entry", entryId(habit.id, today), {
      habitId: habit.id, date: today, ...partsEntry(habit.parts || [], counts),
    });
  }

  return {
    async readDayStart() {
      const start = (await store.get("settings"))?.body?.habitDayStart;
      boundary = isValidTime(start) ? start : "00:00";
      return boundary;
    },

    today(now) {
      return currentToday(now, boundary);
    },

    // Everything mountHabits needs for one paint: the trusted overall
    // number (from computeStreaks, never recomputed here), each active
    // habit's own streak, its today status, and a 30-day history strip.
    async load(today) {
      const { habits, entries, pauses } = await readAll();
      const { overall, perHabit } = computeStreaks({ habits, entries, pauses, today });
      const active = habits.filter((h) => !h.archived);

      return {
        overall,
        // A separate list, never a flag on `habits`: every existing reader
        // of `habits` (the card's rows, Settings' pause list) means "live
        // right now" and must not start seeing archived ones. This exists
        // so Settings can offer an Unarchive control -- without it, an
        // archived habit is unreachable from anywhere in the app.
        archived: habits
          .filter((h) => h.archived)
          .map((h) => ({ id: h.id, name: h.name, archivedOn: h.archivedOn || null })),
        habits: active.map((habit) => {
          const entry = findEntry(entries, habit.id, today);
          const frozen = isPaused(pauses, habit.id, today);
          // The freeze actually covering today. The old lookup preferred one
          // with `to === null`; nothing can write that any more, so the
          // covering search is the only branch left and the fallback is gone.
          const running = frozen
            ? pauses.find((p) => (p.habitId === habit.id || p.habitId === "ALL") && isPaused([p], habit.id, today))
            : null;

          const history = [];
          for (let i = GRID_DAYS - 1; i >= 0; i--) {
            const date = addDays(today, -i);
            let status;
            // Order matters: isComplete is checked BEFORE isPaused, matching
            // streak.js's own per-habit classify closure exactly. A habit
            // completed during a pause still counts (the owner's own rule:
            // "if the habit completed during the pause, increase the streak
            // number") and must render "hit", not "paused" -- otherwise the
            // grid would disagree with the streak number and the checkbox
            // for the very same day.
            if (compare(date, habit.createdOn) < 0) status = "before";
            else if (isComplete(habit, findEntry(entries, habit.id, date))) status = "hit";
            else status = isPaused(pauses, habit.id, date) ? "paused" : "miss";
            history.push({ date, status });
          }
          const counts = habit.kind === "multi" ? partCounts(habit, entry) : null;

          return {
            id: habit.id,
            name: habit.name,
            kind: habit.kind,
            target: habit.target,
            unit: habit.unit || null,
            step: cleanStep(habit.step),
            ...(counts && { parts: (habit.parts || []).map((part) => ({ ...part, step: cleanStep(part.step), value: counts[part.id] })) }),
            order: habit.order,
            streak: perHabit[habit.id] || 0,
            done: isComplete(habit, entry),
            value: entry ? Number(entry.value) || 0 : 0,
            frozen,
            // WHEN it lifts, not just that it is on. The whole point of banning
            // indefinite freezes is being able to see the end from the card.
            frozenUntil: running ? running.to : null,
            freezeReason: running ? running.reason : null,
            history,
          };
        }),
      };
    },

    async isDone(id, today) {
      const { habits, entries } = await readAll();
      const habit = habits.find((h) => h.id === id);
      if (!habit) return false;
      return isComplete(habit, findEntry(entries, id, today));
    },

    async quantity(id, today) {
      const { entries } = await readAll();
      const entry = findEntry(entries, id, today);
      return entry ? Number(entry.value) || 0 : 0;
    },

    // One habit_entry per habit per day: always writes to the deterministic
    // id entry:<habitId>:<date>, so a repeated toggle overwrites the same
    // row (store.put) rather than appending a new one.
    async toggle(id, today) {
      const { habits, entries } = await readAll();
      const habit = habits.find((h) => h.id === id);
      if (!habit) return;
      const entry = findEntry(entries, id, today);
      const done = isComplete(habit, entry);
      if (habit.kind === "multi") {
        const parts = habit.parts || [];
        await putParts(habit, today, Object.fromEntries(parts.map((part) => [part.id, done ? 0 : part.target])));
        return;
      }
      const value = done ? 0 : habit.kind === "quantity" ? Math.max(1, Math.trunc(Number(habit.target)) || 1) : 1;
      await store.put("habit_entry", entryId(id, today), { habitId: id, date: today, value });
    },

    async setQuantity(id, today, value) {
      const clamped = amount(value);
      const { habits } = await readAll();
      const habit = habits.find((h) => h.id === id);
      const target = Math.max(1, Number(habit?.target) || 1);
      // Stamp the verdict now, so changing the target later cannot rewrite
      // this day. See isComplete in client/core/streak.js.
      await store.put("habit_entry", entryId(id, today), {
        habitId: id, date: today, value: clamped, metTarget: clamped >= target,
      });
    },

    setPart(id, partId, today, value) {
      return inTurn(async () => {
        const { habits, entries } = await readAll();
        const habit = habits.find((h) => h.id === id);
        if (!habit?.parts?.some((part) => part.id === partId)) return;
        await putParts(habit, today, { ...partCounts(habit, findEntry(entries, id, today)), [partId]: value });
      });
    },

    // Edit a quantity habit's goal and unit after creation. Past days keep
    // the verdict they were given (streak.js's isComplete reads the stamp),
    // so raising a goal never costs an earned streak. TODAY is re-stamped,
    // because today is not history yet -- if the new goal is higher than
    // what is logged so far, today is genuinely not done.
    async editHabit(id, fields, today) {
      const row = await store.get(id);
      if (!row) return;
      const prior = { ...row.body };
      const body = { ...row.body };
      if (fields.name !== undefined) body.name = String(fields.name).trim();
      if (fields.kind !== undefined) body.kind = cleanKind(fields.kind);
      if (body.kind === "quantity" && fields.unit !== undefined) body.unit = String(fields.unit).trim();
      if (body.kind === "quantity" && fields.target !== undefined) {
        body.target = Math.max(1, Math.trunc(Number(fields.target)) || 1);
      }
      if (body.kind === "quantity" && !body.target) body.target = 1;
      if (body.kind === "quantity" && fields.step !== undefined) body.step = cleanStep(fields.step);
      if (body.kind !== "quantity") {
        delete body.step;
        body.target = 1;
        body.unit = null;
      }
      if (body.kind === "multi") {
        if (fields.parts !== undefined) body.parts = cleanParts(fields.parts);
        if (!body.parts?.length) throw new HabitValidationError("Add at least one thing to count.");
      } else {
        delete body.parts;
      }
      await store.put("habit", id, body);

      const kindChanged = prior.kind !== body.kind;
      if ((kindChanged || body.kind !== "check") && today) {
        const { entries } = await readAll();
        for (const entry of entries.filter((candidate) => candidate.habitId === id)) {
          const value = Number(entry.value) || 0;
          if (entry.date === today && body.kind === "multi") {
            // Parts already counted today keep their number and a new part
            // starts at 0. A habit finished before it had parts stays finished.
            const counts = prior.kind === "multi"
              ? partCounts(prior, entry)
              : partCounts(body, { metTarget: isComplete(prior, entry) });
            await store.put("habit_entry", entry.id, { habitId: id, date: today, ...partsEntry(body.parts, counts) });
            continue;
          }
          const metTarget = entry.date === today
            ? (body.kind === "quantity" ? value >= body.target : value >= 1)
            : isComplete(prior, entry);
          // Reuse the exact existing record id. In particular, never write a
          // past entry through today's deterministic key.
          await store.put("habit_entry", entry.id, {
            habitId: id, date: entry.date, value, metTarget,
            ...(entry.counts && entry.date !== today && { counts: entry.counts }),
          });
        }
      }
    },

    // createdOn is stamped from the caller's `today` -- never `new Date()`
    // -- so "a new habit cannot retroactively break an existing streak"
    // (client/core/streak.js's createdOn floor) is testable at all.
    async add({ name, kind, target, unit, step, parts }, today) {
      const normalizedKind = cleanKind(kind);
      const normalizedParts = normalizedKind === "multi" ? cleanParts(parts) : null;
      if (normalizedParts && !normalizedParts.length) throw new HabitValidationError("Add at least one thing to count.");
      const { habits } = await readAll();
      const order = habits.reduce((max, h) => Math.max(max, h.order), -1) + 1;
      // streak.js documents target >= 1 as an assumption it relies on for
      // quantity habits and names habit creation as the place that
      // enforces it -- clamp rather than let a target: 0 habit exist.
      const normalizedTarget = normalizedKind === "quantity"
        ? Math.max(1, Math.trunc(Number(target)) || 1)
        : 1;
      const id = crypto.randomUUID();
      await store.put("habit", id, {
        name: String(name || "").trim(),
        kind: normalizedKind,
        target: normalizedTarget,
        unit: normalizedParts ? null : unit || null,
        ...(normalizedKind === "quantity" && { step: cleanStep(step) }),
        ...(normalizedParts && { parts: normalizedParts }),
        order,
        createdOn: today,
        archived: false,
      });
      return id;
    },

    // Was: take the whole list in its new order and renumber every row that
    // moved. That wrote N records per drag and, on two devices reordering
    // offline, produced interleavings last-write-wins could not merge.
    // Now the same fractional scheme the Tasks card uses -- one record per
    // drag (client/core/order.js).
    async reorder(id, beforeId, afterId) {
      const { habits } = await readAll();
      const moved = habits.find((h) => h.id === id);
      if (!moved) return;

      const orderOf = (list, otherId) =>
        otherId === null || otherId === undefined
          ? null
          : (list.find((h) => h.id === otherId)?.order ?? null);

      let next;
      try {
        next = orderBetween(orderOf(habits, beforeId), orderOf(habits, afterId));
      } catch (err) {
        if (!(err instanceof OrderPrecisionError)) throw err;
        for (const { id: hid, order } of renormalize(habits)) {
          const row = habits.find((h) => h.id === hid);
          const { id: _drop, ...body } = row;
          await store.put("habit", hid, { ...body, order });
        }
        const { habits: fresh } = await readAll();
        next = orderBetween(orderOf(fresh, beforeId), orderOf(fresh, afterId));
      }

      const { id: _drop, ...body } = moved;
      await store.put("habit", id, { ...body, order: next });
    },

    // A freeze ALWAYS has an end date. There is no indefinite freeze and no
    // way to express one -- the owner's call, and the reasoning is that the
    // failure mode of an open-ended freeze is forgetting it is on, which
    // quietly turns the streak into a number that means nothing. A freeze you
    // can see the end of is a freeze you notice.
    //
    // Structural backstop in the MODEL, not just the view, the same discipline
    // assertValidRepeat follows in tasks-model.js: no caller -- the Settings
    // panel, a test, a future import or sync path -- can write the shape this
    // rules out.
    //
    // The stored record type stays `habit_pause`. Only the vocabulary changed;
    // renaming persisted data buys nothing and there are live records.
    async scheduled(today) {
      return (await store.list("habit_pause")).map(toRecord).filter(p => p.habitId === "ALL" && p.from > today);
    },
    async cancelScheduled(id) {
      if ((await this.scheduled(this.today())).some(p => p.id === id)) await store.remove(id);
    },
    async freeze(id, reason, from, to) {
      if (!from) throw new HabitValidationError("Choose a start date.");
      if (!to) {
        throw new HabitValidationError("A freeze needs an end date. Pick a day, or freeze just today.");
      }
      if (compare(to, from) < 0) {
        throw new HabitValidationError("A freeze can't end before it starts.");
      }
      const pauseRecordId = crypto.randomUUID();
      await store.put("habit_pause", pauseRecordId, { habitId: id, reason, from, to });
      return pauseRecordId;
    },

    // Inclusive end dates: resume today without losing earlier paused days.
    async resumeAll(today) {
      const { pauses } = await readAll();
      for (const { id, ...pause } of pauses) {
        if (!isPaused([pause], pause.habitId, today)) continue;
        if (pause.from === today) await store.remove(id);
        else await store.put("habit_pause", id, { ...pause, to: addDays(today, -1) });
      }
    },

    // Ends a RUNNING freeze early by pulling `to` back to today -- it never
    // removes the record. The history of why a streak survived a gap has to
    // stay auditable, so this is always a store.put on the same id.
    //
    // Finds the freeze COVERING `today` rather than one with `to === null`,
    // which is what the old resume() looked for. Now that no freeze can be
    // open-ended, that search would find nothing and silently do nothing: the
    // button would have looked perfectly healthy and been inert.
    async unfreeze(id, today) {
      const { pauses } = await readAll();
      const running = pauses.find(
        (p) => p.habitId === id && isPaused([p], id, today),
      );
      if (!running) return;
      const { id: pauseId, ...body } = running;
      await store.put("habit_pause", pauseId, { ...body, to: today });
    },

    // Sets archived: true AND archivedOn: <today> -- never deletes. Both
    // fields matter and they answer different questions: the boolean is
    // "should this habit appear on the card / in the pause list", and the
    // date is "which days did this habit apply to", which is the only thing
    // that lets computeStreaks decide required-or-not PER DAY instead of
    // once for all of history (client/core/streak.js's wasLiveOn). Without
    // the date, archiving a habit you had been failing retroactively
    // completed every past day it was your only miss -- a streak restore
    // through a side door, and the one thing the owner's brief ruled out by
    // name. `today` comes from the caller and is never `new Date()` here,
    // exactly like add()'s createdOn.
    async archive(id, today) {
      const { habits } = await readAll();
      const habit = habits.find((h) => h.id === id);
      if (!habit) return;
      const { id: habitId, ...body } = habit;
      await store.put("habit", habitId, { ...body, archived: true, archivedOn: today });
    },

    // The way back. Archive used to be one-way with no in-app remedy at
    // all: load() filters archived habits out, and Settings' habit section
    // is built off that same load(), so an archived habit vanished from
    // every surface the app has and only export -> hand-edit JSON -> import
    // could bring it back. Clears BOTH fields, because a stale archivedOn
    // left behind would be an invisible landmine -- the flag would say
    // "live" while the date still said "stopped applying on the 10th", and
    // computeStreaks only consults the date once the flag is true again.
    // Explicitly null rather than deleted: record bodies are round-tripped
    // through JSON.stringify by sync and backup, which silently drops
    // `undefined` keys, so null is the value that actually survives a trip
    // to the server and back.
    async deleteArchived(id) {
      const { habits, entries, pauses } = await readAll();
      if (!habits.some(h => h.id === id && h.archived)) return;
      for (const row of [...entries, ...pauses]) {
        if (row.habitId === id) await store.remove(row.id);
      }
      await store.remove(id);
    },

    async unarchive(id) {
      const { habits } = await readAll();
      const habit = habits.find((h) => h.id === id);
      if (!habit) return;
      const { id: habitId, ...body } = habit;
      await store.put("habit", habitId, { ...body, archived: false, archivedOn: null });
    },

    // Review finding (final whole-branch review, item 3 -- CRITICAL): archive()
    // above had no call site in any view, and there was no rename path
    // either. That interacts badly with computeStreaks' deliberately brittle
    // rule (spec §8.3: the overall streak requires EVERY non-archived
    // habit) -- one mistyped habit name held the headline number hostage
    // forever, with no in-app remedy. rename() is the fix's other half:
    // store.put on the SAME id preserves createdOn (the streak floor) and
    // every habit_entry/habit_pause row untouched, since those key on
    // habitId, never on name. A blank/whitespace-only name is a silent
    // no-op, same defensive shape store.put callers elsewhere in this file
    // already use (e.g. add()'s name trim) rather than persisting an empty
    // habit name.
    async rename(id, name) {
      const trimmed = String(name || "").trim();
      if (!trimmed) return;
      const { habits } = await readAll();
      const habit = habits.find((h) => h.id === id);
      if (!habit) return;
      const { id: habitId, ...body } = habit;
      await store.put("habit", habitId, { ...body, name: trimmed });
    },

    async streaks(today) {
      const { habits, entries, pauses } = await readAll();
      return computeStreaks({ habits, entries, pauses, today });
    },
  };
}
