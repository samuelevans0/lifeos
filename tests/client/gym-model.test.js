import { describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createBodyweightModel, createGymModel, GymValidationError, isComplete } from "../../client/core/gym-model.js";

let count = 0;
async function fresh(kind = "gym") {
  const db = await openDb(`gym-${count++}`);
  const store = createStore({ db, deviceId: "test" });
  return kind === "gym" ? createGymModel(store) : createBodyweightModel(store);
}

describe("Gym model", () => {
  it("keeps the master list ordered and hides a removed exercise without deleting it", async () => {
    const gym = await fresh();
    const bench = await gym.add("Bench press");
    const squat = await gym.add("Squat");
    await gym.move(squat, -1);
    expect((await gym.load("2026-09-15")).map((exercise) => exercise.name)).toEqual(["Squat", "Bench press"]);
    await gym.remove(bench);
    expect((await gym.load("2026-09-15")).map((exercise) => exercise.id)).toEqual([squat]);
  });

  it("starts a fresh day empty while carrying the last completed values as hints", async () => {
    const gym = await fresh();
    const bench = await gym.add("Bench press");
    for (const [index, weight, reps] of [[0, 135, 8], [1, 145, 8], [2, 155, 6]]) {
      await gym.saveSet(bench, "2026-09-14", index, "weight", weight);
      await gym.saveSet(bench, "2026-09-14", index, "reps", reps);
    }
    const [today] = await gym.load("2026-09-15");
    expect(today.sets).toEqual([
      { weight: "", reps: "", difficulty: "" }, { weight: "", reps: "", difficulty: "" }, { weight: "", reps: "", difficulty: "" },
    ]);
    expect(today.previousSets).toEqual([
      { weight: 135, reps: 8, difficulty: "" }, { weight: 145, reps: 8, difficulty: "" }, { weight: 155, reps: 6, difficulty: "" },
    ]);
    expect(today.lastDone).toBe("2026-09-14");
  });

  it("only marks an exercise complete when all three weights and reps are entered", async () => {
    const gym = await fresh();
    const bench = await gym.add("Bench press");
    await gym.saveSet(bench, "2026-09-15", 0, "weight", 135);
    expect(isComplete((await gym.load("2026-09-15"))[0].sets)).toBe(false);
    for (const [index, weight, reps] of [[0, 135, 8], [1, 145, 8], [2, 155, 6]]) {
      await gym.saveSet(bench, "2026-09-15", index, "weight", weight);
      await gym.saveSet(bench, "2026-09-15", index, "reps", reps);
    }
    expect(isComplete((await gym.load("2026-09-15"))[0].sets)).toBe(true);
  });

  it("rejects blank exercise names and invalid set values", async () => {
    const gym = await fresh();
    await expect(gym.add("   ")).rejects.toBeInstanceOf(GymValidationError);
    const bench = await gym.add("Bench press");
    await expect(gym.saveSet(bench, "2026-09-15", 0, "reps", 2.5)).rejects.toBeInstanceOf(GymValidationError);
  });

  it("accepts half-step difficulties but rejects other fractions", async () => {
    const gym = await fresh();
    const bench = await gym.add("Bench press");

    await gym.saveSet(bench, "2026-09-15", 0, "difficulty", 7.5);
    expect((await gym.load("2026-09-15"))[0].sets[0].difficulty).toBe(7.5);
    await expect(gym.saveSet(bench, "2026-09-15", 0, "difficulty", 7.25)).rejects.toBeInstanceOf(GymValidationError);
  });

  it("uses each Gym exercise's chosen set count and requires difficulty when the view asks for it", async () => {
    const gym = await fresh();
    const press = await gym.add("Press", { setCount: 2 });
    await gym.saveSet(press, "2026-09-15", 0, "weight", 95);
    await gym.saveSet(press, "2026-09-15", 0, "reps", 10);
    await gym.saveSet(press, "2026-09-15", 1, "weight", 95);
    await gym.saveSet(press, "2026-09-15", 1, "reps", 9);
    const [today] = await gym.load("2026-09-15");
    expect(today.sets).toHaveLength(2);
    expect(isComplete(today.sets, { requireDifficulty: true })).toBe(false);
    await gym.saveSet(press, "2026-09-15", 0, "difficulty", 7);
    await gym.saveSet(press, "2026-09-15", 1, "difficulty", 8);
    expect(isComplete((await gym.load("2026-09-15"))[0].sets, { requireDifficulty: true })).toBe(true);
  });

  it("keeps Bodyweight separate, without pounds, and leaves difficulty off by default", async () => {
    const bodyweight = await fresh("bodyweight");
    const pullup = await bodyweight.add("Pull-ups", { setCount: 4 });
    await bodyweight.saveSet(pullup, "2026-09-15", 0, "reps", 6);
    const [today] = await bodyweight.load("2026-09-15");
    expect(today.sets).toHaveLength(4);
    expect(today.sets[0]).toEqual({ reps: 6, difficulty: "" });
    expect(today.difficultyEnabled).toBe(false);
    expect(isComplete(today.sets, { needsWeight: false })).toBe(false);
  });

  it("lets a Gym exercise skip weight, like pull-ups, without touching the rest of the list", async () => {
    const gym = await fresh();
    const pullups = await gym.add("Pull-ups", { setCount: 2, weightEnabled: false });
    const bench = await gym.add("Bench press", { setCount: 1 });
    await expect(gym.saveSet(pullups, "2026-09-15", 0, "weight", 25)).rejects.toBeInstanceOf(GymValidationError);
    await gym.saveSet(pullups, "2026-09-15", 0, "reps", 8);
    await gym.saveSet(pullups, "2026-09-15", 1, "reps", 6);
    const [today, benchToday] = await gym.load("2026-09-15");
    expect(today.weightEnabled).toBe(false);
    expect(benchToday.weightEnabled).toBe(true);
    expect(isComplete(today.sets, { needsWeight: today.weightEnabled })).toBe(true);
    const [next] = await gym.load("2026-09-16");
    expect(next.lastDone).toBe("2026-09-15");
    await gym.configure(pullups, { weightEnabled: true });
    expect((await gym.load("2026-09-16"))[0].weightEnabled).toBe(true);
    await gym.configure(bench, { weightEnabled: false });
    expect((await gym.load("2026-09-16"))[1].weightEnabled).toBe(false);
  });

  it("turns Gym difficulty off and on for the whole list", async () => {
    const gym = await fresh();
    const bench = await gym.add("Bench press");
    expect(await gym.difficultyEnabled()).toBe(true);
    await gym.setDifficultyEnabled(false);
    expect((await gym.load("2026-09-15")).every((exercise) => !exercise.difficultyEnabled)).toBe(true);
    await expect(gym.saveSet(bench, "2026-09-15", 0, "difficulty", 7)).rejects.toBeInstanceOf(GymValidationError);
    await gym.setDifficultyEnabled(true);
    await gym.saveSet(bench, "2026-09-15", 0, "difficulty", 7);
    expect((await gym.load("2026-09-15"))[0].difficultyEnabled).toBe(true);
  });

  it("archives an exercise without deleting it and brings it back with its history", async () => {
    const gym = await fresh();
    const bench = await gym.add("Bench press", { setCount: 1 });
    const squat = await gym.add("Squat", { setCount: 1 });
    await gym.saveSet(bench, "2026-09-14", 0, "weight", 135);
    await gym.saveSet(bench, "2026-09-14", 0, "reps", 8);
    await gym.remove(bench);
    expect((await gym.load("2026-09-15")).map((exercise) => exercise.id)).toEqual([squat]);
    expect((await gym.listArchived()).map((exercise) => exercise.name)).toEqual(["Bench press"]);
    await gym.unarchive(bench);
    expect(await gym.listArchived()).toEqual([]);
    const loaded = await gym.load("2026-09-15");
    expect(loaded.map((exercise) => exercise.id)).toEqual([squat, bench]);
    expect(loaded[1].lastDone).toBe("2026-09-14");
    expect(loaded[1].previousSets[0].weight).toBe(135);
  });
});
