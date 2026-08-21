// The repeat controls now live in one module that both forms build from.
// Phase 1.1's invariant -- populate an existing rule, submit with no edits,
// get the identical rule back -- has to hold for BOTH forms now, which is the
// whole reason for the extraction: the event form used to offer four of the
// six kinds, so editing an event that repeated on specific weekdays silently
// dropped its rule on save.
import { describe, it, expect } from "vitest";
import {
  REPEAT_KINDS, repeatFormValues, repeatFromFormValues,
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
