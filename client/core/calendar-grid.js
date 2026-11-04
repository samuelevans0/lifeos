// The month grid, and nothing else. Six rows always: a month that fits in
// five would make the agenda underneath jump up and down as you page through
// the year, and a calendar whose furniture moves while you read it is worse
// than one with a blank row.
//
// No Date objects here either -- civil.js does the arithmetic, this file
// only decides the shape.

import { addDays, weekdayOf } from "./civil.js";

// civil.js returns 0 = Sunday. The week starts Monday everywhere in this app.
function mondayIndex(iso) {
  return (weekdayOf(iso) + 6) % 7;
}

export function monthGrid(year, month) {
  const first = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
  const start = addDays(first, -mondayIndex(first));
  const weeks = [];
  for (let w = 0; w < 6; w += 1) {
    const week = [];
    for (let d = 0; d < 7; d += 1) week.push(addDays(start, w * 7 + d));
    weeks.push(week);
  }
  return weeks;
}
