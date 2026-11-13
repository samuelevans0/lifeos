// The Today view's geometry, and nothing else. Pure: no DOM, no clock, no
// network -- the same split every other core/ module uses, so the one
// genuinely fiddly computation here (which events share a row on screen, and
// how wide each one gets) is testable without a browser.
//
// Consumes rows exactly as buildAgendaIndex produces them (client/core/
// expand.js), so the timeline cannot disagree with the month grid, the agenda
// or the dashboard card about what is on a day.

const DAY_MINUTES = 24 * 60;

// A five-minute meeting still has to be tappable. Height is a display
// concern, so it is clamped here rather than in CSS, where the block's real
// duration would already have been lost by the time anyone could ask for it.
export const MIN_BLOCK_MINUTES = 30;

// 07:00-22:00. What an empty day looks like: still a day, not a sliver.
export const DEFAULT_RANGE = { startMinutes: 420, endMinutes: 1320 };

// How much air to leave around an event that falls outside the default
// window, so a 06:00 start is not flush against the top edge.
const PAD_MINUTES = 60;

function toMinutes(time) {
  if (typeof time !== "string" || time.length < 5) return null;
  const h = Number(time.slice(0, 2));
  const m = Number(time.slice(3, 5));
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

// Assigns each block a column index and tells every block in a cluster how
// many columns that cluster is wide.
//
// Clusters are built on the span a block actually OCCUPIES ON SCREEN (start
// through start + heightMinutes), not on its nominal end time. Two five-minute
// meetings ten minutes apart do not overlap by the data, but both are drawn
// MIN_BLOCK_MINUTES tall, so they do overlap on screen -- clustering on the
// nominal end would draw them on top of each other, which is the exact failure
// this function exists to prevent.
function assignColumns(blocks) {
  let cluster = [];
  let clusterEnd = -1;
  // Each column's current end, indexed by column. A block takes the
  // lowest-numbered column already free at its start, so a gap in the middle
  // of a cluster is reused instead of widening every block in it.
  let columnEnds = [];

  const flush = () => {
    if (cluster.length === 0) return;
    const columns = Math.max(...cluster.map((b) => b.column)) + 1;
    for (const block of cluster) block.columns = columns;
    cluster = [];
    clusterEnd = -1;
    columnEnds = [];
  };

  for (const block of blocks) {
    const start = block.topMinutes;
    const end = start + block.heightMinutes;

    // A block starting at or after everything so far has ended begins a new
    // cluster: nothing it could share a row with is still on screen.
    if (start >= clusterEnd) flush();

    let column = columnEnds.findIndex((freeAt) => freeAt <= start);
    if (column === -1) column = columnEnds.length;
    columnEnds[column] = end;

    block.column = column;
    cluster.push(block);
    if (end > clusterEnd) clusterEnd = end;
  }
  flush();

  return blocks;
}

export function layoutDay(rows = [], { minRange = DEFAULT_RANGE } = {}) {
  const allDay = [];
  const timed = [];

  for (const row of rows) {
    const start = row.allDay ? null : toMinutes(row.start);
    // An all-day row, an untimed task, or a row whose time is unparseable.
    // All three belong in the pinned strip: none of them has a position on a
    // clock, and none of them may be silently dropped from the day.
    if (start === null) { allDay.push(row); continue; }

    const end = toMinutes(row.end);
    const height = Math.max(
      MIN_BLOCK_MINUTES,
      end !== null && end > start ? end - start : 0,
    );
    timed.push({ row, startMinutes: start, heightMinutes: height });
  }

  // Sorted by start then title. localeCompare is deliberately avoided here for
  // the same reason expand.js avoids it: this needs to be stable and
  // predictable, not locale-sensitive.
  timed.sort((a, b) => {
    if (a.startMinutes !== b.startMinutes) return a.startMinutes - b.startMinutes;
    if (a.row.title === b.row.title) return 0;
    return a.row.title < b.row.title ? -1 : 1;
  });

  if (timed.length === 0) {
    return { blocks: [], allDay, range: { ...minRange } };
  }

  const earliest = timed[0].startMinutes;
  const latest = Math.max(...timed.map((t) => t.startMinutes + t.heightMinutes));

  // Widen to fit, never narrow. The default window is a FLOOR on how much of
  // the day is shown, not a clip on what may appear in it -- an event at 04:00
  // pulls the top of the view up to meet it rather than being cut off.
  const range = {
    startMinutes: Math.max(0, Math.min(minRange.startMinutes, earliest - PAD_MINUTES)),
    endMinutes: Math.min(DAY_MINUTES, Math.max(minRange.endMinutes, latest + PAD_MINUTES)),
  };

  const blocks = timed.map((t) => ({
    row: t.row,
    topMinutes: t.startMinutes - range.startMinutes,
    heightMinutes: t.heightMinutes,
    column: 0,
    columns: 1,
  }));

  return { blocks: assignColumns(blocks), allDay, range };
}

// How many days the desktop week view shows: today plus the next five.
// "Today on the left, the next 4-6 days to the right" -- six columns is the
// most that stays readable at 1280px once the hour gutter is taken out.
export const WEEK_DAYS = 6;

// The week view is N days sharing ONE clock. Laying each day out
// independently would give every column its own range, so 09:00 in Monday's
// column would not line up with 09:00 in Tuesday's -- which is the entire
// point of putting them side by side.
//
// So: lay out every day once to discover what the week needs, take the union,
// then lay them out again against that shared range. Two passes rather than a
// separate range-computing function, because "what range does this day need"
// is knowledge layoutDay already has and must not be reimplemented.
export function layoutWeek(days = [], { minRange = DEFAULT_RANGE } = {}) {
  const first = days.map(({ date, rows }) => ({ date, ...layoutDay(rows, { minRange }) }));

  const range = first.reduce(
    (acc, day) => ({
      startMinutes: Math.min(acc.startMinutes, day.range.startMinutes),
      endMinutes: Math.max(acc.endMinutes, day.range.endMinutes),
    }),
    { ...minRange },
  );

  const columns = days.map(({ date, rows }) => ({
    date,
    ...layoutDay(rows, { minRange: range }),
  }));

  return { columns, range };
}
