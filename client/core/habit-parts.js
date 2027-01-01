// A "multi" habit is one habit made of several counts ("50 3x3 solves and 6
// 4x4 solves"). It is done for the day when every part reaches its goal.
//
// The day's entry keeps one number per part in `counts`, and always carries
// value 0/1 plus the metTarget stamp, so a client that predates multi habits
// still reads the day correctly and shows a plain checkbox.
import { isComplete } from "./streak.js";

export const MAX_PARTS = 12;

const whole = (value) => Math.max(0, Math.trunc(Number(value)) || 0);

// A count may be a fraction (half a litre). Two decimals also keeps 0.1 + 0.2
// from being logged as 0.30000000000000004.
export const amount = (value) => {
  const rounded = Math.round(Number(value) * 100) / 100;
  return Number.isFinite(rounded) ? Math.max(0, rounded) : 0;
};

// How much one press of + or - moves a count. Blank or nonsense means 1.
export const cleanStep = (value) => amount(value) || 1;

export function cleanParts(parts) {
  return (Array.isArray(parts) ? parts : [])
    .map((part) => ({
      id: part.id || crypto.randomUUID(),
      name: String(part.name ?? "").trim(),
      target: Math.max(1, whole(part.target)),
      step: cleanStep(part.step),
    }))
    .filter((part) => part.name)
    .slice(0, MAX_PARTS);
}

// { partId: count } for one day. A finished entry with no counts was ticked
// as a whole (an older client), so every part reads as full.
export function partCounts(habit, entry) {
  const full = !entry?.counts && isComplete(habit, entry);
  return Object.fromEntries((habit.parts || []).map((part) =>
    [part.id, full ? part.target : amount(entry?.counts?.[part.id])]));
}

export function partsEntry(parts, counts) {
  const done = parts.length > 0 && parts.every((part) => amount(counts[part.id]) >= part.target);
  return {
    value: done ? 1 : 0,
    metTarget: done,
    counts: Object.fromEntries(parts.map((part) => [part.id, amount(counts[part.id])])),
  };
}
