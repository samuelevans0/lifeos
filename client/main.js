// App entry: boot, unlock, route (per the plan's directory map). Task 12
// built the chrome; Task 13 put the login gate in front of it. This task
// (14) replaces the Habits placeholder with the real card, backed by a
// single shared IndexedDB store; Task 15 does the same for Tasks, and
// Task 16 wires the Settings dock tile.
import { openDb } from "./core/idb.js";
import { checkSession, screenFor, deviceId } from "./core/auth.js";
import { createStore } from "./core/store.js";
import { createSync } from "./core/sync.js";
import { mountLogin } from "./ui/login.js";
import { renderShell } from "./ui/shell.js";
import { createHabitsModel } from "./core/habits-model.js";
import { mountHabits } from "./ui/habits.js";
import { createTasksModel } from "./core/tasks-model.js";
import { mountTasks } from "./ui/tasks.js";
import { mountSettings } from "./ui/settings.js";
import { mountCalendar } from "./ui/calendar.js";
import { mountCalendarCard } from "./ui/calendar-card.js";
import { mountNotes } from "./ui/notes.js";
import { mountGym } from "./ui/gym.js";
import { mountWishlist } from "./ui/wishlist.js";
import { mountFinances } from "./ui/finances.js";
import { mountTempmail } from "./ui/tempmail-menu.js";
import { prefetchAddresses } from "./ui/tempmail-address-landing.js";
import { mountMail } from "./ui/mail.js";
import { lockZoom } from "./core/zoom-lock.js";

const NAME = "Samuel";

const SYNC_LABELS = {
  syncing: "Syncing…",
  idle: "",
  offline: "Offline",
  error: "Sync failed",
};

// Never defaults to "Synced": telling the owner his data is safe when the
// sync engine is in a state nobody anticipated is the one wrong answer this
// function can give. An unrecognised status gets its own label instead of
// silently borrowing the success one.
export function syncStatusLabel(status) {
  // hasOwn, not `||`: the idle label is deliberately the EMPTY STRING, and
  // `||` treats that as absent and falls through to "Sync unknown" -- a
  // steady, healthy app would have reported an error state forever.
  // hasOwn rather than `in` for the same class of reason: `"toString" in
  // SYNC_LABELS` is true and would return a function.
  return Object.hasOwn(SYNC_LABELS, status) ? SYNC_LABELS[status] : "Sync unknown";
}

// The pure lifecycle decision, extracted the same way Task 13 extracted
// screenFor(): this file cannot be exercised by jsdom (none is added, per
// this codebase's established pattern -- pure logic + screenshot-verified
// views), so the decision worth pinning with a test lives here, not inline
// in wireSync()/boot() below.
//
// `sync` is whatever `createSync` produced (or, in tests, a fake with the
// same `{ start, stop, runOnce }` shape) -- this function never constructs
// one itself, so it stays DOM- and fetch-free.
export function startSyncing({ sync, screen, onSessionLost }) {
  // Both non-"shell" screens land here for the same underlying reason:
  // "login" means the owner hasn't authenticated yet -- draining his outbox
  // would 401-loop against a session that doesn't exist -- and
  // "shell-offline" means the boot probe couldn't reach the server at all,
  // so starting a sync engine against no connection would just spin;
  // the store stays fully readable without it either way. wireSync() below
  // is this build's only call site and always passes "shell" literally, but
  // this gate is still real and directly tested: a future second call site
  // inherits the same protection screenFor() gives boot() against showing
  // the wrong screen, rather than having to remember to reimplement it.
  if (screen !== "shell") return null;

  sync.start(5 * 60 * 1000);

  let sessionLost = false;
  return {
    sync,
    // Called by wireSync()'s fetch wrapper the instant it sees a 401 on any
    // /api/sync request. A 401 mid-session means the cookie expired -- not
    // that the data is gone -- so this stops the timer and hands back to
    // login, and touches nothing else. IndexedDB is out of scope for this
    // function entirely: it never had a handle to the store to begin with.
    // Guarded so two requests that both land a 401 in the same run (a push
    // batch and a concurrent pull, say) can't fire onSessionLost twice.
    handleUnauthorized() {
      if (sessionLost) return;
      sessionLost = true;
      sync.stop();
      onSessionLost();
    },
  };
}

// Set by wireSync() once the sync engine exists; a mutation made before then
// (or while offline, before wireSync ever runs) has nothing to call, which is
// fine -- it still sits in the outbox for the next timer/focus tick same as
// before this existed. A plain mutable reference rather than threading sync
// through getStore()'s single construction call, which runs (and is cached)
// long before wireSync does.
let pushSoon = () => {};

