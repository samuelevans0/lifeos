// The address pane: tear-off address tabs (the Console table's signature
// detail for Temp Mail), a "+" to mint a named address, tap-to-select, tap-
// to-delete with a two-step confirm (same pattern as calendar's Settings
// section "Remove" button). No store/IndexedDB involvement -- this talks
// straight to /api/tempmail/addresses (design doc §2).

export function addressDisplayName(addr) {
  return addr.label || addr.localPart;
}

export function sortAddressesNewestFirst(addresses) {
  return [...addresses].sort((a, b) => b.createdAt - a.createdAt);
}

// Largest sensible unit, matching a countdown a person reads at a glance
// rather than a precise duration. "urgent" (under an hour left, or already
// expired) drives the --warn/--bad coloring in app.css -- reusing the
// Console chassis's existing status language rather than inventing a
// fourth color, per the design doc's §7.1 amendment.
export function formatExpiry(expiresAt, nowSec = Math.floor(Date.now() / 1000)) {
  const remaining = expiresAt - nowSec;
  if (remaining <= 0) return { text: "expired", urgent: true };
  const days = Math.floor(remaining / 86400);
  if (days >= 1) return { text: `expires in ${days}d`, urgent: false };
  const hours = Math.floor(remaining / 3600);
  if (hours >= 1) return { text: `expires in ${hours}h`, urgent: false };
  const minutes = Math.max(1, Math.floor(remaining / 60));
  return { text: `expires in ${minutes}m`, urgent: true };
}

// Extending re-arms the timer from now, in hours -- a fixed, obvious
// increment rather than a free-text field for the common "give it more
// time" gesture. A precise custom expiry isn't exposed in the UI (the API
// accepts any expiresAt value, per the design doc §5, but the address pane
// only ever sends this one shape) -- YAGNI until Samuel asks for finer
// control than "extend by a day."
const EXTEND_HOURS = 24;

