// The repeat controls now live in one module that both forms build from.
// Phase 1.1's invariant -- populate an existing rule, submit with no edits,
// get the identical rule back -- has to hold for BOTH forms now, which is the
// whole reason for the extraction: the event form used to offer four of the
// six kinds, so editing an event that repeated on specific weekdays silently
// dropped its rule on save.
import { describe, it, expect } from "vitest";
import {
  REPEAT_KINDS, repeatFormValues, repeatFromFormValues,
  describeRepeat,
} from "../../client/ui/repeat-controls.js";
import { eventFormValues, eventFromFormValues } from "../../client/ui/event-form.js";

const rules = [
  { kind: "days", n: 3, anchor: "date" },
  { kind: "weeks", n: 2, anchor: "date" },
  { kind: "weekdays", weekdays: [1, 3], anchor: "date" },
  { kind: "weekdays", weekdays: [1], anchor: "date" },
  { kind: "monthlyDate", n: 1, anchor: "date" },
  { kind: "monthlyNth", n: 1, nth: 2, weekdays: [4], anchor: "date" },
  { kind: "yearly", n: 1, anchor: "date" },
];

describe("repeat controls", () => {
  it("offers every kind repeat.js implements", () => {
    const values = REPEAT_KINDS.map((k) => k.value).filter(Boolean);
    expect(values).toEqual(["days", "weekdays", "weeks", "monthlyDate", "monthlyNth", "yearly"]);
  });

  it.each(rules)("round-trips %o through the pure pair", (rule) => {
    const values = repeatFormValues(rule);
    expect(repeatFromFormValues({ ...values })).toEqual(rule);
  });

  it("still refuses a weekdays rule with nothing ticked", () => {
    expect(() => repeatFromFormValues({ kind: "weekdays", weekdays: [] }))
      .toThrow(/at least one day/i);
  });
});

describe("the event form's repeat rules", () => {
  it("round-trips a weekdays rule, which it used to drop entirely", () => {
    const event = {
      title: "Cubing club", date: "2026-08-24", start: "18:00", end: "20:00",
      repeat: { kind: "weekdays", weekdays: [1, 3], anchor: "date" },
    };
    const values = eventFormValues(event);
    const back = eventFromFormValues({ ...values, repeatKind: values.kind });
    expect(back.repeat).toEqual({ kind: "weekdays", weekdays: [1, 3], anchor: "date" });
  });

  it("round-trips a monthlyNth rule", () => {
    const event = {
      title: "Board meeting", date: "2026-09-10", start: "19:00",
      repeat: { kind: "monthlyNth", n: 1, nth: 2, weekdays: [4], anchor: "date" },
    };
    const values = eventFormValues(event);
    const back = eventFromFormValues({ ...values, repeatKind: values.kind });
    expect(back.repeat).toEqual({ kind: "monthlyNth", n: 1, nth: 2, weekdays: [4], anchor: "date" });
  });

  it("forces the date anchor -- an event is never 'completed'", () => {
    const back = eventFromFormValues({
      title: "x", date: "2026-08-24", start: "18:00",
      repeatKind: "weekdays", weekdays: [2], anchor: "completion",
    });
    expect(back.repeat.anchor).toBe("date");
  });

  it("reports an empty weekday selection as an event error, not a repeat one", () => {
    // eventFromFormValues translates RepeatValidationError into
    // EventValidationError so the submit handler has exactly one type to catch.
    expect(() => eventFromFormValues({
      title: "x", date: "2026-08-24", start: "18:00",
      repeatKind: "weekdays", weekdays: [],
    })).toThrow(/at least one day/i);
  });
});

// The nth-weekday rule has worked since Phase 1.1 and the owner still reported
// it as missing -- because the option read "Monthly (nth weekday)" next to two
// dropdowns labelled "Occurrence" and "Weekday", which is jargon you have to
// decode before you can tell whether it does what you want.
//
// describeRepeat is the fix: the form says, in words, what the rule it is
// about to save actually means.
describe("describeRepeat", () => {
  const cases = [
    [{ kind: "days", n: 1 }, "Every day"],
    [{ kind: "days", n: 3 }, "Every 3 days"],
    [{ kind: "weeks", n: 1 }, "Every week"],
    [{ kind: "weeks", n: 2 }, "Every 2 weeks"],
    [{ kind: "weekdays", weekdays: [1] }, "Every Monday"],
    [{ kind: "weekdays", weekdays: [1, 3] }, "Every Monday and Wednesday"],
    [{ kind: "weekdays", weekdays: [1, 3, 5] }, "Every Monday, Wednesday and Friday"],
    [{ kind: "weekdays", weekdays: [0, 1, 2, 3, 4, 5, 6] }, "Every day of the week"],
    [{ kind: "weekdays", weekdays: [1, 2, 3, 4, 5] }, "Every weekday"],
    [{ kind: "weekdays", weekdays: [0, 6] }, "Every weekend"],
    [{ kind: "monthlyDate", n: 1 }, "Every month on the same date"],
    [{ kind: "monthlyDate", n: 2 }, "Every 2 months on the same date"],
    [{ kind: "monthlyNth", n: 1, nth: 2, weekdays: [1] }, "The 2nd Monday of every month"],
    [{ kind: "monthlyNth", n: 1, nth: 1, weekdays: [3] }, "The 1st Wednesday of every month"],
    [{ kind: "monthlyNth", n: 3, nth: 1, weekdays: [3] }, "The 1st Wednesday of every 3 months"],
    [{ kind: "monthlyNth", n: 1, nth: 5, weekdays: [5] }, "The 5th Friday of every month"],
    [{ kind: "yearly", n: 1 }, "Every year"],
    [{ kind: "yearly", n: 2 }, "Every 2 years"],
  ];

  it.each(cases)("describes %o as %s", (rule, expected) => {
    expect(describeRepeat(rule)).toBe(expected);
  });

  it("says nothing for no rule at all", () => {
    expect(describeRepeat(null)).toBe("");
    expect(describeRepeat(undefined)).toBe("");
  });

  it("says nothing rather than guessing for an unrecognised kind", () => {
    expect(describeRepeat({ kind: "fortnightly", n: 1 })).toBe("");
  });

  it("does not claim a weekdays rule with nothing picked repeats", () => {
    // That shape makes a task stop repeating forever -- the form must not
    // print a confident sentence about it while the guard is about to refuse.
    expect(describeRepeat({ kind: "weekdays", weekdays: [] })).toBe("");
  });
});
