// Settings > Apple Pay: the address and key an iPhone Shortcuts automation
// needs, and which account each card spends from (src/api/wallet.js).
import { createFinanceModel, displayName, isLiquid } from "../core/finance-model.js";
import { createWalletModel } from "../core/wallet-model.js";
import { section } from "./settings-section.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className, text) {
  const node = el("button", className, text);
  node.type = "button";
  return node;
}

function copyRow(label, value) {
  const row = el("div", "settings-field");
  const id = `wallet-${label.toLowerCase()}`;
  const name = el("label", "settings-label", label);
  name.htmlFor = id;
  const line = el("div", "settings-copy");
  const box = el("input", "settings-input");
  box.id = id;
  box.type = "text";
  box.readOnly = true;
  box.value = value;
  const copy = button("settings-action", "Copy");
  copy.setAttribute("aria-label", `Copy ${label.toLowerCase()}`);
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(value);
      copy.textContent = "Copied";
    } catch {
      box.select();
    }
  });
  line.append(box, copy);
  row.append(name, line);
  return row;
}

export function buildWalletSection(fetchImpl, store) {
  const wrap = section("Apple Pay");
  wrap.dataset.section = "apple-pay";
  const wallet = createWalletModel(store, createFinanceModel(store));

  const state = el("p", "settings-row-meta");
  const keyBox = el("div", "settings-form");
  const actions = el("div", "settings-actions");
  const connect = button("settings-submit", "Connect");
  const disconnect = button("settings-action", "Disconnect");
  const cardList = el("div", "settings-list");
  const status = el("p", "settings-error");
  status.setAttribute("role", "status");
  connect.hidden = disconnect.hidden = true;
  actions.append(connect, disconnect);
  wrap.append(state, keyBox, actions, status, cardList);

  // A second tap confirms what would stop the phone's automation.
  let armed = null;
  function arm(node, text) {
    if (armed === node) return true;
    showButtons(true);
    armed = node;
    node.textContent = text;
    return false;
  }

  function showButtons(connected) {
    armed = null;
    connect.hidden = false;
    disconnect.hidden = !connected;
    connect.className = connected ? "settings-action" : "settings-submit";
    connect.textContent = connected ? "New key" : "Connect";
    disconnect.textContent = "Disconnect";
  }

  let connected = false;
  async function refresh() {
    const res = await fetchImpl("/api/wallet/key");
    if (!res.ok) throw new Error("status");
    const data = await res.json();
    connected = data.connected;
    state.textContent = !connected ? "" : data.lastUsedAt ? `Last purchase ${new Date(data.lastUsedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}` : "No purchases yet";
    state.hidden = !connected;
    showButtons(connected);
  }

  async function act(run) {
    status.textContent = "";
    connect.disabled = disconnect.disabled = true;
    try {
      await run();
      await refresh();
    } catch {
      status.textContent = "Could not reach the server. Try again.";
    } finally {
      connect.disabled = disconnect.disabled = false;
    }
  }

  connect.addEventListener("click", () => {
    if (connected && !arm(connect, "Replace the old key?")) return;
    act(async () => {
      const res = await fetchImpl("/api/wallet/key", { method: "POST" });
      if (!res.ok) throw new Error("key");
      const { key } = await res.json();
      keyBox.replaceChildren(copyRow("Address", `${location.origin}/api/wallet`), copyRow("Key", key),
        el("p", "settings-row-meta", "JSON fields: key, amount, merchant, card"));
    });
  });
  disconnect.addEventListener("click", () => {
    if (!arm(disconnect, "Disconnect?")) return;
    act(async () => {
      const res = await fetchImpl("/api/wallet/key", { method: "DELETE" });
      if (!res.ok) throw new Error("disconnect");
      keyBox.replaceChildren();
    });
  });

  async function refreshCards() {
    const [cards, holdings] = await Promise.all([wallet.cards(), createFinanceModel(store).holdings()]);
    const accounts = holdings.filter(isLiquid);
    cardList.replaceChildren(...cards.map((card) => {
      const row = el("div", "settings-row");
      const info = el("div", "settings-row-info");
      info.append(el("span", "settings-row-name", card.name));
      const pick = el("select", "settings-select");
      pick.setAttribute("aria-label", `Account for ${card.name}`);
      for (const h of accounts) pick.append(new Option(displayName(h), h.id));
      pick.append(new Option("Don't log this card", "off"));
      const linked = accounts.some((h) => h.id === card.holding);
      if (!linked && !card.ignore) pick.prepend(new Option("Pick its account", ""));
      pick.value = linked ? card.holding : card.ignore ? "off" : "";
      pick.addEventListener("change", async () => {
        if (!pick.value) return;
        status.textContent = "";
        try {
          await wallet.link(card.name, pick.value === "off" ? null : pick.value);
        } catch {
          status.textContent = "Couldn't save that. Try again.";
        }
        await refreshCards();
      });
      row.append(info, pick);
      return row;
    }));
  }

  refresh().catch(() => { status.textContent = "Can't reach the server to check Apple Pay."; });
  refreshCards().catch(() => { status.textContent = "Couldn't load your cards."; });
  return wrap;
}