// One IndexedDB connection for the whole app, opened lazily on first card
// mount and reused after -- both the Habits and (Task 15) Tasks cards read
// through the same local-first store. Store construction is local-only
// (client/core/store.js never calls fetch); no network/session concern
// here, so it can happen regardless of the shell's online/offline state.
let storePromise;
function getStore() {
  if (!storePromise) {
    storePromise = (async () => {
      const db = await openDb();
      const id = await deviceId();
      // onQueue: push right after a local add/edit/delete queues, instead of
      // waiting for the 5-minute timer or the next focus/visibilitychange.
      // Found 2026-09-06: a task typed on a phone PWA and then backgrounded
      // could sit unsent for a long time, since iOS suspends the page's JS
      // rather than letting the queue drain in the background -- the app had
      // to be fully reopened before it got another chance to run.
      return createStore({ db, deviceId: id, onQueue: () => pushSoon() });
    })();
  }
  return storePromise;
}

// Every mounted card's refresh handle, keyed by card id. Cards mount from
// IndexedDB once, synchronously, when the shell paints, and their internal
// refresh() closures fire only after a local user mutation -- so a sync pull
// that writes rows had nothing to tell. This is the register the applied
// signal writes to; see wireSync() below.
//
// Keyed rather than pushed so a remount (enterShell can run a second time
// after a mid-session 401 forces a relogin) replaces a card's handle instead
// of accumulating one per login for the page's lifetime.
const cardRefreshers = new Map();

function refreshCards() {
  for (const [id, refresh] of cardRefreshers) {
    // Each card refreshes independently: one card's IndexedDB read failing
    // must not stop the other from re-rendering, and this is not running
    // inside anything that would surface a rejection.
    Promise.resolve()
      .then(refresh)
      .catch((err) => console.error(`${id} card failed to refresh after a sync pull:`, err));
  }
  // The dashboard cards are not the only local-first surfaces. Gym is an
  // overlay and intentionally has no dashboard card, so it listens for this
  // one applied-row signal to avoid a fresh device opening to an empty list
  // until it is closed and reopened.
  if (typeof window !== "undefined") window.dispatchEvent(new Event("samuelos-sync-applied"));
}

function habitsCard() {
  return {
    id: "habits",
    title: "Habits",
    mount(el) {
      // shell.js calls mount() synchronously and does not await it (same
      // pattern as mountLogin's async mountLoginScreen call below) -- the
      // card paints itself in as soon as the store/model are ready. A
      // rejection anywhere in this chain (openDb()/deviceId() failing, or
      // mountHabits itself throwing) would otherwise be a silent unhandled
      // promise rejection -- the card simply never paints, with nothing
      // visible to the owner and nothing in the console he'd think to look
      // at. Caught and surfaced instead (review finding, Task 14 fix round).
      getStore()
        .then((store) => mountHabits(el, createHabitsModel(store)))
        .then((card) => cardRefreshers.set("habits", card.refresh))
        .catch((err) => {
          console.error("habits card failed to mount:", err);
          el.textContent = "";
          const message = document.createElement("p");
          message.className = "habits-error";
          message.textContent = "Couldn't load habits. Reload to try again.";
          el.append(message);
        });
    },
  };
}

function tasksCard() {
  return {
    id: "tasks",
    title: "Tasks",
    mount(el) {
      // Same rejection-handling shape as habitsCard() above (Task 14 review
      // fix): a failure anywhere in getStore()/mountTasks would otherwise be
      // a silent unhandled promise rejection -- the card simply never
      // paints, with nothing visible to the owner.
      getStore()
        .then((store) => mountTasks(el, createTasksModel(store)))
        .then((card) => cardRefreshers.set("tasks", card.refresh))
        .catch((err) => {
          console.error("tasks card failed to mount:", err);
          el.textContent = "";
          const message = document.createElement("p");
          message.className = "tasks-error";
          message.textContent = "Couldn't load tasks. Reload to try again.";
          el.append(message);
        });
    },
  };
}

function calendarCard() {
  return {
    id: "calendar",
    title: "Calendar",
    mount(el) {
      // Same rejection-handling shape as the two cards above.
      getStore()
        .then((store) => mountCalendarCard(el, { store }))
        .then((card) => cardRefreshers.set("calendar", card.refresh))
        .catch((err) => {
          console.error("calendar card failed to mount:", err);
          el.textContent = "";
          const message = document.createElement("p");
          message.className = "calendar-card-empty";
          message.textContent = "Couldn't load the calendar. Reload to try again.";
          el.append(message);
        });
    },
  };
}

// renderShell sets --cards from cards.length and .grid is already
// repeat(var(--cards, 2), minmax(0, 1fr)), so a third column needs no layout
// change here.
const CARDS = [
  habitsCard(),
  tasksCard(),
  calendarCard(),
];

