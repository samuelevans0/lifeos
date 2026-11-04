// Temp Mail's background refresher.
//
// Temp Mail is server-owned: a newly delivered message never passes through
// the normal local-first sync loop. Keep this small, self-contained poller
// alive only while the overlay is open so the inbox updates without asking
// someone to close and reopen it. One pass at a time avoids piling up stale
// requests on a slow connection.
//
// This file used to also hold mountTempmail, a two-pane overlay (addresses
// left, inbox right). tempmail-menu.js replaced it with the address-landing
// flow and that code has been removed.

// Polling a hidden tab is pure waste -- nothing it fetches can be seen, and
// on a phone the wake-ups are charged to the battery. The overlay already
// refreshes on visibilitychange and focus (tempmail-menu.js), so a tab that
// comes back gets fresh data immediately either way.
function documentIsVisible() {
  if (typeof document === "undefined") return true;
  return document.visibilityState !== "hidden";
}

export function createTempmailRefresher({
  refreshAddresses,
  refreshInbox,
  intervalMs = 10_000,
  setIntervalImpl = setInterval,
  clearIntervalImpl = clearInterval,
  isVisible = documentIsVisible,
  logError = console.error,
}) {
  let active = true;
  let refreshing = false;

  async function refresh({ force = false } = {}) {
    if (!active || refreshing) return;
    if (!force && !isVisible()) return;
    refreshing = true;
    try {
      await Promise.all([refreshAddresses(), refreshInbox()]);
    } catch (err) {
      // The visible panes keep their last successful contents. A transient
      // refresh failure should not replace an open inbox with an error state.
      logError("Temp Mail refresh failed:", err);
    } finally {
      refreshing = false;
    }
  }

  const timer = setIntervalImpl(() => { void refresh(); }, intervalMs);
  return {
    refresh,
    destroy() {
      active = false;
      clearIntervalImpl(timer);
    },
  };
}
