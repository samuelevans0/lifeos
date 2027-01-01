// The helper behind the To-do and Habits bar widgets on the Omarchy laptop.
// omarchy/build.mjs bundles it with the real SamuelOS models and sync engine,
// swapping IndexedDB for a JSON file (file-idb.js), so ticking a recurring
// task or a habit here does exactly what the app does.
//
//   sos.mjs login            password arrives on stdin as {"password": "..."}
//   sos.mjs todo             sync, then print the To-do card's state
//   sos.mjs todo-add TITLE | todo-done ID | todo-back ID | recurring-done ID
//   sos.mjs habits           sync, then print today's habits
//   sos.mjs habit-toggle ID | habit-set ID VALUE
//
// Every command prints one JSON object. Writes land locally first, so a
// laptop that is offline keeps working and pushes on the next sync.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadDb, saveDb } from "./file-idb.js";
import { createStore } from "../client/core/store.js";
import { createSync } from "../client/core/sync.js";
import { deriveAuthToken } from "../client/core/crypto.js";
import { createTasksModel } from "../client/core/tasks-model.js";
import { createRemindersModel } from "../client/core/reminders-model.js";
import { createHabitsModel, currentToday } from "../client/core/habits-model.js";
import { todoList, recurringList, whenLabel } from "../client/core/todo-groups.js";

const ORIGIN = process.env.SOS_ORIGIN || "https://os.374585.xyz";
const DIR = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state"), "samuelos");
const DB_FILE = path.join(DIR, "cache.json");
const SESSION_FILE = path.join(DIR, "session.json");
const LOCK = path.join(DIR, "lock");

function out(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function readSession() {
  try {
    return JSON.parse(fs.readFileSync(SESSION_FILE, "utf8"));
  } catch {
    return {};
  }
}

function writeSession(session) {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(SESSION_FILE, JSON.stringify(session), { mode: 0o600 });
  fs.chmodSync(SESSION_FILE, 0o600);
}

// The two widgets can run at the same moment, and both rewrite the cache.
// The lock file holds its owner's pid, so a helper killed mid-run (a shell
// restart does that) does not leave the widgets locked out.
function lockIsStale() {
  try {
    const pid = Number(fs.readFileSync(LOCK, "utf8"));
    if (!pid) return Date.now() - fs.statSync(LOCK).mtimeMs > 30000;
    process.kill(pid, 0);
    return false;
  } catch (err) {
    return err.code === "ESRCH";
  }
}

async function withLock(fn) {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  try { if (fs.statSync(LOCK).isDirectory()) fs.rmdirSync(LOCK); } catch {}
  for (let i = 0; ; i += 1) {
    try {
      fs.writeFileSync(LOCK, String(process.pid), { flag: "wx", mode: 0o600 });
      break;
    } catch {
      if (lockIsStale()) { try { fs.unlinkSync(LOCK); } catch {} continue; }
      if (i > 100) throw new Error("cache is busy");
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  try {
    return await fn();
  } finally {
    try { fs.unlinkSync(LOCK); } catch {}
  }
}

class SignedOut extends Error {}

function makeFetch(session) {
  return async (url, init = {}) => {
    const res = await fetch(new URL(url, ORIGIN), {
      ...init,
      headers: { ...(init.headers || {}), origin: ORIGIN, cookie: session.cookie || "" },
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 401) throw new SignedOut();
    return res;
  };
}

async function login() {
  // The widget writes one line and leaves stdin open, so stop at the newline
  // rather than waiting for end of input.
  const input = await new Promise((resolve) => {
    let buf = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      buf += chunk;
      if (buf.includes("\n")) { process.stdin.pause(); resolve(buf.split("\n")[0]); }
    });
    process.stdin.on("end", () => resolve(buf));
  });
  process.stdin.destroy();
  let password = "";
  try { password = JSON.parse(input).password || ""; } catch {}
  if (!password) return out({ ok: false, error: "Enter your LifeOS password" });

  const kdf = await (await fetch(new URL("/api/kdf", ORIGIN))).json();
  if (!kdf.kdfSalt) return out({ ok: false, error: "LifeOS isn't set up" });
  const authToken = await deriveAuthToken(password, kdf.kdfSalt, kdf.kdfIterations);
  const session = readSession();
  const deviceId = session.deviceId || crypto.randomUUID();
  const res = await fetch(new URL("/api/login", ORIGIN), {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ authToken, deviceId, deviceLabel: `Omarchy (${os.hostname()})` }),
  });
  if (res.status === 401) return out({ ok: false, error: "Wrong password" });
  if (!res.ok) return out({ ok: false, error: `Sign-in failed (${res.status})` });
  const cookie = (res.headers.get("set-cookie") || "").split(";")[0];
  writeSession({ deviceId, cookie });
  out({ ok: true });
}

