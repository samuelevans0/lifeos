// Learn's progress, notes and rewards. DOM-free, so every rule here is covered
// by tests/client/learn-model.test.js.
//
// One record per lesson, per note and per course, with ids built from the
// course and lesson ids. Two devices finishing different lessons therefore
// never overwrite each other, and a note and its lesson's tick are separate
// edits.
import { PATHS } from "./learn-courses.js";

export const LESSON_TYPE = "learn_lesson";
export const NOTE_TYPE = "learn_note";
export const COURSE_TYPE = "learn_course";
export const MAX_LEVEL = 3;

export const COURSES = PATHS.flatMap((path) => path.courses);
const courseById = new Map(COURSES.map((course) => [course.id, course]));

export const lessonKey = (courseId, lessonId) => `${courseId}:${lessonId}`;
const lessonRecord = (courseId, lessonId) => `learn:${lessonKey(courseId, lessonId)}`;
const noteRecord = (courseId, lessonId) => `learn-note:${lessonKey(courseId, lessonId)}`;
const courseRecord = (courseId) => `learn-course:${courseId}`;

export const pathOf = (courseId) => PATHS.find((path) => path.courses.some((course) => course.id === courseId));

// Everything after "#/learn". An address that names nothing real falls back to
// the nearest screen that exists, so an old link never opens a blank panel.
export function parseLearnRoute(hash, lastPath) {
  const [first, second] = String(hash).replace(/^#\/learn\/?/, "").split("/");
  const home = { view: "trail", path: PATHS.find((path) => path.id === lastPath) || PATHS[0] };
  if (!first) return home;
  if (first === "trophies") return { view: "trophies" };
  const path = PATHS.find((p) => p.id === first);
  if (path) return { view: "trail", path };
  const course = courseById.get(first);
  if (!course) return home;
  const own = pathOf(course.id);
  const lesson = course.lessons.find((l) => l.id === second);
  if (lesson) return { view: "lesson", path: own, course, lesson };
  if (!second && course.steps.length) return { view: "start", path: own, course };
  return { view: "trail", path: own };
}

// A note is a flat list of bullets, each with an indent level. Blank bullets
// at the end are typing leftovers; a level can only be one deeper than the
// bullet above it, or the outline would have a hole in it.
export function cleanBullets(items) {
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    const text = String(item?.text ?? "").replace(/\s*\n\s*/g, " ");
    const level = Math.trunc(Number(item?.level)) || 0;
    const deepest = out.length ? Math.min(out.at(-1).level + 1, MAX_LEVEL) : 0;
    out.push({ text, level: Math.max(0, Math.min(level, deepest)) });
  }
  while (out.length && !out.at(-1).text.trim()) out.pop();
  return out;
}

// Pasted lines become bullets. Leading spaces or tabs become the indent, and a
// bullet mark that came with the text is dropped.
export function bulletsFromText(text, level = 0) {
  return String(text).split(/\r?\n/).filter((line) => line.trim()).map((line) => {
    const [, space, rest] = line.match(/^(\s*)(.*)$/);
    const depth = Math.floor(space.replace(/\t/g, "  ").length / 2);
    return { text: rest.replace(/^(?:[-*•◦‣]\s+)/, "").trimEnd(), level: Math.min(level + depth, MAX_LEVEL) };
  });
}

export const bulletsToText = (items) => cleanBullets(items).map((i) => `${"  ".repeat(i.level)}- ${i.text}`).join("\n");

export function createLearnModel(store, now = () => Date.now()) {
  return {
    async progress() {
      const [lessons, courses, notes] = await Promise.all([
        store.list(LESSON_TYPE), store.list(COURSE_TYPE), store.list(NOTE_TYPE),
      ]);
      // Each prerequisite syncs independently so two devices can check different steps.
      const states = new Map();
      for (const row of courses) {
        const [, id, step] = row.id.split(":");
        const state = states.get(id) || { steps: {} };
        if (step) state.steps[step] = row.body.doneAt;
        else Object.assign(state, { earnedAt: row.body.earnedAt, url: row.body.url });
        states.set(id, state);
      }
      return {
        done: new Map(lessons.filter((r) => r.body?.doneAt).map((r) => [r.id.slice("learn:".length), r.body.doneAt])),
        courses: states,
        notes: notes.filter((r) => r.body?.items?.length).length,
      };
    },

    async setDone(courseId, lessonId, done) {
      const id = lessonRecord(courseId, lessonId);
      if (done) await store.put(LESSON_TYPE, id, { doneAt: now() });
      else if (await store.get(id)) await store.remove(id);
    },

    async setStep(courseId, stepId, done) {
      const id = courseRecord(courseId) + ":" + stepId;
      if (done) await store.put(COURSE_TYPE, id, { doneAt: now() });
      else if (await store.get(id)) await store.remove(id);
    },

    async setEarned(courseId, earned, url = "") {
      const body = (await store.get(courseRecord(courseId)))?.body || {};
      await store.put(COURSE_TYPE, courseRecord(courseId), { ...body, earnedAt: earned ? body.earnedAt || now() : null, url: earned ? url : "" });
    },

    async note(courseId, lessonId) {
      return cleanBullets((await store.get(noteRecord(courseId, lessonId)))?.body?.items);
    },

    async saveNote(courseId, lessonId, items, retry = false) {
      const id = noteRecord(courseId, lessonId);
      const clean = cleanBullets(items);
      const stored = await store.get(id);
      if (!clean.length) {
        if (stored || retry) await store.remove(id);
        return;
      }
      await store.put(NOTE_TYPE, id, { items: clean });
    },
  };
}

