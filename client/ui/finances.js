// Finances is a dock app: holdings entered by hand, net worth and liquid
// value at the top, a history chart, and a hide switch that masks every
// figure on this device.

import {
  createFinanceModel, FinanceValidationError, KINDS, METALS,
  priceSymbol, displayName, valueHolding, totals,
} from "../core/finance-model.js";

const PRICES_KEY = "finance-prices";
const HIDDEN_KEY = "finance-hidden";
const RANGES = [["1M", 31], ["3M", 92], ["1Y", 366], ["All", Infinity]];
const DAY = 86400000;
const MASK = "$••••••";

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const usdWhole = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const qty = new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 });
const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const longDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const clock = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function input(className, attrs = {}) {
  const node = document.createElement("input");
  node.className = className;
  Object.assign(node, attrs);
  return node;
}

function field(labelText, control, className = "") {
  const wrap = el("label", `finance-field ${className}`.trim());
  wrap.append(el("span", "finance-label", labelText), control);
  return wrap;
}

function dateFromKey(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

// Shown under a holding's name: what it is and how its value was reached.
// Hidden mode keeps only what the holding is, since a quantity gives the
// balance away as surely as the dollar figure does.
function holdingDetail(holding, valuation, hidden) {
  if (hidden) return holding.kind === "stock" || holding.kind === "crypto" ? holding.symbol : "";
  const parts = [];
  if (holding.kind === "stock") parts.push(`${holding.symbol} · ${qty.format(holding.quantity)} ${holding.quantity === 1 ? "share" : "shares"}`);
  if (holding.kind === "crypto") parts.push(`${qty.format(holding.quantity)} ${holding.symbol}`);
  if (holding.kind === "metal") parts.push(`${qty.format(holding.quantity)} ${holding.unit} ${METALS[holding.metal].label.toLowerCase()}`);
  if (valuation.unitPrice !== null) {
    parts.push(`${usd.format(valuation.unitPrice)}${holding.kind === "metal" ? "/oz" : ""}`);
  }
  return parts.join(" · ");
}

export function mountFinances(root, { store, fetchImpl = fetch }) {
  const model = createFinanceModel(store);
  let hidden = false;
  let prices = {};
  let lastFetched = null;
  let refreshing = false;
  let range = "3M";
  let editingId = null;
  let removeArmed = false;
  let holdings = [];
  let snapshots = [];
  let alive = true;

  root.textContent = "";
  const overlay = el("div", "finance-overlay");
  const panel = el("section", "finance-panel");
  panel.setAttribute("aria-label", "Finances");

  const head = el("header", "finance-head");
  const heading = el("div", "finance-heading");
  heading.append(el("p", "finance-kicker", "Personal"), el("h1", "finance-title", "Finances"));
  const headActions = el("div", "finance-head-actions");
  const hideButton = el("button", "finance-button");
  hideButton.type = "button";
  const close = el("button", "finance-button", "Close");
  close.type = "button";
  close.setAttribute("aria-label", "Close Finances");
  close.addEventListener("click", () => { location.hash = ""; });
  headActions.append(hideButton, close);
  head.append(heading, headActions);

  const body = el("div", "finance-body");

  // Summary
  const summary = el("section", "finance-summary");
  const netBox = el("div", "finance-figure");
  const netValue = el("output", "finance-figure-value");
  netBox.append(el("p", "finance-label", "Net worth"), netValue);
  const liquidBox = el("div", "finance-figure");
  const liquidValue = el("output", "finance-figure-value");
  liquidBox.append(el("p", "finance-label", "Liquid"), liquidValue);
  const summaryMeta = el("div", "finance-summary-meta");
  const priceStatus = el("p", "finance-price-status");
  priceStatus.setAttribute("role", "status");
  const refreshButton = el("button", "finance-text-button", "Refresh prices");
  refreshButton.type = "button";
  summaryMeta.append(priceStatus, refreshButton);
  summary.append(netBox, liquidBox, summaryMeta);

  // History
  const history = el("section", "finance-history");
  const historyHead = el("div", "finance-history-head");
  const legend = el("div", "finance-legend");
  legend.append(el("span", "finance-key finance-key-net", "Net"), el("span", "finance-key finance-key-liquid", "Liquid"));
  const rangeGroup = el("div", "finance-ranges");
  rangeGroup.setAttribute("role", "group");
  rangeGroup.setAttribute("aria-label", "Chart range");
  const rangeButtons = RANGES.map(([label]) => {
    const button = el("button", "finance-range", label);
    button.type = "button";
    button.addEventListener("click", () => { range = label; renderChart(); });
    rangeGroup.append(button);
    return button;
  });
  historyHead.append(legend, rangeGroup);
  const readout = el("p", "finance-readout");
  const chartBox = el("div", "finance-chart");
  history.append(historyHead, readout, chartBox);

  // Holdings
  const holdingsHead = el("div", "finance-holdings-head");
  holdingsHead.append(el("h2", "finance-section-title", "Holdings"));
  const addButton = el("button", "finance-primary", "Add");
  addButton.type = "button";
  holdingsHead.append(addButton);
  const form = buildForm();
  const list = el("div", "finance-groups");

  body.append(summary, history, holdingsHead, form.node, list);
  panel.append(head, body);
  overlay.append(panel);
  root.append(overlay);

  const money = (n) => (hidden ? MASK : usd.format(n));

  function buildForm() {
    const node = el("form", "finance-form");
    node.hidden = true;
    node.noValidate = true;
    const kindGroup = el("fieldset", "finance-kinds");
    kindGroup.append(el("legend", "finance-label", "Type"));
    const kindInputs = {};
    for (const [kind, { label }] of Object.entries(KINDS)) {
      const option = el("label", "finance-kind");
      const radio = input("finance-kind-radio", { type: "radio", name: "kind", value: kind });
      kindInputs[kind] = radio;
      option.append(radio, el("span", "", label === "Bank accounts" ? "Bank" : label));
      kindGroup.append(option);
    }

    const symbol = input("finance-input", { type: "text", autocomplete: "off", autocapitalize: "characters", spellcheck: false, maxLength: 15 });
    const symbolField = field("Ticker", symbol);
    const metal = document.createElement("select");
    metal.className = "finance-input";
    for (const [key, { label }] of Object.entries(METALS)) metal.append(new Option(label, key));
    const metalField = field("Metal", metal);
    const quantity = input("finance-input", { type: "number", min: "0", step: "any", inputMode: "decimal" });
    const unit = document.createElement("select");
    unit.className = "finance-input finance-unit";
    unit.setAttribute("aria-label", "Unit");
    unit.append(new Option("troy oz", "oz"), new Option("grams", "g"));
    const quantityRow = el("div", "finance-quantity");
    quantityRow.append(quantity, unit);
    const quantityField = field("Shares", quantityRow);
    const balance = input("finance-input", { type: "number", min: "0", step: "0.01", inputMode: "decimal" });
    const balanceField = field("Balance", balance);
    const name = input("finance-input", { type: "text", autocomplete: "off", maxLength: 80 });
    const nameField = field("Name", name);
    const manualPrice = input("finance-input", { type: "number", min: "0", step: "any", inputMode: "decimal", placeholder: "Use live price" });
    const manualField = field("Your price", manualPrice);
    const liquid = input("check finance-liquid", { type: "checkbox" });
    const liquidField = el("label", "finance-check-field");
    liquidField.append(liquid, el("span", "", "Count as liquid"));
    const error = el("p", "finance-form-error");
    error.setAttribute("role", "alert");
    const actions = el("div", "finance-form-actions");
    const save = el("button", "finance-primary", "Save");
    save.type = "submit";
    const cancel = el("button", "finance-button", "Cancel");
    cancel.type = "button";
    const remove = el("button", "finance-button finance-remove", "Remove");
    remove.type = "button";
    actions.append(save, cancel, remove);
    const fields = el("div", "finance-fields");
    fields.append(symbolField, metalField, quantityField, balanceField, nameField, manualField);
    node.append(kindGroup, fields, liquidField, error, actions);

    function kind() {
      return Object.keys(kindInputs).find((k) => kindInputs[k].checked) || "stock";
    }

    // Shows only the fields the chosen type uses, with labels in its terms.
    function layout() {
      const k = kind();
      symbolField.hidden = !(k === "stock" || k === "crypto");
      symbolField.firstChild.textContent = k === "crypto" ? "Coin" : "Ticker";
      symbol.placeholder = k === "crypto" ? "BTC" : "AAPL";
      metalField.hidden = k !== "metal";
      quantityField.hidden = !KINDS[k].priced;
      quantityField.firstChild.textContent = k === "stock" ? "Shares" : k === "metal" ? "Weight" : "Amount";
      unit.hidden = k !== "metal";
      balanceField.hidden = KINDS[k].priced;
      balanceField.firstChild.textContent = k === "cash" ? "Amount" : "Balance";
      name.placeholder = { stock: "Optional", crypto: "Optional", metal: "Optional, e.g. Coins in safe", bank: "e.g. Checking", cash: "Optional, e.g. Wallet" }[k];
      nameField.firstChild.textContent = k === "bank" ? "Account" : "Name";
      manualField.hidden = !KINDS[k].priced;
      manualField.firstChild.textContent = k === "metal" ? "Your price per oz" : "Your price";
    }
    Object.values(kindInputs).forEach((radio) => radio.addEventListener("change", layout));

    function open(holding) {
      editingId = holding?.id ?? null;
      removeArmed = false;
      node.reset();
      error.textContent = "";
      const h = holding || { kind: "stock", liquid: true, unit: "oz", metal: "gold" };
      kindInputs[h.kind].checked = true;
      symbol.value = h.symbol ?? "";
      metal.value = h.metal ?? "gold";
      unit.value = h.unit ?? "oz";
      quantity.value = h.quantity ?? "";
      balance.value = h.balance ?? "";
      name.value = h.name ?? "";
      manualPrice.value = h.manualPrice ?? "";
      liquid.checked = h.liquid !== false;
      remove.hidden = !holding;
      remove.textContent = "Remove";
      save.textContent = holding ? "Save" : "Add";
      layout();
      node.hidden = false;
      addButton.hidden = true;
      (KINDS[h.kind].priced && h.kind !== "metal" ? symbol : h.kind === "bank" ? name : h.kind === "metal" ? quantity : balance).focus();
    }

    function closeForm() {
      editingId = null;
      node.hidden = true;
      addButton.hidden = false;
    }

    node.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      error.textContent = "";
      const fieldsIn = {
        kind: kind(), name: name.value, symbol: symbol.value, metal: metal.value, unit: unit.value,
        quantity: quantity.value, balance: balance.value, manualPrice: manualPrice.value, liquid: liquid.checked,
      };
      try {
        if (editingId) await model.update(editingId, fieldsIn);
        else await model.add(fieldsIn);
        closeForm();
        await reload();
        refreshPrices();
      } catch (err) {
        error.textContent = err instanceof FinanceValidationError ? err.message : "Couldn't save that. Try again.";
      } finally {
        save.disabled = false;
      }
    });
    cancel.addEventListener("click", closeForm);
    remove.addEventListener("click", async () => {
      if (!removeArmed) { removeArmed = true; remove.textContent = "Remove for good?"; return; }
      try {
        await model.remove(editingId);
        closeForm();
        await reload();
        await recordSnapshot();
      } catch {
        error.textContent = "Couldn't remove that. Try again.";
      }
    });

    return { node, open, close: closeForm };
  }

  addButton.addEventListener("click", () => form.open(null));

  function renderSummary() {
    const t = totals(holdings, prices);
    netValue.textContent = money(t.net);
    liquidValue.textContent = money(t.liquid);
    hideButton.textContent = hidden ? "Show" : "Hide";
    hideButton.setAttribute("aria-pressed", String(hidden));
    hideButton.setAttribute("aria-label", hidden ? "Show balances" : "Hide balances");
    panel.classList.toggle("finance-hidden", hidden);
    const notes = [];
    if (refreshing) notes.push("Updating prices…");
    else if (lastFetched) notes.push(`Prices at ${clock.format(lastFetched)}`);
    if (t.missing) notes.push(`${t.missing} without a price, left out of the totals`);
    else if (t.stale && !refreshing) notes.push(`${t.stale} using the last known price`);
    priceStatus.textContent = notes.join(" · ");
    priceStatus.classList.toggle("finance-warning", !!(t.missing || t.stale));
    refreshButton.disabled = refreshing;
    refreshButton.hidden = !holdings.some((h) => priceSymbol(h));
  }

  // An unnamed stock or coin takes the market's name for it ("Apple Inc."),
  // so the row does not repeat the ticker already in its detail line.
  function label(holding) {
    if (holding.name) return holding.name;
    const quoted = prices[priceSymbol(holding)]?.name;
    if (quoted && (holding.kind === "stock" || holding.kind === "crypto")) return quoted.replace(/ USD$/, "");
    return displayName(holding);
  }

  function renderHoldings() {
    list.textContent = "";
    if (!holdings.length) {
      list.append(el("p", "finance-empty", "Nothing here yet. Add a stock, coin, metal, account or cash to start your totals."));
      return;
    }
    for (const kind of Object.keys(KINDS)) {
      const group = holdings.filter((h) => h.kind === kind);
      if (!group.length) continue;
      const section = el("section", "finance-group");
      const valued = group.map((h) => ({ h, v: valueHolding(h, prices) }));
      const subtotal = valued.reduce((sum, { v }) => sum + (v.value ?? 0), 0);
      const groupHead = el("div", "finance-group-head");
      groupHead.append(el("h3", "finance-group-title", KINDS[kind].label), el("span", "finance-group-total", money(subtotal)));
      section.append(groupHead);
      for (const { h, v } of valued) {
        const row = el("button", "finance-row");
        row.type = "button";
        row.setAttribute("aria-label", `Edit ${label(h)}`);
        const info = el("span", "finance-row-info");
        info.append(el("span", "finance-row-name", label(h)));
        const detail = holdingDetail(h, v, hidden);
        if (detail) info.append(el("span", "finance-row-detail", detail));
        const tags = el("span", "finance-row-tags");
        if (!h.liquid) tags.append(el("span", "finance-tag", "Not liquid"));
        if (v.source === "manual") tags.append(el("span", "finance-tag", "Your price"));
        if (v.source === "stale" && !refreshing) tags.append(el("span", "finance-tag finance-tag-warn", "Last known price"));
        if (v.source === "missing") tags.append(el("span", "finance-tag finance-tag-bad", "No price found"));
        if (tags.childElementCount) info.append(tags);
        row.append(info, el("span", "finance-row-value", v.value === null ? "—" : money(v.value)));
        row.addEventListener("click", () => form.open(h));
        section.append(row);
      }
      list.append(section);
    }
  }

  // Step line: a value holds until the next snapshot, which is what the
  // balance actually did on days the app was not opened.
  function renderChart() {
    rangeButtons.forEach((button, i) => {
      const on = RANGES[i][0] === range;
      button.classList.toggle("finance-range-active", on);
      button.setAttribute("aria-pressed", String(on));
    });
    chartBox.textContent = "";
    const days = RANGES.find(([label]) => label === range)[1];
    const cutoff = Date.now() - days * DAY;
    const points = snapshots
      .map((s) => ({ ...s, t: dateFromKey(s.date).getTime() }))
      .filter((s) => s.t >= cutoff);
    if (points.length < 2) {
      readout.textContent = "";
      chartBox.append(el("p", "finance-empty", snapshots.length
        ? "The line starts once there are two days of totals. Check back tomorrow."
        : "Your history starts when you add your first holding."));
      return;
    }
    const W = 600;
    const H = 180;
    const PAD = 8;
    const t0 = points[0].t;
    const t1 = points[points.length - 1].t;
    const values = points.flatMap((p) => [p.net, p.liquid]);
    let lo = Math.min(...values);
    let hi = Math.max(...values);
    if (hi === lo) { hi += 1; lo -= 1; }
    const x = (t) => ((t - t0) / (t1 - t0)) * W;
    const y = (v) => PAD + (1 - (v - lo) / (hi - lo)) * (H - PAD * 2);
    const path = (key) => points.map((p, i) => (i === 0
      ? `M${x(p.t).toFixed(1)},${y(p[key]).toFixed(1)}`
      : `H${x(p.t).toFixed(1)}V${y(p[key]).toFixed(1)}`)).join("");

    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("class", "finance-svg");
    svg.setAttribute("role", "img");
    for (const key of ["liquid", "net"]) {
      const line = document.createElementNS(ns, "path");
      line.setAttribute("d", path(key));
      line.setAttribute("class", `finance-line finance-line-${key}`);
      svg.append(line);
    }
    const cursor = document.createElementNS(ns, "line");
    cursor.setAttribute("class", "finance-cursor");
    cursor.setAttribute("y1", "0");
    cursor.setAttribute("y2", String(H));
    cursor.style.display = "none";
    svg.append(cursor);

    const first = points[0];
    const last = points[points.length - 1];
    const change = last.net - first.net;
    const pct = first.net ? (change / first.net) * 100 : 0;
    const rangeLabel = range === "All" ? "since you started" : `over ${range}`;
    const summaryText = hidden
      ? `Net worth ${rangeLabel}`
      : `${change >= 0 ? "+" : "−"}${usd.format(Math.abs(change))} (${pct >= 0 ? "+" : "−"}${Math.abs(pct).toFixed(1)}%) ${rangeLabel}`;
    readout.textContent = summaryText;
    readout.classList.toggle("finance-up", !hidden && change > 0);
    readout.classList.toggle("finance-down", !hidden && change < 0);
    svg.setAttribute("aria-label", `Net worth and liquid value from ${longDate.format(first.t)} to ${longDate.format(last.t)}. ${summaryText}.`);

    function show(clientX) {
      const box = svg.getBoundingClientRect();
      const target = t0 + ((clientX - box.left) / box.width) * (t1 - t0);
      let nearest = points[0];
      for (const p of points) if (p.t <= target) nearest = p;
      cursor.setAttribute("x1", String(x(nearest.t)));
      cursor.setAttribute("x2", String(x(nearest.t)));
      cursor.style.display = "";
      readout.classList.remove("finance-up", "finance-down");
      readout.textContent = `${longDate.format(nearest.t)} · Net ${money(nearest.net)} · Liquid ${money(nearest.liquid)}`;
    }
    function reset() {
      cursor.style.display = "none";
      readout.textContent = summaryText;
      readout.classList.toggle("finance-up", !hidden && change > 0);
      readout.classList.toggle("finance-down", !hidden && change < 0);
    }
    svg.addEventListener("pointermove", (e) => show(e.clientX));
    svg.addEventListener("pointerdown", (e) => show(e.clientX));
    svg.addEventListener("pointerleave", reset);

    const axis = el("div", "finance-axis");
    axis.append(el("span", "", shortDate.format(first.t)), el("span", "", shortDate.format(last.t)));
    const scale = el("div", "finance-scale");
    scale.append(el("span", "", hidden ? "" : usdWhole.format(hi)), el("span", "", hidden ? "" : usdWhole.format(lo)));
    chartBox.append(scale, svg, axis);
  }

  function renderAll() {
    renderSummary();
    renderHoldings();
    renderChart();
  }

  async function reload() {
    [holdings, snapshots] = await Promise.all([model.holdings(), model.snapshots()]);
    if (alive) renderAll();
  }

  // An empty app has no history to record; a $0 day would drag the chart's
  // scale to zero before the first holding exists.
  async function recordSnapshot() {
    if (!holdings.length) return;
    if (await model.recordSnapshot(totals(holdings, prices))) {
      snapshots = await model.snapshots();
      if (alive) renderChart();
    }
  }

  async function refreshPrices() {
    const symbols = [...new Set(holdings
      .filter((h) => !Number.isFinite(h.manualPrice))
      .map(priceSymbol)
      .filter(Boolean))];
    if (!symbols.length) { await recordSnapshot(); return; }
    if (refreshing) return;
    refreshing = true;
    renderSummary();
    let result = null;
    try {
      const res = await fetchImpl(`/api/prices?symbols=${encodeURIComponent(symbols.join(","))}`);
      if (res.ok) result = await res.json();
    } catch {
      result = null;
    }
    refreshing = false;
    if (!alive) return;
    const next = { ...prices };
    for (const symbol of symbols) {
      const quote = result?.prices?.[symbol];
      if (quote) next[symbol] = { price: quote.price, asOf: quote.asOf, name: quote.name };
      else if (next[symbol]) next[symbol] = { ...next[symbol], stale: true };
    }
    prices = next;
    if (result) {
      lastFetched = Date.now();
      try { await store.setMeta(PRICES_KEY, { prices, lastFetched }); } catch { /* the in-memory copy still renders */ }
    }
    renderAll();
    if (!result) priceStatus.textContent = "Couldn't reach the price service. Showing the last known prices.";
    else await recordSnapshot();
  }

  hideButton.addEventListener("click", () => {
    hidden = !hidden;
    renderAll();
    store.setMeta(HIDDEN_KEY, hidden).catch(() => {});
  });
  refreshButton.addEventListener("click", refreshPrices);

  function onKeydown(event) {
    if (event.key !== "Escape") return;
    if (!form.node.hidden) form.close();
    else location.hash = "";
  }
  function onSyncApplied() {
    reload().catch(() => { priceStatus.textContent = "Couldn't refresh Finances. Reload to try again."; });
  }
  document.addEventListener("keydown", onKeydown);
  window.addEventListener("samuelos-sync-applied", onSyncApplied);

  (async () => {
    const [savedHidden, saved] = await Promise.all([store.meta(HIDDEN_KEY), store.meta(PRICES_KEY)]);
    hidden = savedHidden === true;
    if (saved?.prices) {
      // Last session's prices count as stale until this session's refresh
      // confirms them, so an offline open never claims to be current.
      prices = Object.fromEntries(Object.entries(saved.prices).map(([k, v]) => [k, { ...v, stale: true }]));
      lastFetched = saved.lastFetched ?? null;
    }
    await reload();
    await refreshPrices();
  })().catch(() => { priceStatus.textContent = "Couldn't load Finances. Reload to try again."; });

  return () => {
    alive = false;
    document.removeEventListener("keydown", onKeydown);
    window.removeEventListener("samuelos-sync-applied", onSyncApplied);
  };
}