// Eight slots. "mail" replaces the never-built "timer" placeholder --
// Phase 5b's scope decision (see the design doc and
// [[2026-09-03 Phase 5b (My Email absorption) scope decided]]): giving up
// the unbuilt Phase 6 reservation rather than growing the dock past five
// tiles or merging Mail into Temp Mail's tile. Gym is the first later app to
// intentionally grow the dock: Samuel wants it alongside the daily tools,
// not hidden behind Settings or folded into another app. Finances (2026-11-17)
// follows the same reasoning.
const DOCK = [
  { id: "notes", label: "Notes", icon: "NT", enabled: true },
  { id: "calendar", label: "Calendar", icon: "CA", enabled: true },
  { id: "mail", label: "Mail", icon: "EM", enabled: true },
  { id: "tempmail", label: "Temp Mail", icon: "TM", enabled: true },
  { id: "gym", label: "Gym", icon: "GY", enabled: true },
  { id: "wishlist", label: "Wishlist", icon: "WL", enabled: true },
  { id: "finances", label: "Finances", icon: "FN", enabled: true },
  { id: "settings", label: "Settings", icon: "ST", enabled: true },
];

// Settings is rendered as an overlay (see client/ui/settings.js's file
// comment for why: reusing renderShell's cards/dock grid would tear down and
// rebuild the whole shell tree, including the exact DOM node wireSync()'s
// closures point at for the sync-status text -- Task 15A's careful
// after-the-fact wiring would silently stop updating on the first trip
// through Settings). One persistent mount point, created lazily and reused;
// mounting/unmounting only ever touches this node's children, never the
// dashboard underneath it.
// Half of "no scrolling on mobile in all apps"; the other half is
// overscroll-behavior on each panel's scroller (public/app.css). An app is a
// window over the dashboard, and a window whose background scrolls under your
// thumb is not a window.
//
// COUNTED, not boolean. syncOverlaysWithHash closes one overlay and opens the
// other inside a single call, so a plain remove-on-close would unlock the page
// while an app was still on screen. Clamped at zero so a stray close can't
// drive it negative and then need two opens to lock again.
let overlayDepth = 0;
function setOverlayOpen(open) {
  overlayDepth = Math.max(0, overlayDepth + (open ? 1 : -1));
  document.body.classList.toggle("app-open", overlayDepth > 0);
}

let settingsMount = null;
let settingsWired = false;
// Mirrors calendarOpen below, and exists for the same reason plus one more:
// syncOverlaysWithHash's fall-through branch calls closeSettings() on EVERY
// hash change to "#", so without this the counter above would decrement once
// per navigation whether or not Settings was ever open.
let settingsOpen = false;
// mountSettings() (client/ui/settings.js) returns an unmount() function that
// releases the one listener a plain `settingsMount.textContent = ""` can't
// reach -- a document-level Escape handler, not scoped to any node inside
// settingsMount. Review finding: closeSettings() used to only clear the
// DOM, so that listener piled up one-per-open/close-cycle for the whole
// session. Tracked here and invoked before every clear, the same
// "give the caller something explicit to call" shape settingsWired already
// uses for the hashchange listener below.
let settingsUnmount = null;

function ensureSettingsMount() {
  if (!settingsMount) {
    settingsMount = document.createElement("div");
    document.body.append(settingsMount);
  }
  return settingsMount;
}

function openSettings() {
  if (settingsOpen) return;
  settingsOpen = true;
  setOverlayOpen(true);
  const mountEl = ensureSettingsMount();
  getStore()
    .then((store) => {
      settingsUnmount = mountSettings(mountEl, { store, fetchImpl: fetch });
    })
    .catch((err) => {
      // Same rejection-handling shape as habitsCard()/tasksCard() above:
      // a failure here must not be a silent no-op with a permanently
      // blank overlay.
      console.error("settings failed to mount:", err);
      settingsUnmount = null;
      mountEl.textContent = "";
      const message = document.createElement("p");
      message.className = "settings-error";
      message.textContent = "Couldn't load settings. Reload to try again.";
      mountEl.append(message);
    });
}

function closeSettings() {
  if (!settingsOpen) return;
  settingsOpen = false;
  setOverlayOpen(false);
  if (settingsUnmount) {
    settingsUnmount();
    settingsUnmount = null;
  }
  if (settingsMount) settingsMount.textContent = "";
}

// Phase 3's Calendar overlay, deliberately the same shape as Settings above:
// one lazily-created persistent mount node, and an unmount() the caller must
// invoke rather than just clearing textContent -- mountCalendar owns a
// document-level Escape listener that clearing children cannot reach, which
// is exactly the leak closeSettings() was fixed for.
let calendarMount = null;
let calendarUnmount = null;
// Set SYNCHRONOUSLY, unlike calendarUnmount, which only lands once getStore()
// resolves. Two calls in the same tick would both get past a
// `if (calendarUnmount) return` guard and mount two overlays, leaking the
// first one's document-level Escape listener.
let calendarOpen = false;

// The live shell handle, kept so syncOverlaysWithHash can mark the open app in
// the dock. enterShell() can run a second time after a mid-session 401 forces
// a relogin, which replaces this rather than adding to it -- the same reason
// cardRefreshers is keyed rather than pushed.
let shellHandle = null;