export function isOpen(course, progress) {
  const ticked = progress.courses.get(course.id)?.steps || {};
  return course.steps.every((step) => step.optional || ticked[step.id]);
}

export const earnedAt = (course, progress) => progress.courses.get(course.id)?.earnedAt || null;
export const isDone = (course, lesson, progress) => progress.done.has(lessonKey(course.id, lesson.id));
export const doneCount = (course, progress) => course.lessons.filter((l) => isDone(course, l, progress)).length;
export const isFinished = (course, progress) => doneCount(course, progress) === course.lessons.length;

// Where "Continue" goes. Courses are never locked in order, so the one worked
// on last wins; before any work it is the first unfinished one. Within a
// course it is the first lesson not ticked. Null once the path is finished.
export function nextUp(path, progress) {
  let course = null;
  let latest = 0;
  for (const c of path.courses) {
    if (isFinished(c, progress)) continue;
    course ||= c;
    const steps = Object.values(progress.courses.get(c.id)?.steps || {});
    const last = Math.max(0, ...steps, ...c.lessons.map((l) => progress.done.get(lessonKey(c.id, l.id)) || 0));
    if (last > latest) { latest = last; course = c; }
  }
  if (!course) return null;
  if (!isOpen(course, progress)) return { course, lesson: null };
  return { course, lesson: course.lessons.find((l) => !isDone(course, l, progress)) };
}

// The stop after this one, crossing into the next course at the end of one.
export function lessonAfter(path, course, lesson) {
  const next = course.lessons[course.lessons.indexOf(lesson) + 1];
  if (next) return { course, lesson: next };
  const following = path.courses[path.courses.indexOf(course) + 1];
  return following ? { course: following, lesson: following.steps.length ? null : following.lessons[0] } : null;
}

const LESSON_GOALS = [[1, "First lesson"], [10, "10 lessons"], [50, "50 lessons"], [100, "100 lessons"], [250, "250 lessons"]];

// Worked out from progress every time, never stored, so they can't disagree
// with it after a sync or an undo.
export function achievements(progress) {
  const finished = COURSES.filter((c) => isFinished(c, progress));
  const labs = COURSES.some((c) => c.lessons.some((l) => l.kind === "lab" && isDone(c, l, progress)));
  const cs50 = courseById.get("cs50x");
  const project = cs50.lessons.find((l) => l.kind === "project");
  return [
    ...LESSON_GOALS.map(([goal, title]) => ({
      id: `lessons-${goal}`, icon: "check", title, text: goal === 1 ? "Finish any lesson" : `Finish ${goal} lessons`, got: progress.done.size >= goal,
    })),
    { id: "note", icon: "pen", title: "Note taker", text: "Write a note on a lesson", got: progress.notes > 0 },
    { id: "lab", icon: "lab", title: "Hands on", text: "Finish a lab", got: labs },
    { id: "course-1", icon: "learn", title: "First course", text: "Finish every lesson in a course", got: finished.length >= 1 },
    { id: "course-5", icon: "learn", title: "Five courses", text: "Finish five courses", got: finished.length >= 5 },
    { id: "earned", icon: "trophy", title: "On paper", text: "Earn a certificate or badge", got: COURSES.some((c) => earnedAt(c, progress)) },
    { id: "cs50-project", icon: "star", title: "This was CS50", text: "Finish the CS50x final project", got: isDone(cs50, project, progress) },
    ...PATHS.map((path) => ({
      id: `path-${path.id}`, icon: "star", title: `${path.title} path`, text: `Finish the whole ${path.title} path`, got: path.courses.every((c) => isFinished(c, progress)),
    })),
  ];
}
