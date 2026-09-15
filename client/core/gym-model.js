// The Gym app keeps the exercise list and each day's sets as normal synced
// records.  A day's log is keyed by exercise and civil date, so midnight does
// not erase history: it simply points the screen at a new, empty record.

const EXERCISE_TYPE = "gym_exercise";
const LOG_TYPE = "gym_log";

export class GymValidationError extends Error {}

function exerciseFrom(row) {
  return { id: row.id, ...row.body };
}

function blankSets() {
  return Array.from({ length: 3 }, () => ({ weight: "", reps: "" }));
}

function normaliseSet(value = {}) {
  const weight = value.weight === "" || value.weight === undefined ? "" : Number(value.weight);
  const reps = value.reps === "" || value.reps === undefined ? "" : Number(value.reps);
  if (weight !== "" && (!Number.isFinite(weight) || weight < 0)) {
    throw new GymValidationError("Weight needs to be zero or more pounds.");
  }
  if (reps !== "" && (!Number.isFinite(reps) || reps <= 0 || !Number.isInteger(reps))) {
    throw new GymValidationError("Reps need to be a whole number above zero.");
  }
  return { weight, reps };
}

function normaliseSets(sets) {
  const source = Array.isArray(sets) ? sets : [];
  return Array.from({ length: 3 }, (_, index) => normaliseSet(source[index]));
}

export function isComplete(sets) {
  return Array.isArray(sets) && sets.length === 3 && sets.every(
    (set) => set && set.weight !== "" && set.reps !== "",
  );
}

function logId(exerciseId, day) {
  return `gym-log:${exerciseId}:${day}`;
}

function cleanName(name) {
  const value = String(name || "").trim();
  if (!value) throw new GymValidationError("Give the exercise a name.");
  if (value.length > 80) throw new GymValidationError("Exercise names can be up to 80 characters.");
  return value;
}

export function createGymModel(store) {
  async function activeExercises() {
    return (await store.list(EXERCISE_TYPE))
      .map(exerciseFrom)
      .filter((exercise) => !exercise.archived)
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  }

  async function logsFor(exerciseId) {
    return (await store.list(LOG_TYPE))
      .filter((row) => row.body.exerciseId === exerciseId)
      .map((row) => ({ id: row.id, ...row.body, sets: normaliseSets(row.body.sets) }));
  }

  return {
    listExercises: activeExercises,

    async load(day) {
      const exercises = await activeExercises();
      const gym = [];
      for (const exercise of exercises) {
        const logs = await logsFor(exercise.id);
        const today = logs.find((log) => log.day === day);
        const last = logs
          .filter((log) => log.day < day && isComplete(log.sets))
          .sort((a, b) => b.day.localeCompare(a.day))[0];
        gym.push({
          ...exercise,
          sets: today ? today.sets : blankSets(),
          lastDone: last ? last.day : null,
          previousSets: last ? last.sets : blankSets(),
        });
      }
      return gym;
    },

    async add(name) {
      const exercises = await activeExercises();
      const id = crypto.randomUUID();
      await store.put(EXERCISE_TYPE, id, {
        name: cleanName(name),
        order: exercises.length ? exercises[exercises.length - 1].order + 1 : 0,
        archived: false,
      });
      return id;
    },

    async rename(id, name) {
      const row = await store.get(id);
      if (!row || row.type !== EXERCISE_TYPE) return undefined;
      await store.put(EXERCISE_TYPE, id, { ...row.body, name: cleanName(name) });
      return id;
    },

    async remove(id) {
      const row = await store.get(id);
      if (!row || row.type !== EXERCISE_TYPE) return undefined;
      // Hide the exercise without deleting logs. Re-adding it later can never
      // make old workouts disappear from another device's sync history.
      await store.put(EXERCISE_TYPE, id, { ...row.body, archived: true });
      return id;
    },

    async move(id, direction) {
      const exercises = await activeExercises();
      const index = exercises.findIndex((exercise) => exercise.id === id);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= exercises.length) return undefined;
      const current = exercises[index];
      const other = exercises[target];
      await store.put(EXERCISE_TYPE, current.id, { ...current, order: other.order });
      await store.put(EXERCISE_TYPE, other.id, { ...other, order: current.order });
      return id;
    },

    async saveSet(exerciseId, day, setIndex, field, value) {
      if (!Number.isInteger(setIndex) || setIndex < 0 || setIndex > 2) {
        throw new GymValidationError("That set does not exist.");
      }
      if (field !== "weight" && field !== "reps") throw new GymValidationError("That field does not exist.");
      const row = await store.get(logId(exerciseId, day));
      const sets = normaliseSets(row?.body?.sets);
      sets[setIndex] = normaliseSet({ ...sets[setIndex], [field]: value });
      await store.put(LOG_TYPE, logId(exerciseId, day), { exerciseId, day, sets });
      return sets;
    },
  };
}