function ensureCalendarMount() {
  if (!calendarMount) {
    calendarMount = document.createElement("div");
    document.body.append(calendarMount);
  }
  return calendarMount;
}

function openCalendar() {
  if (calendarOpen) return;
  calendarOpen = true;
  setOverlayOpen(true);
  const mountEl = ensureCalendarMount();
  getStore()
    .then((store) => {
      calendarUnmount = mountCalendar(mountEl, { store });
    })
    .catch((err) => {
      // Same rejection-handling shape as habitsCard()/tasksCard(): a failure
      // here must not be a silent no-op with a permanently blank overlay.
      console.error("calendar failed to mount:", err);
      calendarUnmount = null;
      mountEl.textContent = "";
      const message = document.createElement("p");
      message.className = "settings-error";
      message.textContent = "Couldn't load the calendar. Reload to try again.";
      mountEl.append(message);
    });
}

function closeCalendar() {
  const wasOpen = calendarOpen;
  calendarOpen = false;
  if (wasOpen) setOverlayOpen(false);
  if (calendarUnmount) {
    calendarUnmount();
    calendarUnmount = null;
  }
  if (calendarMount) calendarMount.textContent = "";

  // The Calendar app is the FIRST surface in this app that mutates data
  // another surface is already displaying. Habits and Tasks only ever edit
  // their own card, so their internal refresh() covers them; an event added,
  // renamed or deleted in the overlay left the dashboard card showing the old
  // list until the next sync pull happened to fire.
  //
  // Caught by scripts/verify-calendar.mjs, which renamed an event and deleted
  // another and then read the card -- not by any unit test, because nothing
  // about either surface is wrong in isolation.
  if (wasOpen) {
    const refresh = cardRefreshers.get("calendar");
    if (refresh) {
      Promise.resolve()
        .then(refresh)
        .catch((err) => console.error("calendar card failed to refresh after an edit:", err));
    }
  }
}

// Notes uses the same lazily-created overlay mount as Calendar and Settings.
// The synchronous flag prevents two hash changes in one tick from mounting
// two copies before getStore() resolves.
let notesMount = null;
let notesUnmount = null;
let notesOpen = false;

function ensureNotesMount() {
  if (!notesMount) {
    notesMount = document.createElement("div");
    document.body.append(notesMount);
  }
  return notesMount;
}

function openNotes() {
  if (notesOpen) return;
  notesOpen = true;
  setOverlayOpen(true);
  const mountEl = ensureNotesMount();
  getStore()
    .then((store) => {
      notesUnmount = mountNotes(mountEl, { store });
    })
    .catch((err) => {
      console.error("notes failed to mount:", err);
      notesUnmount = null;
      mountEl.textContent = "";
      const message = document.createElement("p");
      message.className = "settings-error";
      message.textContent = "Couldn't load notes. Reload to try again.";
      mountEl.append(message);
    });
}

function closeNotes() {
  if (!notesOpen) return;
  notesOpen = false;
  setOverlayOpen(false);
  if (notesUnmount) {
    notesUnmount();
    notesUnmount = null;
  }
  if (notesMount) notesMount.textContent = "";
}

// Gym follows the Notes overlay lifecycle: it is local-first and owns one
// document-level Escape listener, so a synchronous open flag and explicit
// unmount prevent duplicate panels and listener leaks during fast hash changes.
let gymMount = null;
let gymUnmount = null;
let gymOpen = false;

function ensureGymMount() {
  if (!gymMount) {
    gymMount = document.createElement("div");
    document.body.append(gymMount);
  }
  return gymMount;
}

function openGym() {
  if (gymOpen) return;
  gymOpen = true;
  setOverlayOpen(true);
  const mountEl = ensureGymMount();
  getStore()
    .then((store) => { gymUnmount = mountGym(mountEl, { store }); })
    .catch((err) => {
      console.error("gym failed to mount:", err);
      gymUnmount = null;
      mountEl.textContent = "";
      const message = document.createElement("p");
      message.className = "settings-error";
      message.textContent = "Couldn't load Gym. Reload to try again.";
      mountEl.append(message);
    });
}

function closeGym() {
  if (!gymOpen) return;
  gymOpen = false;
  setOverlayOpen(false);
  if (gymUnmount) {
    gymUnmount();
    gymUnmount = null;
  }
  if (gymMount) gymMount.textContent = "";
}

// Wishlist shares Gym's local-first overlay lifecycle. The synchronous flag
// protects the Escape listener during fast hash changes, and the explicit
// unmount keeps no listener alive once the panel closes.
let wishlistMount = null;
let wishlistUnmount = null;
let wishlistOpen = false;

function ensureWishlistMount() {
  if (!wishlistMount) {
    wishlistMount = document.createElement("div");
    document.body.append(wishlistMount);
  }
  return wishlistMount;
}