async function fetchJson(fetchImpl, path, init) {
  const res = await fetchImpl(path, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
  return body;
}

export function mountAddressPane(el, { fetchImpl = fetch, onSelect, selectedId = null } = {}) {
  el.textContent = "";
  el.className = "tm-address-pane";

  const list = document.createElement("div");
  list.className = "tm-address-list";

  const addRow = document.createElement("form");
  addRow.className = "tm-address-add";
  const addInput = document.createElement("input");
  addInput.type = "text";
  addInput.className = "tm-address-add-input";
  addInput.placeholder = "new-address";
  addInput.autocomplete = "off";
  addInput.spellcheck = false;
  const addHoursInput = document.createElement("input");
  addHoursInput.type = "number";
  addHoursInput.min = "1";
  addHoursInput.max = "720";
  addHoursInput.className = "tm-address-add-hours";
  addHoursInput.placeholder = "24h";
  addHoursInput.setAttribute("aria-label", "Expires after this many hours (defaults to the account setting)");
  const addButton = document.createElement("button");
  addButton.type = "submit";
  addButton.className = "tm-address-add-button";
  addButton.textContent = "+";
  addButton.setAttribute("aria-label", "Mint a new temp address");
  const addError = document.createElement("p");
  addError.className = "tm-address-error";
  addRow.append(addInput, addHoursInput, addButton);

  el.append(list, addRow, addError);

  let current = selectedId;
  let armedDeleteId = null;

  function renderRow(addr) {
    const tab = document.createElement("div");
    tab.className = "tm-address-tab";
    if (addr.id === current) tab.classList.add("tm-address-tab-active");

    const main = document.createElement("button");
    main.type = "button";
    main.className = "tm-address-tab-main";
    const name = document.createElement("span");
    name.className = "tm-address-tab-name";
    name.textContent = addressDisplayName(addr);
    main.append(name);
    if (addr.unreadCount > 0) {
      const badge = document.createElement("span");
      badge.className = "tm-address-tab-badge";
      badge.textContent = String(addr.unreadCount);
      main.append(badge);
    }
    main.addEventListener("click", async () => {
      current = addr.id;
      onSelect(addr.id);
      try {
        await refresh();
      } catch (err) {
        rowError.textContent = err.message;
      }
    });

    const expiry = formatExpiry(addr.expiresAt);
    const expiryLine = document.createElement("span");
    expiryLine.className = "tm-address-tab-expiry" + (expiry.urgent ? " tm-address-tab-expiry-urgent" : "");
    expiryLine.textContent = expiry.text;
    main.append(expiryLine);

    const rowError = document.createElement("span");
    rowError.className = "tm-address-tab-error";

    const extend = document.createElement("button");
    extend.type = "button";
    extend.className = "tm-address-tab-extend";
    extend.textContent = `+${EXTEND_HOURS}h`;
    extend.setAttribute("aria-label", `Extend ${addressDisplayName(addr)} by ${EXTEND_HOURS} hours`);
    extend.addEventListener("click", async (e) => {
      e.stopPropagation();
      extend.disabled = true;
      rowError.textContent = "";
      try {
        const nowSec = Math.floor(Date.now() / 1000);
        await fetchJson(fetchImpl, `/api/tempmail/addresses/${addr.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ expiresAt: nowSec + EXTEND_HOURS * 3600 }),
        });
        await refresh();
      } catch (err) {
        rowError.textContent = err.message;
      } finally {
        extend.disabled = false;
      }
    });

    const del = document.createElement("button");
    del.type = "button";
    del.className = "tm-address-tab-delete";
    del.textContent = armedDeleteId === addr.id ? "Sure?" : "×";
    del.setAttribute("aria-label", `Delete ${addressDisplayName(addr)}`);
    del.addEventListener("click", async (e) => {
      e.stopPropagation();
      if (armedDeleteId !== addr.id) {
        armedDeleteId = addr.id;
        try {
          await refresh();
        } catch (err) {
          rowError.textContent = err.message;
        }
        return;
      }
      del.disabled = true;
      rowError.textContent = "";
      try {
        await fetchJson(fetchImpl, `/api/tempmail/addresses/${addr.id}`, { method: "DELETE" });
        if (current === addr.id) { current = null; onSelect(null); }
        armedDeleteId = null;
        await refresh();
      } catch (err) {
        rowError.textContent = err.message;
      } finally {
        del.disabled = false;
      }
    });

    tab.append(main, extend, del, rowError);
    return tab;
  }

  async function refresh() {
    const { addresses } = await fetchJson(fetchImpl, "/api/tempmail/addresses");
    const sorted = sortAddressesNewestFirst(addresses);
    list.textContent = "";
    if (sorted.length === 0) {
      const empty = document.createElement("p");
      empty.className = "tm-address-empty";
      empty.textContent = "No addresses yet. Mint one, or wait for mail to arrive.";
      list.append(empty);
    } else {
      for (const addr of sorted) list.append(renderRow(addr));
    }
    return sorted;
  }

  addRow.addEventListener("submit", async (e) => {
    e.preventDefault();
    addError.textContent = "";
    addButton.disabled = true;
    try {
      const local = addInput.value.trim().toLowerCase();
      const body = { localPart: local };
      if (addHoursInput.value) body.expiryHours = Number(addHoursInput.value);
      const made = await fetchJson(fetchImpl, "/api/tempmail/addresses", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      addInput.value = "";
      addHoursInput.value = "";
      current = made.id;
      onSelect(made.id);
      await refresh();
    } catch (err) {
      addError.textContent = err.message;
    } finally {
      addButton.disabled = false;
    }
  });

  refresh().catch((err) => {
    list.textContent = "";
    const error = document.createElement("p");
    error.className = "tm-address-error";
    error.textContent = "Couldn't load addresses. Reload to try again.";
    list.append(error);
    console.error("address pane failed to load:", err);
  });

  return { refresh, destroy() {} };
}
