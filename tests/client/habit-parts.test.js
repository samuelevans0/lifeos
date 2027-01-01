// Habits made of several counts ("multi"): one habit, one entry a day, one
// number per part. See client/core/habit-parts.js for the entry format.
import { describe, it, expect, vi } from "vitest";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createHabitsModel, HabitValidationError } from "../../client/core/habits-model.js";
import { liveCount } from "../../client/ui/habit-parts.js";

const DAY = "2026-08-02";
const YESTERDAY = "2026-08-01";
let dbCounter = 0;

async function cubing(today = DAY) {
  const store = createStore({ db: await openDb(`test-parts-${dbCounter++}`), deviceId: "dev-a" });
  const model = createHabitsModel(store);
  const id = await model.add({
    name: "Cubing", kind: "multi", parts: [{ name: "3x3", target: "50" }, { name: " 4x4 ", target: 6 }, { name: " " }],
  }, today);
  const read = async (day = DAY) => (await model.load(day)).habits.find((habit) => habit.id === id);
  const [three, four] = (await read(today)).parts.map((part) => part.id);
  const entry = async (day = DAY) => (await store.get(`entry:${id}:${day}`))?.body;
  return { store, model, id, read, entry, three, four };
}
const values = (habit) => habit.parts.map((part) => part.value);

describe("multi habits", () => {
  it("keeps named parts with their goals and drops blank lines", async () => {
    const { read } = await cubing();
    const habit = await read();
    expect(habit.parts.map(({ name, target, value }) => [name, target, value])).toEqual([["3x3", 50, 0], ["4x4", 6, 0]]);
    expect(habit.done).toBe(false);
  });

  it("refuses a multi habit with nothing to count", async () => {
    const { model, id } = await cubing();
    await expect(model.add({ name: "Empty", kind: "multi", parts: [{ name: "" }] }, DAY)).rejects.toThrow(HabitValidationError);
    await expect(model.editHabit(id, { kind: "multi", parts: [] }, DAY)).rejects.toThrow(HabitValidationError);
  });

  it("is done only when every part reaches its goal, and undone when one drops back", async () => {
    const { model, id, read, entry, three, four } = await cubing();
    await model.setPart(id, three, DAY, 50);
    expect((await read()).done).toBe(false);
    await model.setPart(id, four, DAY, 7);
    expect(await read()).toMatchObject({ done: true, streak: 1 });
    expect(await entry()).toMatchObject({ value: 1, metTarget: true });
    await model.setPart(id, four, DAY, 5);
    expect(await read()).toMatchObject({ done: false });
    expect(await entry()).toMatchObject({ value: 0, metTarget: false });
  });

  it("keeps both of two counts changed at the same moment", async () => {
    const { model, id, read, three, four } = await cubing();
    await Promise.all([model.setPart(id, three, DAY, 12), model.setPart(id, four, DAY, 3)]);
    expect(values(await read())).toEqual([12, 3]);
  });

  it("fills and clears every part when toggled as a whole", async () => {
    const { model, id, read } = await cubing();
    await model.toggle(id, DAY);
    expect(values(await read())).toEqual([50, 6]);
    await model.toggle(id, DAY);
    expect(values(await read())).toEqual([0, 0]);
  });

  it("reads a day ticked by an older client as full", async () => {
    const { store, id, read } = await cubing();
    await store.put("habit_entry", `entry:${id}:${DAY}`, { habitId: id, date: DAY, value: 1, metTarget: true });
    expect(await read()).toMatchObject({ done: true });
    expect(values(await read())).toEqual([50, 6]);
  });

  it("keeps today's counts and past streak days when parts change", async () => {
    const { model, id, read, entry, three, four } = await cubing(YESTERDAY);
    await model.toggle(id, YESTERDAY);
    await model.toggle(id, DAY);
    await model.editHabit(id, {
      name: "Cubing", kind: "multi",
      parts: [{ id: three, name: "3x3", target: 50 }, { id: four, name: "4x4", target: 6 }, { name: "5x5", target: 2 }],
    }, DAY);
    const habit = await read();
    expect(values(habit)).toEqual([50, 6, 0]);
    expect(habit).toMatchObject({ done: false, streak: 1 });
    expect(await entry(YESTERDAY)).toMatchObject({ metTarget: true, counts: { [three]: 50, [four]: 6 } });
  });

  it("turns a finished checkbox into a finished multi habit, and back", async () => {
    const { model } = await cubing();
    const id = await model.add({ name: "Exercise", kind: "check" }, DAY);
    const read = async () => (await model.load(DAY)).habits.find((habit) => habit.id === id);
    await model.toggle(id, DAY);
    await model.editHabit(id, { kind: "multi", parts: [{ name: "Squats", target: 20 }] }, DAY);
    expect(await read()).toMatchObject({ kind: "multi", done: true });
    expect(values(await read())).toEqual([20]);
    await model.editHabit(id, { kind: "check" }, DAY);
    const back = await read();
    expect(back).toMatchObject({ kind: "check", done: true });
    expect(back.parts).toBeUndefined();
  });
});

