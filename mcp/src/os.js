import { createTasksModel } from "../../client/core/tasks-model.js";
import { createRemindersModel } from "../../client/core/reminders-model.js";
import { createEventsModel } from "../../client/core/events-model.js";
import { createHabitsModel } from "../../client/core/habits-model.js";
import { createGymModel, createBodyweightModel } from "../../client/core/gym-model.js";
import { createWishlistModel } from "../../client/core/wishlist-model.js";
import { buildAgendaIndex } from "../../client/core/expand.js";
import { addDays, diffDays, todayCivil } from "../../shared/civil.js";
import { getFeed } from "../../src/db/calendar.js";
import { getDebriefState } from "../../src/db/debrief.js";
import { createMcpStore } from "./records.js";

function store(env) { return createMcpStore(env.DB); }

async function today(env) {
  const { timezone } = await getDebriefState(env.DB);
  return todayCivil(new Date(), timezone, "00:00");
}

function fields(input, names) {
  return Object.fromEntries(names.filter((name) => input[name] !== undefined).map((name) => [name, input[name]]));
}

function page(items, { query, limit = 50, offset = 0 } = {}) {
  const needle = String(query || "").trim().toLocaleLowerCase();
  const matched = needle ? items.filter((item) => JSON.stringify(item).toLocaleLowerCase().includes(needle)) : items;
  return { items: matched.slice(offset, offset + limit), total: matched.length, nextOffset: offset + limit < matched.length ? offset + limit : null };
}

async function expected(storeApi, type, id) {
  const row = await storeApi.get(id);
  if (!row || row.type !== type) throw new Error("That item was not found in this app.");
  return row;
}

export async function listTasks(env, options = {}) {
  const model = createTasksModel(store(env));
  const tasks = (await model.load()).sort((a, b) => Number(!!a.completedAt) - Number(!!b.completedAt)
    || (a.order ?? 0) - (b.order ?? 0));
  return { ...page(tasks, options), projects: await model.projects() };
}

export async function saveTask(env, input) {
  const storeApi = store(env);
  const model = createTasksModel(storeApi);
  if (input.id) {
    const existing = await expected(storeApi, "task", input.id);
    if (input.parentId !== undefined) throw new Error("This connector can set a parent only when creating a subtask.");
    if (existing.body.parentId && input.projectId !== undefined) throw new Error("Subtasks inherit their parent, not a project assignment.");
    if (input.title !== undefined && !input.title.trim()) throw new Error("A task needs a title.");
    await model.update(input.id, fields(input, ["title", "notes"]));
    if (input.projectId !== undefined) {
      if (input.projectId !== null) await expected(storeApi, "project", input.projectId);
      await model.moveToProject(input.id, input.projectId);
    }
    return { task: (await model.load()).find((task) => task.id === input.id) };
  }
  if (!input.title?.trim()) throw new Error("A task needs a title.");
  if (input.parentId && input.projectId) throw new Error("A new subtask cannot also be assigned to a project.");
  if (input.projectId) await expected(storeApi, "project", input.projectId);
  const id = await model.add({
    title: input.title, notes: input.notes || "", project: input.projectId || null,
    parentId: input.parentId || null,
  });
  return { task: (await model.load()).find((task) => task.id === id) };
}

export async function saveProject(env, input) {
  const clean = String(input.name || "").trim();
  if (!clean) throw new Error("A project needs a name.");
  const storeApi = store(env);
  const model = createTasksModel(storeApi);
  if (!input.id) {
    const id = await model.addProject(clean);
    return { project: (await model.projects()).find((project) => project.id === id) };
  }
  const row = await expected(storeApi, "project", input.id);
  await storeApi.put("project", input.id, { ...row.body, name: clean });
  return { project: (await model.projects()).find((project) => project.id === input.id) };
}

export async function listReminders(env, options = {}) {
  const reminders = (await createRemindersModel(store(env)).list())
    .sort((a, b) => Number(!!a.completedAt) - Number(!!b.completedAt) || String(a.due).localeCompare(String(b.due)));
  return page(reminders, options);
}

export async function saveReminder(env, input) {
  const storeApi = store(env);
  const model = createRemindersModel(storeApi);
  const values = fields(input, ["title", "notes", "due", "at", "repeat", "alerts"]);
  if (input.id) {
    await expected(storeApi, "reminder", input.id);
    const id = await model.update(input.id, values);
    return { reminder: await model.get(id) };
  }
  const id = await model.add(values);
  return { reminder: await model.get(id) };
}

