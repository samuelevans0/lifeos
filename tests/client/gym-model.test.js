import { describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createGymModel, GymValidationError, isComplete } from "../../client/core/gym-model.js";

let count = 0;
async function fresh() {
  const db = await openDb(`gym-${count++}`);
  return createGymModel(createStore({ db, deviceId: "test" }));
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
    expect(today.sets).toEqual([{ weight: "", reps: "" }, { weight: "", reps: "" }, { weight: "", reps: "" }]);
    expect(today.previousSets).toEqual([{ weight: 135, reps: 8 }, { weight: 145, reps: 8 }, { weight: 155, reps: 6 }]);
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
});
