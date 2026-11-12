// Training is two deliberately small, local-first logs. Gym keeps pounds
// unless an exercise turns weight off (pull-ups); Bodyweight keeps only reps. Both share the same daily rollover and last-time
// hints, while each exercise chooses its own number of sets.

const TRAINING = {
  gym: { exerciseType: "gym_exercise", logType: "gym_log", needsWeight: true },
  bodyweight: { exerciseType: "bodyweight_exercise", logType: "bodyweight_log", needsWeight: false },
};
const DEFAULT_SET_COUNT = 3;
// Gym difficulty is one switch for the whole list, kept on the synced
// settings singleton. Absent means on, matching the original Gym behaviour.
const SETTINGS_ID = "settings";
const MAX_SET_COUNT = 12;

export class GymValidationError extends Error {}

function exerciseFrom(row) {
  return { id: row.id, ...row.body };
}

function cleanSetCount(value) {
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1 || count > MAX_SET_COUNT) {
    throw new GymValidationError(`Choose between 1 and ${MAX_SET_COUNT} sets.`);
  }
  return count;
}

function setCountFor(exercise) {
  const count = Number(exercise?.setCount);
  return Number.isInteger(count) && count >= 1 && count <= MAX_SET_COUNT ? count : DEFAULT_SET_COUNT;
}

function blankSets(count, needsWeight) {
  return Array.from({ length: count }, () => (needsWeight
    ? { weight: "", reps: "", difficulty: "" }
    : { reps: "", difficulty: "" }));
}

function normaliseSet(value = {}, needsWeight) {
  const reps = value.reps === "" || value.reps === undefined ? "" : Number(value.reps);
  const difficulty = value.difficulty === "" || value.difficulty === undefined ? "" : Number(value.difficulty);
  if (reps !== "" && (!Number.isFinite(reps) || reps <= 0 || !Number.isInteger(reps))) {
    throw new GymValidationError("Reps need to be a whole number above zero.");
  }
  if (difficulty !== "" && (!Number.isFinite(difficulty) || difficulty < 1 || difficulty > 10 || !Number.isInteger(difficulty * 2))) {
    throw new GymValidationError("Difficulty needs to be a whole or half number from 1 to 10.");
  }
  if (!needsWeight) return { reps, difficulty };
  const weight = value.weight === "" || value.weight === undefined ? "" : Number(value.weight);
  if (weight !== "" && (!Number.isFinite(weight) || weight < 0)) {
    throw new GymValidationError("Weight needs to be zero or more pounds.");
  }
  return { weight, reps, difficulty };
}

function normaliseSets(sets, count, needsWeight) {
  const source = Array.isArray(sets) ? sets : [];
  return Array.from({ length: count }, (_, index) => normaliseSet(source[index], needsWeight));
}

// The default retains the original Gym meaning so existing callers that only
// care about pounds and reps stay valid. Training views opt into difficulty
// when deciding whether to show the completion mark.
export function isComplete(sets, { needsWeight = true, requireDifficulty = false } = {}) {
  return Array.isArray(sets) && sets.length > 0 && sets.every((set) => set
    && set.reps !== ""
    && (!needsWeight || set.weight !== "")
    && (!requireDifficulty || set.difficulty !== ""));
}

function logId(kind, exerciseId, day) {
  return `${kind}-log:${exerciseId}:${day}`;
}

function cleanName(name) {
  const value = String(name || "").trim();
  if (!value) throw new GymValidationError("Give the exercise a name.");
  if (value.length > 80) throw new GymValidationError("Exercise names can be up to 80 characters.");
  return value;
}

function difficultyFor(exercise, kind, gymDifficulty) {
  return kind === "gym" ? gymDifficulty : !!exercise.difficultyEnabled;
}

function weightFor(exercise, kind) {
  return TRAINING[kind].needsWeight && exercise.weightEnabled !== false;
}

