import { describe, expect, it } from "vitest";
import { openDb } from "../../client/core/idb.js";
import { PATHS } from "../../client/core/learn-courses.js";
import {
  achievements, bulletsFromText, bulletsToText, cleanBullets, COURSES,
  COURSE_TYPE, createLearnModel, doneCount, earnedAt, isDone, isFinished,
  isOpen, lessonAfter, LESSON_TYPE, nextUp, NOTE_TYPE, parseLearnRoute,
  pathOf,
} from "../../client/core/learn-model.js";
import { createStore } from "../../client/core/store.js";
import { exportBackup, importBackup, parseBackup } from "../../client/ui/backup.js";
import { validateRow } from "../../src/db/records.js";

const coding = PATHS.find((path) => path.id === "coding");
const firstCourse = coding.courses[0];
const [firstLesson, secondLesson] = firstCourse.lessons;

let dbCounter = 0;
async function freshLearn(deviceId = "device-a") {
  let time = 1_700_000_000_000;
  const now = () => ++time;
  const db = await openDb(`learn-model-test-${dbCounter++}`);
  const store = createStore({ db, deviceId, now });
  return { store, model: createLearnModel(store, now) };
}

describe("Learn catalog and navigation", () => {
  it("has unique URL-safe IDs at each catalog level", () => {
    function expectValidIds(items) {
      const ids = items.map((item) => item.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    }

    expectValidIds(PATHS);
    expectValidIds(COURSES);
    for (const path of PATHS) {
      expect(path.courses.length).toBeGreaterThan(0);
      for (const course of path.courses) {
        expect(pathOf(course.id)).toBe(path);
        expect(course.lessons.length).toBeGreaterThan(0);
        expectValidIds(course.steps);
        expectValidIds(course.lessons);
      }
    }
  });

  it("resolves trails, setup, lessons and trophies and gives stale routes a fallback", () => {
    const ai = PATHS.find((path) => path.id === "ai");
    const courseRoute = `#/learn/${firstCourse.id}`;

    expect(parseLearnRoute("#/learn", ai.id)).toEqual({ view: "trail", path: ai });
    expect(parseLearnRoute("#/learn/coding", ai.id)).toEqual({ view: "trail", path: coding });
    expect(parseLearnRoute(courseRoute)).toEqual({ view: "start", path: coding, course: firstCourse });
    expect(parseLearnRoute(`${courseRoute}/${firstLesson.id}`)).toEqual({
      view: "lesson", path: coding, course: firstCourse, lesson: firstLesson,
    });
    expect(parseLearnRoute("#/learn/trophies")).toEqual({ view: "trophies" });
    expect(parseLearnRoute(`${courseRoute}/old-lesson`, ai.id)).toEqual({ view: "trail", path: coding });
    expect(parseLearnRoute("#/learn/old-course", ai.id)).toEqual({ view: "trail", path: ai });
    expect(parseLearnRoute("#/learn", "old-path")).toEqual({ view: "trail", path: PATHS[0] });
  });

  it("resumes the most recently worked course, then advances across course boundaries", async () => {
    const { model } = await freshLearn();
    expect(nextUp(coding, await model.progress())).toEqual({ course: firstCourse, lesson: null });

    const other = coding.courses.find((course) => !course.steps.length);
    await model.setDone(other.id, other.lessons[0].id, true);
    expect(nextUp(coding, await model.progress())).toEqual({ course: other, lesson: other.lessons[1] });

    for (const step of firstCourse.steps) await model.setStep(firstCourse.id, step.id, true);
    await model.setDone(firstCourse.id, firstLesson.id, true);
    expect(nextUp(coding, await model.progress())).toEqual({ course: firstCourse, lesson: secondLesson });
    expect(lessonAfter(coding, firstCourse, firstLesson)).toEqual({ course: firstCourse, lesson: secondLesson });
    expect(lessonAfter(coding, firstCourse, firstCourse.lessons.at(-1))).toEqual({
      course: coding.courses[1], lesson: null,
    });

    for (const course of coding.courses) {
      for (const lesson of course.lessons) await model.setDone(course.id, lesson.id, true);
    }
    const last = coding.courses.at(-1);
    expect(lessonAfter(coding, last, last.lessons.at(-1))).toBeNull();
    expect(nextUp(coding, await model.progress())).toBeNull();
  });
});

describe("Learn progress and notes", () => {
  it("opens lessons after required steps and preserves steps when changing a reward", async () => {
    const { model } = await freshLearn();
    const course = COURSES.find((item) => item.id === "github-foundations");
    const [firstRequired, secondRequired] = course.steps.filter((step) => !step.optional);
    const optional = course.steps.find((step) => step.optional);

    expect(isOpen(course, await model.progress())).toBe(false);
    await model.setStep(course.id, firstRequired.id, true);
    expect(isOpen(course, await model.progress())).toBe(false);
    await model.setStep(course.id, secondRequired.id, true);
    await model.setEarned(course.id, true);

    let progress = await model.progress();
    expect(isOpen(course, progress)).toBe(true);
    expect(progress.courses.get(course.id).steps[optional.id]).toBeUndefined();
    expect(earnedAt(course, progress)).toBeGreaterThan(0);

    await model.setStep(course.id, firstRequired.id, false);
    progress = await model.progress();
    expect(isOpen(course, progress)).toBe(false);
    expect(earnedAt(course, progress)).toBeGreaterThan(0);
    await model.setEarned(course.id, false);
    expect(earnedAt(course, await model.progress())).toBeNull();
  });

  it("normalizes outline indentation and strips trailing empty bullets", () => {
    const pasted = "- Read the guide\r\n\t• Try the example\r\n      * Write down what changed\r\n";
    const bullets = cleanBullets([
      ...bulletsFromText(pasted),
      { text: "Write\n a summary", level: 9 },
      { text: " ", level: 3 },
    ]);
    expect(bullets).toEqual([
      { text: "Read the guide", level: 0 },
      { text: "Try the example", level: 1 },
      { text: "Write down what changed", level: 2 },
      { text: "Write a summary", level: 3 },
    ]);
    expect(cleanBullets(bulletsFromText(bulletsToText(bullets)))).toEqual(bullets);
  });

  it("derives achievements from saved state and undoes lesson and note independently", async () => {
    const { model, store } = await freshLearn();
    for (const lesson of firstCourse.lessons) await model.setDone(firstCourse.id, lesson.id, true);
    const items = [{ text: "Try this again", level: 0 }];
    await model.saveNote(firstCourse.id, firstLesson.id, items);

    let progress = await model.progress();
    expect(doneCount(firstCourse, progress)).toBe(firstCourse.lessons.length);
    expect(isFinished(firstCourse, progress)).toBe(true);
    expect(progress.notes).toBe(1);
    expect(achievements(progress).filter((award) => award.got).map((award) => award.id)).toEqual([
      "lessons-1", "note", "lab", "course-1",
    ]);

    await model.setDone(firstCourse.id, firstLesson.id, false);
    expect(await model.note(firstCourse.id, firstLesson.id)).toEqual(items);
    await model.saveNote(firstCourse.id, firstLesson.id, [{ text: "", level: 0 }]);
    progress = await model.progress();
    expect(isDone(firstCourse, firstLesson, progress)).toBe(false);
    expect(isDone(firstCourse, secondLesson, progress)).toBe(true);
    expect(isFinished(firstCourse, progress)).toBe(false);
    expect(progress.notes).toBe(0);
    expect((await store.outbox()).filter((row) => row.deleted).map((row) => row.type).sort()).toEqual([
      LESSON_TYPE, NOTE_TYPE,
    ]);
  });

  it("restores lessons, notes and course state and accepts their wire records in sync", async () => {
    const { model, store } = await freshLearn();
    const otherDevice = await freshLearn("device-b");
    const items = [{ text: "Restore this note", level: 0 }];
    const rewardUrl = "https://example.test/learning/credential";
    await Promise.all(firstCourse.steps.map(step => model.setStep(firstCourse.id, step.id, true)));
    expect(isOpen(firstCourse, await model.progress())).toBe(true);
    await model.setEarned(firstCourse.id, true, rewardUrl);
    await model.setDone(firstCourse.id, firstLesson.id, true);
    await model.saveNote(firstCourse.id, firstLesson.id, items);
    const progress = await model.progress();

    const backup = parseBackup(await exportBackup(store));
    expect(backup.records.map((record) => record.type).sort()).toEqual([COURSE_TYPE, COURSE_TYPE, COURSE_TYPE, LESSON_TYPE, NOTE_TYPE]);
    expect(backup.records.find((record) => record.type === COURSE_TYPE && record.body.earnedAt).body.url).toBe(rewardUrl);
    await importBackup(otherDevice.store, backup, { mode: "replace" });
    expect(await otherDevice.model.progress()).toEqual(progress);
    expect(await otherDevice.model.note(firstCourse.id, firstLesson.id)).toEqual(items);

    const wire = await store.outbox();
    expect(wire).toHaveLength(5);
    for (const row of wire) expect(validateRow(row)).toBe(true);
    const synced = await freshLearn("device-c");
    await synced.model.setDone(firstCourse.id, secondLesson.id, true);
    expect(await synced.store.applyRemote(wire)).toBe(5);
    const syncedProgress = await synced.model.progress();
    expect(syncedProgress.courses).toEqual(progress.courses);
    expect(isDone(firstCourse, firstLesson, syncedProgress)).toBe(true);
    expect(isDone(firstCourse, secondLesson, syncedProgress)).toBe(true);
    expect(await synced.model.note(firstCourse.id, firstLesson.id)).toEqual(items);
  });
});