// Opens the cache, runs `fn` with the models, syncs, saves. Sync failures
// still return local data, marked offline.
async function session(fn) {
  const auth = readSession();
  if (!auth.cookie) return out({ ok: true, signedIn: false });

  return withLock(async () => {
    const db = loadDb(DB_FILE);
    const store = createStore({ db, deviceId: auth.deviceId });
    const sync = createSync({ store, fetchImpl: makeFetch(auth) });
    const models = {
      tasks: createTasksModel(store),
      reminders: createRemindersModel(store),
      habits: createHabitsModel(store),
    };

    let offline = false;
    let signedIn = true;
    const trySync = async ({ pull = true } = {}) => {
      try {
        await sync.push();
        if (pull) await sync.pull();
        offline = false;
      } catch (err) {
        if (err instanceof SignedOut) signedIn = false;
        else offline = true;
      }
    };

    try {
      // Pull first, so a write starts from what the phone last saved.
      await trySync();
      const result = await fn(models);
      // Push only: the pull just ran, and the reply should not wait on a
      // second round trip for rows this change did not touch.
      if (result?.wrote) await trySync({ pull: false });
      const state = await result.view(models);
      out({ ok: true, signedIn, offline, ...state });
    } finally {
      saveDb(db);
    }
  });
}

// The To-do card's list: to-dos, then due or overdue recurring tasks.
// `later` counts the recurring tasks not due yet, which only the app shows.
async function todoView({ tasks, reminders }) {
  const today = currentToday();
  const [todos, all, rows] = await Promise.all([tasks.todos(), tasks.load(), reminders.list()]);
  const list = todoList(todos, rows, today);
  const items = list.map(({ kind, id, record }) => {
    if (kind === "task") {
      const kids = all.filter((k) => k.parentId === id);
      const done = kids.filter((k) => k.completedAt).length;
      return { kind, id, title: record.title, note: kids.length ? `${done}/${kids.length}` : "", repeats: false };
    }
    return { kind, id, title: record.title, note: whenLabel(record, today), repeats: Boolean(record.repeat) };
  });
  return { today, items, later: recurringList(rows, today).length - (list.length - todos.length) };
}

async function habitsView({ habits }) {
  const today = habits.today();
  const { overall, habits: list } = await habits.load(today);
  return {
    today,
    overall,
    habits: list.map((h) => ({
      id: h.id, name: h.name, kind: h.kind, target: h.target, unit: h.unit, step: h.step,
      done: h.done, value: h.value, streak: h.streak, frozen: h.frozen,
    })),
  };
}

const todo = (write) => session(async (m) => {
  if (write) await write(m);
  return { wrote: Boolean(write), view: todoView };
});

const habit = (write) => session(async (m) => {
  await m.habits.readDayStart();
  if (write) await write(m);
  return { wrote: Boolean(write), view: habitsView };
});

const [cmd, a, b] = process.argv.slice(2);
const commands = {
  login,
  todo: () => todo(),
  "todo-add": () => todo((m) => (String(a || "").trim() ? m.tasks.add({ title: a.trim(), todo: true }) : null)),
  "todo-done": () => todo((m) => m.tasks.complete(a, currentToday())),
  "todo-back": () => todo((m) => m.tasks.setTodo(a, false)),
  "recurring-done": () => todo((m) => m.reminders.complete(a, currentToday())),
  habits: () => habit(),
  "habit-toggle": () => habit((m) => m.habits.toggle(a, m.habits.today())),
  "habit-set": () => habit((m) => m.habits.setQuantity(a, m.habits.today(), b)),
};

const run = commands[cmd];
if (!run) {
  out({ ok: false, error: `unknown command: ${cmd || ""}` });
  process.exitCode = 2;
} else {
  run().catch((err) => {
    out({ ok: false, error: err instanceof SignedOut ? "Signed out" : String(err.message || err) });
    process.exitCode = 1;
  });
}
