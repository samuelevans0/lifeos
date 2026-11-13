// The repeat rule's controls and its serialisation, in one place because two
// forms need them. Extracted from task-form.js in Phase 4, verbatim -- every
// comment below records a Phase 1.1 review finding and none of them may be
// lost in the move.
//
// Before this extraction the event form offered FOUR of the six kinds, with a
// comment explaining why: "specific weekdays" and "the nth weekday of the
// month" each need their own control cluster, and shipping a kind without its
// control is how you get a rule with an empty weekdays array -- the exact
// shape that made a repeating task stop repeating forever. That reasoning was
// right; the answer was to build the cluster once rather than to hide the
// kinds, which is what this file is.

import { RepeatValidationError } from "../core/tasks-model.js";

const WEEKDAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const NTH_LABELS = ["1st", "2nd", "3rd", "4th", "5th"];

// Order matches spec 3.3's vocabulary list verbatim: "every N days,
// specific weekdays, every N weeks, monthly on a date, monthly on the nth
// weekday, yearly." All six must be reachable from this picker --
// repeat.js implements all six, including the two-fix-round monthlyNth
// search, and none of that may be silently unreachable from the product.
// (Review finding: this list previously had only four -- weekdays and
// monthlyNth were missing, which also meant editing an existing task of
// either kind silently dropped its repeat rule on save, since the picker had
// no matching <option> to select.)
export const REPEAT_KINDS = [
  { value: "", label: "Does not repeat" },
  { value: "days", label: "Every N days" },
  { value: "weekdays", label: "On chosen weekdays" },
  { value: "weeks", label: "Every N weeks" },
  { value: "monthlyDate", label: "Monthly, on this date" },
  { value: "monthlyNth", label: "Monthly, on a weekday" },
  { value: "yearly", label: "Yearly" },
];

// Pure, exported so the "populate an existing repeat rule into the editor,
// then submit with no changes, and get the identical rule back" invariant is
// pinned directly by tests without needing a live DOM (this codebase
// deliberately has no jsdom). Both the DOM builder's field initialization and
// its read() call go through these two functions and nothing else, so the DOM
// code and the tested code can never drift apart the way they did before.
export function repeatFormValues(repeat) {
  const weekdays = Array.isArray(repeat?.weekdays) ? repeat.weekdays.map(Number) : [];
  return {
    kind: repeat?.kind || "",
    n: repeat?.n || 1,
    anchor: repeat?.anchor === "completion" ? "completion" : "date",
    weekdays,
    nth: repeat?.nth || 1,
    // repeat.js's monthlyNth only ever reads weekdays[0] -- the UI expresses
    // "one weekday" with a single select rather than letting a user pick
    // several and have the rest silently ignored.
    weekday: weekdays.length > 0 ? weekdays[0] : 0,
  };
}

export function repeatFromFormValues(values) {
  if (!values.kind) return null;
  const n = Math.max(1, Math.trunc(Number(values.n)) || 1);
  const anchor = values.anchor === "completion" ? "completion" : "date";
  if (values.kind === "weekdays") {
    const weekdays = [...new Set((values.weekdays || []).map(Number))].sort((a, b) => a - b);
    // Review round 2 finding: an empty selection is not "no repeat" (that is
    // kind: "") and must never be silently saved as one either. repeat.js's
    // nextOccurrence returns null for an empty weekdays array, and
    // completeTask treats a null next occurrence as "complete the task, do
    // not reschedule" -- so saving this shape would make the task silently
    // stop repeating forever the very next time it's checked off, with no
    // error at either step. Throwing here -- rather than defaulting to some
    // day, or to kind: "" -- is deliberate: a default would hand the owner a
    // repeat rule he never specified, which is its own kind of surprise.
    if (weekdays.length === 0) {
      throw new RepeatValidationError("Pick at least one day of the week.");
    }
    return { kind: "weekdays", weekdays, anchor };
  }
  if (values.kind === "monthlyNth") {
    const nth = Math.max(1, Math.trunc(Number(values.nth)) || 1);
    return { kind: "monthlyNth", n, nth, weekdays: [Number(values.weekday) || 0], anchor };
  }
  return { kind: values.kind, n, anchor };
}

const WEEKDAY_FULL = [
  "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
];
const NTH_WORD = ["1st", "2nd", "3rd", "4th", "5th"];

