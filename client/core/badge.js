// The red count on the home-screen icon.
//
// Two callers set it, and they have to agree: the service worker, from the
// count the server puts in each push payload (so it is right while the app is
// closed), and the dashboard card, from local data on every paint (so ticking
// a reminder off updates the icon immediately rather than at the next push).
// The client and server both combine that actionable-reminder count with the
// number of unread Inbox messages. Keeping the addition here prevents either
// path from quietly overwriting the other half of the badge.
//
// Every hop is feature-checked because this API is narrowly supported:
// iOS 16.4+, and only once the app is installed to the home screen. In Safari
// as an ordinary tab, and in Firefox, navigator.setAppBadge simply is not
// there -- which must be a silent no-op, not a thrown error during boot.
export function combinedBadgeCount(reminderCount, unreadMailCount) {
  const reminders = Number.isFinite(reminderCount) ? Math.max(0, Math.floor(reminderCount)) : 0;
  const unreadMail = Number.isFinite(unreadMailCount) ? Math.max(0, Math.floor(unreadMailCount)) : 0;
  return reminders + unreadMail;
}

export function applyBadge(count, nav = typeof navigator === "undefined" ? null : navigator) {
  if (!nav) return Promise.resolve(false);

  // clearAppBadge for zero, not setAppBadge(0). The spec says a 0 clears, but
  // implementations have differed on whether it draws an actual "0", and a
  // badge reading zero is worse than no badge at all.
  if (count > 0) {
    if (typeof nav.setAppBadge !== "function") return Promise.resolve(false);
    return nav.setAppBadge(count).then(() => true, () => false);
  }

  if (typeof nav.clearAppBadge !== "function") return Promise.resolve(false);
  return nav.clearAppBadge().then(() => true, () => false);
}