function openWishlist() {
  if (wishlistOpen) return;
  wishlistOpen = true;
  setOverlayOpen(true);
  const mountEl = ensureWishlistMount();
  getStore()
    .then((store) => { wishlistUnmount = mountWishlist(mountEl, { store }); })
    .catch((err) => {
      console.error("wishlist failed to mount:", err);
      wishlistUnmount = null;
      mountEl.textContent = "";
      const message = document.createElement("p");
      message.className = "settings-error";
      message.textContent = "Couldn't load Wishlist. Reload to try again.";
      mountEl.append(message);
    });
}

function closeWishlist() {
  if (!wishlistOpen) return;
  wishlistOpen = false;
  setOverlayOpen(false);
  if (wishlistUnmount) {
    wishlistUnmount();
    wishlistUnmount = null;
  }
  if (wishlistMount) wishlistMount.textContent = "";
}

// Finances shares Wishlist's local-first overlay lifecycle.
let financesMount = null;
let financesUnmount = null;
let financesOpen = false;

function openFinances() {
  if (financesOpen) return;
  financesOpen = true;
  setOverlayOpen(true);
  if (!financesMount) {
    financesMount = document.createElement("div");
    document.body.append(financesMount);
  }
  const mountEl = financesMount;
  getStore()
    .then((store) => { if (financesOpen) financesUnmount = mountFinances(mountEl, { store }); })
    .catch((err) => {
      console.error("finances failed to mount:", err);
      financesUnmount = null;
      mountEl.textContent = "";
      const message = document.createElement("p");
      message.className = "settings-error";
      message.textContent = "Couldn't load Finances. Reload to try again.";
      mountEl.append(message);
    });
}

function closeFinances() {
  if (!financesOpen) return;
  financesOpen = false;
  setOverlayOpen(false);
  if (financesUnmount) {
    financesUnmount();
    financesUnmount = null;
  }
  if (financesMount) financesMount.textContent = "";
}

// Temp Mail's overlay, same lazily-created mount pattern as Notes above.
// mountTempmail is synchronous and DOM-only -- no getStore()/IndexedDB
// involved, per the design doc -- so this follows the Settings/Calendar
// try/catch shape rather than the Habits/Tasks/Notes .then().catch() shape
// those cards use for their async getStore() chain.
let tempmailMount = null;
let tempmailUnmount = null;
let tempmailOpen = false;

function ensureTempmailMount() {
  if (!tempmailMount) {
    tempmailMount = document.createElement("div");
    document.body.append(tempmailMount);
  }
  return tempmailMount;
}

function openTempmail() {
  if (tempmailOpen) return;
  tempmailOpen = true;
  setOverlayOpen(true);
  const mountEl = ensureTempmailMount();
  try {
    tempmailUnmount = mountTempmail(mountEl, { fetchImpl: fetch });
  } catch (err) {
    console.error("tempmail failed to mount:", err);
    tempmailUnmount = null;
    mountEl.textContent = "";
    const message = document.createElement("p");
    message.className = "settings-error";
    message.textContent = "Couldn't load Temp Mail. Reload to try again.";
    mountEl.append(message);
  }
}

function closeTempmail() {
  if (!tempmailOpen) return;
  tempmailOpen = false;
  setOverlayOpen(false);
  if (tempmailUnmount) {
    tempmailUnmount();
    tempmailUnmount = null;
  }
  if (tempmailMount) tempmailMount.textContent = "";
}

// Mail's overlay, same lazily-created mount pattern as Temp Mail above.
// mountMail is synchronous and DOM-only -- Mail's data is server-owned via
// /api/mail/*, never IndexedDB -- so this follows the Settings/Calendar/
// Temp Mail try/catch shape, not the Habits/Tasks/Notes .then().catch()
// shape those cards use for their async getStore() chain.
let mailMount = null;
let mailUnmount = null;
let mailOpen = false;

function ensureMailMount() {
  if (!mailMount) {
    mailMount = document.createElement("div");
    document.body.append(mailMount);
  }
  return mailMount;
}

function openMail() {
  if (mailOpen) return;
  mailOpen = true;
  setOverlayOpen(true);
  const mountEl = ensureMailMount();
  try {
    mailUnmount = mountMail(mountEl, { fetchImpl: fetch });
  } catch (err) {
    console.error("mail failed to mount:", err);
    mailUnmount = null;
    mountEl.textContent = "";
    const message = document.createElement("p");
    message.className = "settings-error";
    message.textContent = "Couldn't load Mail. Reload to try again.";
    mountEl.append(message);
  }
}

function closeMail() {
  if (!mailOpen) return;
  mailOpen = false;
  setOverlayOpen(false);
  if (mailUnmount) {
    mailUnmount();
    mailUnmount = null;
  }
  if (mailMount) mailMount.textContent = "";
}

