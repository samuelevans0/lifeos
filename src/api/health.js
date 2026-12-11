// Public health for the uptime monitor. lastTickAt proves a tick arrived;
// deliveredOk says whether the work after it landed: the reminder pass is
// finishing, the last reminder delivery reached a device, and today's
// morning brief went out (or had nothing to say). Only booleans and
// timestamps leave here; error text stays in Settings.
import { json } from "../lib/http.js";
import { getDebriefState } from "../db/debrief.js";
import { todayCivil } from "../../shared/civil.js";
import { wallClockTime } from "./tick.js";

const REMINDER_PASS_MAX_AGE_MS = 10 * 60 * 1000;
const DEBRIEF_GRACE_MIN = 30;

function minutes(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

export function deliveryProblems(state, now) {
  const problems = [];
  if (!state.reminderRunAt || now.getTime() - state.reminderRunAt > REMINDER_PASS_MAX_AGE_MS) {
    problems.push("reminder pass has not finished in 10 minutes");
  }
  if (state.reminderResult?.startsWith("failed")) problems.push("last reminder reached no device");
  if (state.debriefEnabled) {
    if (state.lastResult?.startsWith("failed")) problems.push("last morning brief failed");
    const sentToday = state.lastSentAt != null
      && todayCivil(new Date(state.lastSentAt), state.timezone) === todayCivil(now, state.timezone);
    const late = minutes(wallClockTime(now, state.timezone)) >= minutes(state.debriefTime) + DEBRIEF_GRACE_MIN;
    if (late && !sentToday) problems.push("morning brief is overdue");
  }
  return problems;
}

export async function handleHealth(env, now = new Date()) {
  const state = await getDebriefState(env.DB);
  const problems = deliveryProblems(state, now);
  return json({
    ok: true,
    lastTickAt: state.lastTickAt,
    deliveredOk: problems.length === 0,
    reminderRunAt: state.reminderRunAt,
    debriefSentAt: state.lastSentAt,
    problems,
  });
}