describe("how much + adds", () => {
  it("defaults to 1 for habits and parts saved without a step", async () => {
    const { store, model, id, read } = await cubing();
    const { body } = await store.get(id);
    await store.put("habit", id, { ...body, parts: body.parts.map(({ step, ...part }) => part) });
    expect((await read()).parts.map((part) => part.step)).toEqual([1, 1]);
    const old = await model.add({ name: "Water", kind: "quantity", target: 5, step: "" }, DAY);
    expect((await model.load(DAY)).habits.find((habit) => habit.id === old).step).toBe(1);
  });

  it("keeps a step per habit and per part, and changes it without touching today's count", async () => {
    const { model, id, read, three } = await cubing();
    await model.setPart(id, three, DAY, 12);
    const parts = (await read()).parts.map((part, i) => ({ ...part, step: i ? "2" : "0.5" }));
    await model.editHabit(id, { kind: "multi", parts }, DAY);
    expect((await read()).parts.map((part) => [part.step, part.value])).toEqual([[0.5, 12], [2, 0]]);

    const water = await model.add({ name: "Water", kind: "quantity", target: 5, step: "0.5" }, DAY);
    const habit = async () => (await model.load(DAY)).habits.find((item) => item.id === water);
    await model.setQuantity(water, DAY, 4.5);
    expect(await habit()).toMatchObject({ step: 0.5, value: 4.5, done: false });
    await model.editHabit(water, { kind: "quantity", step: "0.25" }, DAY);
    expect(await habit()).toMatchObject({ step: 0.25, value: 4.5 });
    await model.setQuantity(water, DAY, 5);
    expect((await habit()).done).toBe(true);
  });

  it("logs fractions without floating point noise and never below zero", async () => {
    const { model, id, read, three } = await cubing();
    await model.setPart(id, three, DAY, 0.1 + 0.2);
    expect(values(await read())).toEqual([0.3, 0]);
    await model.setPart(id, three, DAY, -2);
    expect(values(await read())).toEqual([0, 0]);
  });
});

describe("pressing + on a count", () => {
  function counter(save) {
    const shown = [];
    const settled = vi.fn();
    return { shown, settled, count: liveCount(2, { draw: (value) => shown.push(value), save, settled }) };
  }

  it("shows every press before anything is saved, and loses none", async () => {
    const saved = [];
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const { shown, settled, count } = counter(async (value) => { saved.push(value); await gate; });
    const first = count.set(count.value + 1);
    count.set(count.value + 1);
    count.set(count.value + 1);
    expect(shown).toEqual([3, 4, 5]);
    count.paint(2); // a sync landing mid-save must not flash the old number
    expect(count.value).toBe(5);
    release();
    await first;
    expect(saved).toEqual([3, 5]);
    expect(settled).toHaveBeenCalledTimes(1);
  });

  it("goes back to the stored number when saving fails", async () => {
    const { settled, count } = counter(async () => { throw new Error("full"); });
    await expect(count.set(3)).rejects.toThrow("full");
    expect(settled).toHaveBeenCalledTimes(1);
    count.paint(2);
    expect(count.value).toBe(2);
  });
});