export async function listCalendar(env, { from, to } = {}) {
  const first = from || await today(env);
  const last = to || addDays(first, 30);
  const span = diffDays(last, first);
  if (span < 0 || span > 93) throw new Error("Choose a calendar range of 1 to 94 days.");
  const storeApi = store(env);
  const [events, reminders, feed] = await Promise.all([
    createEventsModel(storeApi).list(), createRemindersModel(storeApi).list(), getFeed(env.DB),
  ]);
  const agenda = buildAgendaIndex({
    from: first, to: last, events, feedEvents: feed?.events || [], reminders,
    expandReminders: true,
  });
  return {
    from: first, to: last,
    days: [...agenda].map(([date, items]) => ({ date, items })),
    subscribedFeed: feed ? { label: feed.label, lastSuccessAt: feed.lastSuccessAt, lastError: feed.lastError } : null,
  };
}

export async function getCalendarEvent(env, id) {
  const event = await createEventsModel(store(env)).get(id);
  if (!event) throw new Error("That SamuelOS event does not exist. Subscribed events are read-only.");
  return { event };
}

export async function saveCalendarEvent(env, input) {
  const storeApi = store(env);
  const model = createEventsModel(storeApi);
  const values = fields(input, ["title", "notes", "date", "endDate", "start", "end", "location", "repeat", "alerts"]);
  if (input.id) {
    await expected(storeApi, "event", input.id);
    const id = await model.update(input.id, values);
    return { event: await model.get(id) };
  }
  const id = await model.add(values);
  return { event: await model.get(id) };
}

export async function listHabits(env, date) {
  return createHabitsModel(store(env)).load(date || await today(env));
}

export async function saveHabit(env, input) {
  const storeApi = store(env);
  const model = createHabitsModel(storeApi);
  if (input.id) {
    await expected(storeApi, "habit", input.id);
    if (input.kind !== undefined || input.target !== undefined || input.unit !== undefined) {
      throw new Error("An existing habit can only be renamed here; changing its goal could check it off.");
    }
    if (!input.name?.trim()) throw new Error("Renaming a habit requires a nonempty name.");
    await model.rename(input.id, input.name);
    return { habit: (await storeApi.get(input.id)).body, id: input.id };
  }
  if (!input.name?.trim()) throw new Error("A habit needs a name.");
  const id = await model.add(input, await today(env));
  return { habit: (await storeApi.get(id)).body, id };
}

function training(storeApi, kind) {
  return kind === "bodyweight" ? createBodyweightModel(storeApi) : createGymModel(storeApi);
}

function exerciseType(kind) { return kind === "bodyweight" ? "bodyweight_exercise" : "gym_exercise"; }

export async function listTraining(env, { kind = "gym", day } = {}) {
  const selectedDay = day || await today(env);
  return { kind, day: selectedDay, exercises: await training(store(env), kind).load(selectedDay) };
}

export async function saveTrainingExercise(env, input) {
  const storeApi = store(env);
  const model = training(storeApi, input.kind);
  if (input.id) {
    await expected(storeApi, exerciseType(input.kind), input.id);
    if (input.name !== undefined && !input.name.trim()) throw new Error("An exercise needs a name.");
    if (input.setCount !== undefined && (!Number.isInteger(input.setCount) || input.setCount < 1 || input.setCount > 12)) {
      throw new Error("Choose between 1 and 12 sets.");
    }
    if (input.name !== undefined) await model.rename(input.id, input.name);
    if (input.setCount !== undefined || input.difficultyEnabled !== undefined || input.weightEnabled !== undefined) {
      await model.configure(input.id, fields(input, ["setCount", "difficultyEnabled", "weightEnabled"]));
    }
    return { id: input.id, exercise: (await storeApi.get(input.id)).body };
  }
  const id = await model.add(input.name, fields(input, ["setCount", "difficultyEnabled", "weightEnabled"]));
  return { id, exercise: (await storeApi.get(id)).body };
}

export async function saveTrainingSet(env, input) {
  const selectedDay = input.day || await today(env);
  const sets = await training(store(env), input.kind).saveSet(
    input.exerciseId, selectedDay, input.setIndex, input.field, input.value,
  );
  return { kind: input.kind, exerciseId: input.exerciseId, day: selectedDay, sets };
}

export async function listWishlist(env, options = {}) {
  return page(await createWishlistModel(store(env)).list(), options);
}

export async function saveWishlistItem(env, input) {
  const storeApi = store(env);
  const model = createWishlistModel(storeApi);
  const values = fields(input, ["name", "price", "link", "tags"]);
  if (input.id) {
    await expected(storeApi, "wishlist_item", input.id);
    await model.update(input.id, values);
    return { item: (await model.list()).find((item) => item.id === input.id) };
  }
  const id = await model.add(values);
  return { item: (await model.list()).find((item) => item.id === id) };
}