// The single source of truth for "is Settings open": the URL hash. Firing
// on both a fresh load (shot.mjs navigates straight to "/#/settings", per
// the task brief) and every later hashchange, so a direct link, the dock
// tile, and the in-screen close button all funnel through one decision
// instead of three independently-maintained ones.
function syncOverlaysWithHash() {
  // One decision for both overlays rather than two independently-maintained
  // ones, for the reason the original comment gives: a direct link, a dock
  // tile and an in-screen close button must all funnel through the same place.
  // Phase 4 hangs two more things off that same decision: the dock's active
  // tile, and the body scroll lock (via each open/close function).
  if (location.hash === "#/settings") {
    closeCalendar(); closeNotes(); closeGym(); closeWishlist(); closeTempmail(); closeMail(); closeFinances(); openSettings();
    if (shellHandle) shellHandle.setActiveApp("settings");
    return;
  }
  if (location.hash === "#/calendar") {
    closeSettings(); closeNotes(); closeGym(); closeWishlist(); closeTempmail(); closeMail(); closeFinances(); openCalendar();
    if (shellHandle) shellHandle.setActiveApp("calendar");
    return;
  }
  if (location.hash === "#/notes") {
    closeSettings(); closeCalendar(); closeGym(); closeWishlist(); closeTempmail(); closeMail(); closeFinances(); openNotes();
    if (shellHandle) shellHandle.setActiveApp("notes");
    return;
  }
  if (location.hash === "#/tempmail") {
    closeSettings(); closeCalendar(); closeNotes(); closeGym(); closeWishlist(); closeMail(); closeFinances(); openTempmail();
    if (shellHandle) shellHandle.setActiveApp("tempmail");
    return;
  }
  if (location.hash === "#/mail") {
    closeSettings(); closeCalendar(); closeNotes(); closeGym(); closeWishlist(); closeTempmail(); closeFinances(); openMail();
    if (shellHandle) shellHandle.setActiveApp("mail");
    return;
  }
  if (location.hash === "#/gym") {
    closeSettings(); closeCalendar(); closeNotes(); closeWishlist(); closeTempmail(); closeMail(); closeFinances(); openGym();
    if (shellHandle) shellHandle.setActiveApp("gym");
    return;
  }
  if (location.hash === "#/wishlist") {
    closeSettings(); closeCalendar(); closeNotes(); closeGym(); closeTempmail(); closeMail(); closeFinances(); openWishlist();
    if (shellHandle) shellHandle.setActiveApp("wishlist");
    return;
  }
  if (location.hash === "#/finances") {
    closeSettings(); closeCalendar(); closeNotes(); closeGym(); closeWishlist(); closeTempmail(); closeMail(); openFinances();
    if (shellHandle) shellHandle.setActiveApp("finances");
    return;
  }
  closeSettings();
  closeCalendar();
  closeNotes();
  closeGym();
  closeWishlist();
  closeTempmail();
  closeMail();
  closeFinances();
  if (shellHandle) shellHandle.setActiveApp(null);
}

// Fired on pointer-down, before the tap has even finished. Only Temp Mail
// has anything to gain: the other apps read from local storage, which is
// already fast, while its address list is a server round trip.
function onIntent(id) {
  if (id === "tempmail") void prefetchAddresses(fetch);
}

function onNavigate(id) {
  if (id === "settings") location.hash = "#/settings";
  if (id === "calendar") location.hash = "#/calendar";
  if (id === "notes") location.hash = "#/notes";
  if (id === "tempmail") location.hash = "#/tempmail";
  if (id === "mail") location.hash = "#/mail";
  if (id === "gym") location.hash = "#/gym";
  if (id === "wishlist") location.hash = "#/wishlist";
  if (id === "finances") location.hash = "#/finances";
}

// Task 15A is the first task to import this module from a test (Step 1's
// tests/client/boot-sync.test.js, importing syncStatusLabel/startSyncing) --
// every prior client test only ever reached into client/core or the DOM-free
// half of client/ui files. The client project runs on plain `node`, not
// jsdom (no DOM environment is added here, same rule as everywhere else in
// this codebase), so `document` does not exist at import time in that
// project. Guarding this assignment (and the boot() call at the bottom) is
// what keeps `import { syncStatusLabel } from "../../client/main.js"` from
// throwing before a single test runs.
let root;
if (typeof document !== "undefined") {
  root = document.getElementById("root");
}

function mountShell(offline = false) {
  // syncStatusLabel("syncing") as the initial line, never a blank one that
  // would flip to real content a tick later: enterShell() below only calls
  // this when it is about to actually start syncing (offline is false), so
  // "Syncing…" is true the instant it paints, not a placeholder guess.
  return renderShell({
    root,
    name: NAME,
    cards: CARDS,
    dock: DOCK,
    onNavigate,
    onIntent,
    offline,
    syncStatus: offline ? null : syncStatusLabel("syncing"),
  });
}

