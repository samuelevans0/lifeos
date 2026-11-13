// Only the two pure functions are tested here -- there is no DOM
// environment, which is this codebase's standing convention. The form itself
// is driven for real in Task 15.
import { describe, it, expect } from "vitest";
import { eventFormValues, eventFromFormValues } from "../../client/ui/event-form.js";
import { REPEAT_KINDS } from "../../client/ui/repeat-controls.js";
import { EventValidationError } from "../../client/core/events-model.js";

const base = {
  title: "Dentist", notes: "", date: "2026-08-22", endDate: null,
  start: "14:30", end: "15:15", location: "Main St", repeat: null,
};

describe("eventFormValues", () => {
  it("fills every control from an existing event", () => {
    expect(eventFormValues(base)).toMatchObject({
      title: "Dentist", date: "2026-08-22", start: "14:30", end: "15:15",
      location: "Main St", allDay: false, multiDay: false,
    });
  });

  it("reads an all-day event as all-day", () => {
    expect(eventFormValues({ ...base, start: null, end: null }).allDay).toBe(true);
  });

  it("reads a multi-day event as multi-day", () => {
    expect(eventFormValues({ ...base, endDate: "2026-08-24" })).toMatchObject({
      multiDay: true, endDate: "2026-08-24",
    });
  });

  it("does not call a one-day event multi-day just because endDate is set", () => {
    expect(eventFormValues({ ...base, endDate: "2026-08-22" }).multiDay).toBe(false);
  });

  it("gives an empty form sane defaults rather than undefined", () => {
    expect(eventFormValues({})).toMatchObject({
      title: "", start: "", end: "", location: "", allDay: true, multiDay: false,
    });
  });
});

describe("the event form's repeat kinds", () => {
  // INVERTED in Phase 4, deliberately. This suite used to assert that events
  // offered only four of the six kinds. The reasoning was sound -- shipping a
  // kind without the control it needs produces a rule with an empty weekdays
  // array, the exact shape that made a repeating task stop repeating forever
  // in Phase 1.1 -- but the fix was to build the control, not to hide the kind.
  // repeat-controls.js now builds the weekday and nth clusters for both forms.
  it("offers every kind repeat.js implements, same as tasks", () => {
    const values = REPEAT_KINDS.map((k) => k.value);
    expect(values).toContain("weekdays");
    expect(values).toContain("monthlyNth");
  });

  it("keeps the empty 'does not repeat' option first", () => {
    expect(REPEAT_KINDS[0].value).toBe("");
  });
});

describe("eventFromFormValues", () => {
  const values = (over = {}) => ({
    title: "Dentist", notes: "", date: "2026-08-22", endDate: "",
    start: "14:30", end: "15:15", location: "Main St",
    allDay: false, multiDay: false, repeatKind: "", ...over,
  });

  it("round-trips a timed event", () => {
    expect(eventFromFormValues(values())).toMatchObject({
      title: "Dentist", date: "2026-08-22", start: "14:30", end: "15:15",
    });
  });

  // The checkbox is the source of truth, not whatever is left sitting in the
  // time inputs. Without this, ticking "all day" on an event that had times
  // saves an all-day event that still carries 14:30.
  it("drops the times when all-day is ticked", () => {
    expect(eventFromFormValues(values({ allDay: true }))).toMatchObject({
      start: null, end: null,
    });
  });

  it("drops endDate when multi-day is unticked", () => {
    expect(eventFromFormValues(values({ endDate: "2026-08-24", multiDay: false })).endDate)
      .toBeNull();
  });

  it("keeps endDate when multi-day is ticked", () => {
    expect(eventFromFormValues(values({ endDate: "2026-08-24", multiDay: true })).endDate)
      .toBe("2026-08-24");
  });

  it("throws before any side effect for an end before a start", () => {
    expect(() => eventFromFormValues(values({ start: "15:00", end: "14:00" })))
      .toThrow(EventValidationError);
  });

  it("throws for a repeating multi-day event", () => {
    expect(() => eventFromFormValues(values({
      multiDay: true, endDate: "2026-08-24", repeatKind: "days", n: 1,
    }))).toThrow(EventValidationError);
  });

  // repeatFromFormValues throws its own RepeatValidationError for this, which
  // the form would not otherwise catch. Translated so the submit handler has
  // exactly one error type to handle.
  it("reports a weekdays rule with nothing checked as an event error", () => {
    expect(() => eventFromFormValues(values({ repeatKind: "weekdays", weekdays: [] })))
      .toThrow(EventValidationError);
  });

  it("carries the repeat interval through", () => {
    expect(eventFromFormValues(values({ repeatKind: "weeks", n: 2 })).repeat)
      .toMatchObject({ kind: "weeks", n: 2 });
  });

  // An event is never "completed", so there is no completion to anchor to.
  it("always anchors a repeat to the date, never to completion", () => {
    expect(eventFromFormValues(values({ repeatKind: "days", n: 3, anchor: "completion" })).repeat.anchor)
      .toBe("date");
  });

  it("trims the title", () => {
    expect(eventFromFormValues(values({ title: "  Dentist  " })).title).toBe("Dentist");
  });
});
