// A "multi" habit is one habit made of several counts ("50 3x3 solves and 6
// 4x4 solves"). It is done for the day when every part reaches its goal.
//
// The day's entry keeps one number per part in `counts`, and always carries
// value 0/1 plus the metTarget stamp, so a client that predates multi habits
// still reads the day correctly and shows a plain checkbox.
import { isComplete } from "./streak.js";

export const MAX_PARTS = 12;

const whole = (value) => Math.max(0, Math.trunc(Number(value)) || 0);

export function cleanParts(parts) {
  return (Array.isArray(parts) ? parts : [])
    .map((part) => ({
      id: part.id || crypto.randomUUID(),
      name: String(part.name ?? "").trim(),
      target: Math.max(1, whole(part.target)),
    }))
    .filter((part) => part.name)
    .slice(0, MAX_PARTS);
}

// { partId: count } for one day. A finished entry with no counts was ticked
// as a whole (an older client), so every part reads as full.
export function partCounts(habit, entry) {
  const full = !entry?.counts && isComplete(habit, entry);
  return Object.fromEntries((habit.parts || []).map((part) =>
    [part.id, full ? part.target : whole(entry?.counts?.[part.id])]));
}

export function partsEntry(parts, counts) {
  const done = parts.length > 0 && parts.every((part) => whole(counts[part.id]) >= part.target);
  return {
    value: done ? 1 : 0,
    metTarget: done,
    counts: Object.fromEntries(parts.map((part) => [part.id, whole(counts[part.id])])),
  };
}
