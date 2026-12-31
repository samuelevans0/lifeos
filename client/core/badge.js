// The red count on the home-screen icon.
// Only unread Inbox mail drives the app icon. The older combined count
// remains in reminder payloads for compatibility with earlier clients.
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

export function updateMailBadge({ badgeEnabled, folders }, nav) {
  const unread = folders.find(folder => folder.id === "inbox")?.unreadCount || 0;
  return applyBadge(badgeEnabled ? unread : 0, nav);
}
