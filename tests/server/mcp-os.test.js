import { beforeEach, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { createMcpStore } from "../../mcp/src/records.js";
import {
  listTasks, saveTask, saveProject, listReminders, saveReminder, listCalendar, saveCalendarEvent,
  getCalendarEvent, listHabits, saveHabit, listTraining, saveTrainingExercise,
  saveTrainingSet, listWishlist, saveWishlistItem,
} from "../../mcp/src/os.js";
import {
  listTempmailAddresses, saveTempmailAddress, listTempmailMessages,
  readTempmailMessage, setTempmailRead,
} from "../../mcp/src/tempmail.js";
import { EXTRA_TOOL_NAMES } from "../../mcp/src/tools.js";
import { prepareDelete, confirmDelete } from "../../mcp/src/delete.js";

const connectorEnv = () => ({ DB: env.DB, MAIL_DOMAIN: "374585.xyz" });

beforeEach(async () => {
  await env.DB.prepare("DELETE FROM records").run();
  await env.DB.prepare("DELETE FROM tm_messages").run();
  await env.DB.prepare("DELETE FROM tm_addresses").run();
});

it("creates and edits Tasks, Projects, Reminders, Calendar, Habits, Gym, and Wishlist without check-off actions", async () => {
  const app = connectorEnv();
  const project = (await saveProject(app, { name: "Work" })).project;
  const task = (await saveTask(app, { title: "Review", projectId: project.id })).task;
  expect(task.completedAt).toBeNull();
  expect((await saveTask(app, { id: task.id, title: "Review draft" })).task.title).toBe("Review draft");
  expect((await listTasks(app)).projects).toEqual([expect.objectContaining({ id: project.id })]);

  const reminder = (await saveReminder(app, { title: "Call", due: "2026-09-24" })).reminder;
  expect(reminder.completedAt).toBeNull();
  expect((await saveReminder(app, { id: reminder.id, notes: "Morning" })).reminder.notes).toBe("Morning");
  expect((await listReminders(app)).items).toEqual([expect.objectContaining({ id: reminder.id })]);

  const event = (await saveCalendarEvent(app, { title: "Meeting", date: "2026-09-25" })).event;
  expect((await getCalendarEvent(app, event.id)).event.title).toBe("Meeting");
  const agenda = await listCalendar(app, { from: "2026-09-24", to: "2026-09-26" });
  expect(agenda.days.flatMap((day) => day.items)).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "event", id: event.id }),
    expect.objectContaining({ kind: "reminder", id: reminder.id }),
  ]));

  const habit = await saveHabit(app, { name: "Stretch", kind: "check" });
  expect((await listHabits(app)).habits).toEqual([expect.objectContaining({ id: habit.id, done: false })]);
  await saveHabit(app, { id: habit.id, name: "Morning stretch" });
  expect((await listHabits(app)).habits[0].name).toBe("Morning stretch");
  await expect(saveHabit(app, { id: habit.id, name: "Stretch", target: 2 })).rejects.toThrow(/goal/);

  const exercise = await saveTrainingExercise(app, { kind: "gym", name: "Squat" });
  const set = await saveTrainingSet(app, { kind: "gym", exerciseId: exercise.id, day: "2026-09-22", setIndex: 0, field: "reps", value: 5 });
  expect(set.sets[0].reps).toBe(5);
  expect((await listTraining(app, { kind: "gym", day: "2026-09-22" })).exercises[0].sets[0].reps).toBe(5);

  const wish = (await saveWishlistItem(app, { name: "Lamp" })).item;
  expect(wish.purchased).toBe(false);
  expect((await saveWishlistItem(app, { id: wish.id, price: 20 })).item.price).toBe(20);
  expect((await listWishlist(app)).items).toEqual([expect.objectContaining({ id: wish.id, purchased: false })]);
});

it("requires a fresh, explicit confirmation for destructive changes", async () => {
  const values = new Map();
  const app = {
    DB: env.DB,
    OAUTH_KV: {
      async put(key, value) { values.set(key, value); },
      async get(key, format) { const value = values.get(key); return format === "json" && value ? JSON.parse(value) : value; },
      async delete(key) { values.delete(key); },
    },
  };
  const task = (await saveTask(app, { title: "Do not delete yet" })).task;
  const pending = await prepareDelete(app, "task", task.id);
  expect(pending.preview.label).toBe("Do not delete yet");
  await expect(confirmDelete(app, pending.confirmationId, false)).rejects.toThrow(/not approved/);
  await saveTask(app, { id: task.id, title: "Changed since preview" });
  await expect(confirmDelete(app, pending.confirmationId, true)).rejects.toThrow(/changed/);
  expect((await listTasks(app)).items).toHaveLength(1);
  const refreshed = await prepareDelete(app, "task", task.id);
  expect(await confirmDelete(app, refreshed.confirmationId, true)).toEqual({ type: "task", id: task.id, deleted: true });
  expect((await listTasks(app)).items).toHaveLength(0);
  await expect(confirmDelete(app, refreshed.confirmationId, true)).rejects.toThrow(/expired/);
});

it("blocks completion changes and Notes at the record adapter, even outside tool schemas", async () => {
  const store = createMcpStore(env.DB);
  const taskId = crypto.randomUUID();
  await store.put("task", taskId, { title: "Safe", completedAt: null });
  await expect(store.put("task", taskId, { title: "Unsafe", completedAt: Date.now() })).rejects.toThrow(/check off/);
  const reminderId = crypto.randomUUID();
  await store.put("reminder", reminderId, { title: "Safe", completedAt: null });
  await expect(store.put("reminder", reminderId, { title: "Unsafe", completedAt: Date.now() })).rejects.toThrow(/check off/);
  const wishId = crypto.randomUUID();
  await store.put("wishlist_item", wishId, { name: "Safe", purchased: false });
  await expect(store.put("wishlist_item", wishId, { name: "Unsafe", purchased: true })).rejects.toThrow(/purchased/);
  await expect(store.put("habit_entry", "entry:x:2026-09-22", { value: 1 })).rejects.toThrow(/cannot edit/);
  await expect(store.put("note", crypto.randomUUID(), { text: "private" })).rejects.toThrow(/cannot edit/);
  await expect(store.list("note")).rejects.toThrow(/unavailable/);
  expect(EXTRA_TOOL_NAMES.some((name) => /notes|complete|check|purchased|toggle/.test(name))).toBe(false);
  expect((await store.get(taskId)).body.title).toBe("Safe");
});

it("creates receive-only Temp Mail addresses, reads plain text, and edits read state", async () => {
  const app = connectorEnv();
  const address = (await saveTempmailAddress(app, { localPart: "mcp-test", title: "Testing" })).address;
  expect(address.email).toBe("mcp-test@374585.xyz");
  expect((await listTempmailAddresses(app)).addresses).toEqual([expect.objectContaining({ id: address.id })]);
  const messageId = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO tm_messages (id, address_id, from_addr, from_name, to_addr, subject, text_body, html_body, snippet, attachments_json, size_bytes, ingest_signature, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(messageId, address.id, "a@example.com", "A", address.email, "Hello", "Plain text", "<script>secret</script>", "Plain text", null, 10, "mcp-test-message", 100).run();
  expect((await listTempmailMessages(app, { addressId: address.id })).messages).toHaveLength(1);
  const result = await readTempmailMessage(app, messageId);
  expect(result.message.text).toBe("Plain text");
  expect(JSON.stringify(result)).not.toContain("<script>");
  await setTempmailRead(app, messageId, true);
  expect((await readTempmailMessage(app, messageId)).message.read).toBe(true);
});