// The fetch wrapper that gives the sync engine's 401s somewhere to go.
// client/core/sync.js (Task 10) is not in this task's file list, and its own
// onStatus can only ever report "error" -- indistinguishable from a 500 or a
// malformed response. Only the raw response status carries the one signal
// that specifically means "the cookie expired": a 401. Inspecting it here,
// at the fetch call site, was chosen over adding an onUnauthorized hook to
// createSync itself, so sync.js stays exactly as Task 10 left it.
//
// That reasoning was specifically about onUnauthorized, and it still holds:
// a 401 is an HTTP fact this wrapper can already see, so pushing it into the
// sync engine would have bought nothing. `onApplied` is the opposite case
// and does belong in sync.js -- "the pull wrote rows to IndexedDB" is a fact
// ONLY the sync engine has, since it is the thing calling applyRemote, and
// no wrapper around fetch can observe it. So sync.js is no longer byte-for-
// byte as Task 10 left it, deliberately and for a reason that does not
// contradict the paragraph above.
//
// `handleUnauthorized` starts as a no-op and is replaced with the real one
// from startSyncing()'s return value a few lines down, before this wrapper
// is ever actually called -- push()/pull() only reach it after at least one
// IndexedDB round trip (store.outbox()/store.meta()), which is always later
// than the synchronous wiring below.
function wireSync(store, shell) {
  let handleUnauthorized = () => {};
  const guardedFetch = async (url, init) => {
    const res = await fetch(url, init);
    if (res.status === 401) handleUnauthorized();
    return res;
  };

  const sync = createSync({
    store,
    fetchImpl: guardedFetch,
    onStatus: (status) => shell.setSyncStatus(syncStatusLabel(status)),
    // The fix for an empty dashboard with "Synced" written above it: on a
    // device whose IndexedDB is empty but whose server has data (a fresh
    // PWA install, a new browser, cleared site data), the cards paint from
    // an empty store, the pull writes every row, and without this nothing
    // re-reads until the app is reopened.
    onApplied: refreshCards,
  });

  // Every local add/edit/delete now nudges the same cycle onWake() below
  // already uses on focus -- same concurrency guard (a mutation mid-cycle
  // just waits for the next tick, same as before), same status feedback.
  pushSoon = () => sync.runOnce();

  function onWake() {
    sync.runOnce();
  }
  function onVisibilityWake() {
    if (document.visibilityState === "visible") onWake();
  }

  const lifecycle = startSyncing({
    sync,
    screen: "shell",
    onSessionLost: () => {
      // The cookie is gone, not the data -- IndexedDB is never touched
      // here, only the timer (inside startSyncing's handleUnauthorized) and
      // the two wake listeners this call owns. Removed before remounting
      // login so a refocus after logout can't fire another runOnce() and
      // start the exact 401 loop this exists to stop.
      document.removeEventListener("visibilitychange", onVisibilityWake);
      window.removeEventListener("focus", onWake);
      // Same reasoning as the two listeners above: a mutation against a
      // still-open card mid-teardown must not resurrect the stopped sync.
      pushSoon = () => {};
      mountLoginScreen();
    },
  });
  handleUnauthorized = lifecycle.handleUnauthorized;

  document.addEventListener("visibilitychange", onVisibilityWake);
  window.addEventListener("focus", onWake);
}

// Shared by boot() (already-authenticated page load) and mountLoginScreen's
// onAuthenticated (a fresh login): both mean "show the shell," and only the
// online case also means "start the sync engine over it." Offline never
// starts one -- screenFor()'s "shell-offline" is the only way `offline` gets
// here true, and that path has no server to sync against anyway.
// Whether the shell currently on screen is the offline one -- the version
// with the banner and no sync engine behind it. Read by reconnect() below,
// which must upgrade that shell exactly once and must never stack a second
// sync engine on top of a working one.
let shellOffline = false;

// "change offline to online while I'm using the app, don't make me reopen it."
//
// The boot probe decides online-or-offline once and nothing revisited it, so
// an app opened on a dead connection stayed in offline mode until it was
// closed and reopened -- even with five bars back.
//
// navigator.onLine is NOT the test. It reports whether there is a network
// interface, not whether this server can be reached: a captive portal, a VPN
// mid-handshake and a hotel wifi splash page all report online. So the event
// is only the prompt to go and ASK, and checkSession's real answer is what
// decides -- the same function and the same screenFor() branch boot() uses,
// rather than a second opinion about what "connected" means.
// The decision, separated from the doing so it can be tested as plain data --
// the same shape screenFor() and syncStatusLabel() already use here.
//
// "none" is the answer to both of the cases that look like they need handling
// and do not: an app that was never offline (the listener fires on every
// window focus), and a probe that still cannot reach the server.
export function reconnectAction(offline, screen) {
  if (!offline) return "none";
  if (screen === "shell-offline") return "none";
  if (screen === "login") return "login";
  return "shell";
}