function joinNames(names) {
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// A plain-English sentence for the rule the form is about to save.
//
// This exists because the owner reported nth-weekday repeats as MISSING while
// they had worked since Phase 1.1 -- the option read "Monthly (nth weekday)"
// beside two dropdowns labelled "Occurrence" and "Weekday", and nothing on
// screen ever said "the 2nd Monday of every month". A picker you have to
// decode is a feature nobody has.
//
// Returns the EMPTY STRING for anything it cannot describe confidently,
// including the empty-weekdays shape the guards refuse. Printing a assured
// sentence about a rule that is about to be rejected would be worse than
// printing nothing.
export function describeRepeat(rule) {
  if (!rule || typeof rule !== "object") return "";
  const n = Number(rule.n) > 0 ? Math.trunc(Number(rule.n)) : 1;
  const every = (unit) => (n === 1 ? `Every ${unit}` : `Every ${n} ${unit}s`);

  switch (rule.kind) {
    case "days":
      return every("day");
    case "weeks":
      return every("week");
    case "yearly":
      return every("year");

    case "monthlyDate":
      return n === 1
        ? "Every month on the same date"
        : `Every ${n} months on the same date`;

    case "weekdays": {
      const days = Array.isArray(rule.weekdays)
        ? [...new Set(rule.weekdays.map(Number))].sort((a, b) => a - b)
        : [];
      if (days.length === 0) return "";
      // Three shorthands worth having, because they are how people say it.
      const key = days.join(",");
      if (key === "0,1,2,3,4,5,6") return "Every day of the week";
      if (key === "1,2,3,4,5") return "Every weekday";
      if (key === "0,6") return "Every weekend";
      return `Every ${joinNames(days.map((d) => WEEKDAY_FULL[d]))}`;
    }

    case "monthlyNth": {
      const weekday = Array.isArray(rule.weekdays) ? Number(rule.weekdays[0]) : NaN;
      if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) return "";
      const nth = Number(rule.nth) > 0 ? Math.trunc(Number(rule.nth)) : 1;
      const ordinal = NTH_WORD[nth - 1] || `${nth}th`;
      const span = n === 1 ? "every month" : `every ${n} months`;
      return `The ${ordinal} ${WEEKDAY_FULL[weekday]} of ${span}`;
    }

    default:
      // Including kind: "" (does not repeat) and anything unrecognised.
      return "";
  }
}
// The DOM half. Parameterised only by class names, because the two forms use
// different ones (`tasks-add-*` and `event-*`) and neither wants the other's
// visual language -- but the STRUCTURE and the behaviour are identical, which
// is the part worth having once.
//
// `anchor` is a task-only concept ("repeat from the completion day"), so the
// caller says whether to show it. An event is never completed.
export function buildRepeatControls({
  initial = null,
  showAnchor = false,
  classes,
}) {
  const {
    field, fieldWide = field, label, select, input, error, summary: summaryClass,
    weekdays: weekdaysClass, weekdayOption, detail: detailClass,
  } = classes;

  function fieldWrap(labelText, wide = false) {
    const wrap = document.createElement("div");
    wrap.className = wide ? `${field} ${fieldWide}` : field;
    const el = document.createElement("label");
    el.className = label;
    el.textContent = labelText;
    wrap.append(el);
    return wrap;
  }

  const kindField = fieldWrap("Repeats");
  const kindSelect = document.createElement("select");
  kindSelect.className = select;
  for (const opt of REPEAT_KINDS) {
    const option = document.createElement("option");
    option.value = opt.value;
    option.textContent = opt.label;
    kindSelect.append(option);
  }
  kindField.append(kindSelect);

  const detail = document.createElement("div");
  detail.className = detailClass;

  const nField = fieldWrap("Every");
  const nInput = document.createElement("input");
  nInput.type = "number";
  nInput.className = input;
  nInput.min = "1";
  nInput.step = "1";
  nInput.setAttribute("aria-label", "Repeat interval");
  nField.append(nInput);

  const weekdaysField = fieldWrap("Days of week", true);
  const weekdaysWrap = document.createElement("div");
  weekdaysWrap.className = weekdaysClass;
  const weekdayCheckboxes = WEEKDAY_LABELS.map((text, index) => {
    const option = document.createElement("label");
    option.className = weekdayOption;
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = String(index);
    const span = document.createElement("span");
    span.textContent = text;
    option.append(checkbox, span);
    weekdaysWrap.append(option);
    return checkbox;
  });
  // Visible next to the checkbox group, not a native `required` on any one
  // box -- a checkbox group's `required` only demands that THAT SPECIFIC box
  // be checked, which isn't the constraint here (any one of the seven
  // satisfies it). Hidden by default; shown only when a blocked submit needs
  // to explain why nothing happened.
  const errorLine = document.createElement("p");
  errorLine.className = error;
  errorLine.hidden = true;
  weekdaysWrap.addEventListener("change", () => { errorLine.hidden = true; });
  weekdaysField.append(weekdaysWrap, errorLine);

  const nthField = fieldWrap("Occurrence");
  const nthSelect = document.createElement("select");
  nthSelect.className = select;
  NTH_LABELS.forEach((text, index) => {
    const option = document.createElement("option");
    option.value = String(index + 1);
    option.textContent = text;
    nthSelect.append(option);
  });
  nthField.append(nthSelect);

  const weekdayField = fieldWrap("Weekday");
  const weekdaySelect = document.createElement("select");
  weekdaySelect.className = select;
  WEEKDAY_LABELS.forEach((text, index) => {
    const option = document.createElement("option");
    option.value = String(index);
    option.textContent = text;
    weekdaySelect.append(option);
  });
  weekdayField.append(weekdaySelect);

  const anchorField = fieldWrap("Anchor");
  const anchorSelect = document.createElement("select");
  anchorSelect.className = select;
  const dateOpt = document.createElement("option");
  dateOpt.value = "date";
  dateOpt.textContent = "From due/scheduled date";
  const completionOpt = document.createElement("option");
  completionOpt.value = "completion";
  completionOpt.textContent = "From completion day";
  anchorSelect.append(dateOpt, completionOpt);
  anchorField.append(anchorSelect);

  // Says, in words, what the rule currently reads as. Updated on every
  // change to any control in the cluster -- this is the thing that makes
  // "the 2nd Monday of every month" discoverable at all.
  const summary = document.createElement("p");
  summary.className = summaryClass || error;
  summary.hidden = true;

  detail.append(nField, weekdaysField, nthField, weekdayField);
  if (showAnchor) detail.append(anchorField);
  detail.append(summary);

  function applyValues(values) {
    kindSelect.value = values.kind;
    nInput.value = String(values.n);
    anchorSelect.value = values.anchor;
    nthSelect.value = String(values.nth);
    weekdaySelect.value = String(values.weekday);
    for (const checkbox of weekdayCheckboxes) {
      checkbox.checked = values.weekdays.includes(Number(checkbox.value));
    }
    updateVisibility();
  }

  function updateSummary() {
    let text = "";
    try {
      text = describeRepeat(repeatFromFormValues(values()));
    } catch {
      // An empty weekday selection throws; the guard below the form already
      // explains that, and a second message here would be noise.
      text = "";
    }
    summary.textContent = text;
    summary.hidden = !text;
  }

  function updateVisibility() {
    const kind = kindSelect.value;
    detail.hidden = !kind;
    nField.hidden = !kind || kind === "weekdays";
    weekdaysField.hidden = kind !== "weekdays";
    nthField.hidden = kind !== "monthlyNth";
    weekdayField.hidden = kind !== "monthlyNth";
    // A stale error from a different kind is never relevant.
    errorLine.hidden = true;
    updateSummary();
  }

  const kindListeners = [];
  kindSelect.addEventListener("change", () => {
    updateVisibility();
    for (const fn of kindListeners) fn(kindSelect.value);
  });

  for (const control of [nInput, nthSelect, weekdaySelect, anchorSelect]) {
    control.addEventListener("change", updateSummary);
    control.addEventListener("input", updateSummary);
  }
  weekdaysWrap.addEventListener("change", updateSummary);

  applyValues(repeatFormValues(initial));

  // The exact object repeatFromFormValues consumes. Exposed because
  // event-form.js's eventFromFormValues is a PURE function that takes these
  // raw values rather than a built rule -- that is what lets a
  // populate-then-submit round trip be tested with no DOM at all. read() is
  // the same thing already parsed, for callers that just want the rule.
  function values() {
    return {
      kind: kindSelect.value,
      n: nInput.value,
      anchor: anchorSelect.value,
      weekdays: weekdayCheckboxes.filter((cb) => cb.checked).map((cb) => cb.value),
      nth: nthSelect.value,
      weekday: weekdaySelect.value,
    };
  }

  return {
    kindField,
    detail,
    select: kindSelect,
    values,
    read: () => repeatFromFormValues(values()),
    applyValues,
    showError(message) {
      errorLine.textContent = message;
      errorLine.hidden = false;
    },
    clearError() { errorLine.hidden = true; },
    onKindChange(fn) { kindListeners.push(fn); },
  };
}