export function createTrainingModel(store, kind = "gym") {
  const config = TRAINING[kind];
  if (!config) throw new Error(`Unknown training kind: ${kind}`);

  async function exercisesWhere(archived) {
    return (await store.list(config.exerciseType))
      .map(exerciseFrom)
      .filter((exercise) => !!exercise.archived === archived)
      .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  }

  const activeExercises = () => exercisesWhere(false);

  async function logsFor(exerciseId, count) {
    return (await store.list(config.logType))
      .filter((row) => row.body.exerciseId === exerciseId)
      .map((row) => ({ id: row.id, ...row.body, sets: normaliseSets(row.body.sets, count, config.needsWeight) }));
  }

  async function gymDifficulty() {
    if (kind !== "gym") return false;
    const row = await store.get(SETTINGS_ID);
    return row?.body?.gymDifficultyEnabled !== false;
  }

  return {
    listExercises: activeExercises,

    listArchived: () => exercisesWhere(true),

    difficultyEnabled: gymDifficulty,

    async setDifficultyEnabled(enabled) {
      if (kind !== "gym") throw new Error("Only Gym has a list-wide difficulty setting.");
      const row = await store.get(SETTINGS_ID);
      await store.put("settings", SETTINGS_ID, { ...(row?.body || {}), gymDifficultyEnabled: !!enabled });
    },

    async load(day) {
      const exercises = await activeExercises();
      const listDifficulty = await gymDifficulty();
      const training = [];
      for (const exercise of exercises) {
        const count = setCountFor(exercise);
        const needsWeight = weightFor(exercise, kind);
        const logs = await logsFor(exercise.id, count);
        const today = logs.find((log) => log.day === day);
        // Older Gym logs predate difficulty. They still count as a previous
        // completed workout and remain useful as the next workout's hints.
        const last = logs
          .filter((log) => log.day < day && isComplete(log.sets, { needsWeight }))
          .sort((a, b) => b.day.localeCompare(a.day))[0];
        training.push({
          ...exercise,
          setCount: count,
          weightEnabled: needsWeight,
          difficultyEnabled: difficultyFor(exercise, kind, listDifficulty),
          sets: today ? today.sets : blankSets(count, config.needsWeight),
          lastDone: last ? last.day : null,
          previousSets: last ? last.sets : blankSets(count, config.needsWeight),
        });
      }
      return training;
    },

    async add(name, { setCount = DEFAULT_SET_COUNT, difficultyEnabled = false, weightEnabled = true } = {}) {
      const exercises = await activeExercises();
      const id = crypto.randomUUID();
      await store.put(config.exerciseType, id, {
        name: cleanName(name),
        order: exercises.length ? exercises[exercises.length - 1].order + 1 : 0,
        setCount: cleanSetCount(setCount),
        difficultyEnabled: kind === "bodyweight" ? !!difficultyEnabled : true,
        ...(kind === "gym" ? { weightEnabled: !!weightEnabled } : {}),
        archived: false,
      });
      return id;
    },

    async rename(id, name) {
      const row = await store.get(id);
      if (!row || row.type !== config.exerciseType) return undefined;
      await store.put(config.exerciseType, id, { ...row.body, name: cleanName(name) });
      return id;
    },

    async configure(id, { setCount, difficultyEnabled, weightEnabled } = {}) {
      const row = await store.get(id);
      if (!row || row.type !== config.exerciseType) return undefined;
      const next = { ...row.body };
      if (setCount !== undefined) next.setCount = cleanSetCount(setCount);
      if (kind === "bodyweight" && difficultyEnabled !== undefined) next.difficultyEnabled = !!difficultyEnabled;
      if (kind === "gym" && weightEnabled !== undefined) next.weightEnabled = !!weightEnabled;
      await store.put(config.exerciseType, id, next);
      return id;
    },

    async remove(id) {
      const row = await store.get(id);
      if (!row || row.type !== config.exerciseType) return undefined;
      await store.put(config.exerciseType, id, { ...row.body, archived: true });
      return id;
    },

    // Logs are never touched by archiving, so an unarchived exercise comes
    // back with its last-time hints. It rejoins at the bottom of the list.
    async unarchive(id) {
      const row = await store.get(id);
      if (!row || row.type !== config.exerciseType) return undefined;
      const exercises = await activeExercises();
      const order = exercises.length ? exercises[exercises.length - 1].order + 1 : 0;
      await store.put(config.exerciseType, id, { ...row.body, archived: false, order });
      return id;
    },

    async move(id, direction) {
      const exercises = await activeExercises();
      const index = exercises.findIndex((exercise) => exercise.id === id);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= exercises.length) return undefined;
      const current = exercises[index];
      const other = exercises[target];
      await store.put(config.exerciseType, current.id, { ...current, order: other.order });
      await store.put(config.exerciseType, other.id, { ...other, order: current.order });
      return id;
    },

    async saveSet(exerciseId, day, setIndex, field, value) {
      const exerciseRow = await store.get(exerciseId);
      if (!exerciseRow || exerciseRow.type !== config.exerciseType) throw new GymValidationError("That exercise does not exist.");
      const exercise = exerciseFrom(exerciseRow);
      const count = setCountFor(exercise);
      const validFields = config.needsWeight ? ["weight", "reps", "difficulty"] : ["reps", "difficulty"];
      if (!Number.isInteger(setIndex) || setIndex < 0 || setIndex >= count) throw new GymValidationError("That set does not exist.");
      if (!validFields.includes(field)) throw new GymValidationError("That field does not exist.");
      if (field === "weight" && !weightFor(exercise, kind)) throw new GymValidationError("Turn on weight for this exercise first.");
      if (field === "difficulty" && !difficultyFor(exercise, kind, await gymDifficulty())) {
        throw new GymValidationError(kind === "gym" ? "Turn on Gym difficulty in Settings first." : "Turn on difficulty for this exercise first.");
      }
      const row = await store.get(logId(kind, exerciseId, day));
      const sets = normaliseSets(row?.body?.sets, count, config.needsWeight);
      sets[setIndex] = normaliseSet({ ...sets[setIndex], [field]: value }, config.needsWeight);
      await store.put(config.logType, logId(kind, exerciseId, day), { exerciseId, day, sets });
      return sets;
    },
  };
}

export function createGymModel(store) {
  return createTrainingModel(store, "gym");
}

export function createBodyweightModel(store) {
  return createTrainingModel(store, "bodyweight");
}