function reconnect() {
  if (!shellOffline) return;
  checkSession(fetch)
    .then((result) => {
      const action = reconnectAction(shellOffline, screenFor(result));
      if (action === "login") {
        mountLoginScreen();
        return;
      }
      // Remount rather than patch. Going online means starting a sync engine,
      // dropping the banner and re-reading every card from a store that is
      // about to be written to -- which is precisely what enterShell(false)
      // already does, correctly, in one place.
      if (action === "shell") enterShell(false);
    })
    .catch(() => {
      // checkSession rejecting IS the offline answer. Nothing to do but wait.
    });
}

function enterShell(offline) {
  shellOffline = offline;
  shellHandle = mountShell(offline);

  // Registered once for the page's whole lifetime, not once per enterShell()
  // call -- enterShell can run again after a mid-session 401 forces a
  // relogin (wireSync's onSessionLost -> mountLoginScreen -> a fresh
  // onAuthenticated -> enterShell), and a second listener would double-fire
  // every later hash change.
  if (!settingsWired) {
    settingsWired = true;
    window.addEventListener("hashchange", syncOverlaysWithHash);

    // Two prompts, not one, and registered here for the same reason the
    // hashchange listener is: once for the page's lifetime, because
    // enterShell runs again after a relogin or a reconnect.
    //
    // The `online` event is the obvious one. `focus` is the one that actually
    // saves it: a phone that regains signal while the app is backgrounded
    // often never fires `online` to a suspended page, and coming back to it
    // is exactly the moment the answer has changed. Both funnel into
    // reconnect(), which no-ops unless the shell is offline.
    window.addEventListener("online", reconnect);
    window.addEventListener("focus", reconnect);
  }
  // Covers the direct-link case (shot.mjs navigating straight to
  // "/#/settings", per the task brief) as well as a relogin landing back on
  // a hash that was already "#/settings" when the session dropped.
  syncOverlaysWithHash();

  if (!offline) {
    getStore()
      .then((store) => wireSync(store, shellHandle))
      .catch((err) => {
        // Same rejection-handling shape as habitsCard()/tasksCard() above
        // (Task 14 review fix): a failure here (openDb()/deviceId()
        // rejecting) must not be a silent no-op, or the shell would sit
        // there claiming "Syncing…" forever while nothing happens.
        console.error("sync failed to start:", err);
        shellHandle.setSyncStatus(syncStatusLabel("error"));
      });
  }
  return shellHandle;
}

function mountLoginScreen() {
  mountLogin(root, { onAuthenticated: () => enterShell(false), fetchImpl: fetch });
}

// Product requirement: "password lock, but stay signed in via cookies." The
// session cookie is good for 90 days, so a fresh page load must not force
// the password prompt while it's still valid -- checkSession() probes
// GET /api/sessions (session-gated since Task 7) to find out whether the
// cookie is still good, still missing/expired, or unreachable. screenFor()
// (client/core/auth.js) turns that answer into one of three screens --
// "shell", "login", "shell-offline" -- and is unit-tested directly, since
// this file cannot be (no DOM environment; views are verified by
// screenshot). boot() itself stays a thin mount step around that decision
// on purpose: the logic worth pinning with a test already lives in
// screenFor, not here. Neither the "shell" nor the "shell-offline" branch
// touches IndexedDB.
//
// The 401 mid-use case (the session dying while the shell is open) that the
// comment here used to flag as still-unwired is what this task (15A) adds:
// enterShell()'s "shell" branch is the first authenticated call site in
// main.js, and wireSync()'s guardedFetch is what routes a 401 back through
// mountLoginScreen() -- see startSyncing() and wireSync() above.
async function boot() {
  const screen = screenFor(await checkSession(fetch));
  if (screen === "login") {
    mountLoginScreen();
    return;
  }
  enterShell(screen === "shell-offline");
}

// See the guard on `root` above: importing this module (as
// tests/client/boot-sync.test.js does, for syncStatusLabel/startSyncing)
// must not also run the real app -- boot() calls checkSession(fetch), which
// would fire a real, unhandled-rejection-prone network call against a
// relative URL with no page to mount into.
if (typeof document !== "undefined") {
  // Before boot(), not after: the listener has to exist for the first pinch,
  // and boot() awaits a network round-trip before it resolves.
  lockZoom(document);
  boot();
}

// Registers client/sw.js (built to /sw.js by build:sw) so the PWA has a
// controlling worker at all -- without this call nothing in Task 19 ever
// runs: no shell cache, no push handler, no installability. Guarded the
// same way as boot() above (this module is also imported by
// tests/client/boot-sync.test.js under plain node, where `navigator`
// doesn't exist either) and additionally by feature-checking
// "serviceWorker" in navigator, since this codebase adds no polyfills. A
// registration failure is logged, not surfaced to the owner -- the app is
// fully usable without a service worker; it just loses offline caching and
// push until the next successful registration attempt (e.g. a later
// reload).
if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch((err) => {
    console.error("service worker registration failed:", err);
  });
}
