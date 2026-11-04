// Moved to shared/civil.js in Phase 3: src/lib/ics.js expands recurrence
// rules server-side and needs the same arithmetic. Re-exported rather than
// relocated at every call site, so no existing import changed -- and so the
// rule that ALL calendar arithmetic lives in one module still holds, from
// both sides. Same reason shared/merge.js is shared.
export * from "../../shared/civil.js";
