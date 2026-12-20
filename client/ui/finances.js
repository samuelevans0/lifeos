import { key as prefKey, visible } from "../core/account.js";
import { appLink } from "./app-link.js";
// Finances is a dock app. One + button adds a transaction, an account or
// holding, or a recurring bill. The top is balances: net worth, liquid value
// (bank and cash), assets with their gain, bills that have come due, and
// each holding. Below is history: the chart, then every transaction. A hide
// switch masks every figure on this device.

import {
  investmentSummary, createFinanceModel, FinanceValidationError, KINDS, METALS, TXN_KINDS, EVERY,
  priceSymbol, coinTicker, displayName, valueHolding, totals, isLiquid, isPriced, gainOf, CURRENCIES, currencyOf,
} from "../core/finance-model.js";
import { createWalletModel } from "../core/wallet-model.js";
import { makeSortable } from "./dnd.js";

const PRICES_KEY = "finance-prices";
const HIDDEN_KEY = "finance-hidden";
const RANGES = [["1M", 31], ["3M", 92], ["1Y", 366], ["All", Infinity]];
const DAY = 86400000;
const MASK = "$••••••";
const RECENT = 20;

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const usdWhole = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const qty = new Intl.NumberFormat("en-US", { maximumFractionDigits: 8 });
const currencyFormats = new Map();
// An amount in a holding's own currency.
function native(n, currency) {
  if (currency === "USD") return usd.format(n);
  if (!currencyFormats.has(currency)) currencyFormats.set(currency, new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "narrowSymbol" }));
  return currencyFormats.get(currency).format(n);
}
const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const longDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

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

function select(className, label) {
  const node = document.createElement("select");
  node.className = className;
  if (label) node.setAttribute("aria-label", label);
  return node;
}

// Refills a select, keeping its value when that option survives.
function fillSelect(node, options, value = node.value) {
  node.textContent = "";
  for (const [v, text] of options) node.append(new Option(text, v));
  if (options.some(([v]) => v === value)) node.value = value;
}

function button(className, text, type = "button") {
  const node = el("button", className, text);
  node.type = type;
  return node;
}

// The parts every Finances form shares: an error line and Save, Cancel and
// a two-tap Remove.
function formShell() {
  const node = el("form", "finance-form");
  node.hidden = true;
  node.noValidate = true;
  const error = el("p", "finance-form-error");
  error.setAttribute("role", "alert");
  const actions = el("div", "finance-form-actions");
  const save = button("finance-primary", "Save", "submit");
  const cancel = button("finance-button", "Cancel");
  const remove = button("finance-button finance-remove", "Remove");
  actions.append(save, cancel, remove);
  let armed = false;
  return {
    node, error, actions, save, cancel, remove,
    reset(editing, saveLabel) {
      node.reset();
      error.textContent = "";
      armed = false;
      remove.hidden = !editing;
      remove.textContent = "Remove";
      save.textContent = saveLabel;
    },
    // First tap asks, second tap returns true.
    arm() {
      if (armed) return true;
      armed = true;
      remove.textContent = "Remove for good?";
      return false;
    },
    fail(err, fallback) {
      error.textContent = err instanceof FinanceValidationError ? err.message : fallback;
    },
  };
}

function unitWord(holding, n) {
  if (!holding) return "";
  if (holding.kind === "stock") return n === 1 ? "share" : "shares";
  if (holding.kind === "crypto") return holding.symbol;
  return holding.unit === "g" ? "g" : "oz";
}

function dateFromKey(key) {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
}

// Shown under a holding's name: what it is and how its value was reached.
// Hidden mode keeps only what the holding is, since a quantity gives the
// balance away as surely as the dollar figure does.
function holdingDetail(holding, valuation, hidden) {
  if (hidden) return holding.kind === "stock" ? holding.symbol : holding.kind === "crypto" ? coinTicker(holding.symbol) : "";
  const parts = [];
  if (holding.kind === "stock") parts.push(`${holding.symbol} · ${qty.format(holding.quantity)} ${holding.quantity === 1 ? "share" : "shares"}`);
  if (holding.kind === "crypto") parts.push(`${qty.format(holding.quantity)} ${coinTicker(holding.symbol)}`);
  if (holding.kind === "metal") parts.push(`${qty.format(holding.quantity)} ${holding.unit} ${METALS[holding.metal].label.toLowerCase()}`);
  if (!isPriced(holding) && currencyOf(holding) !== "USD") parts.push(`${native(holding.balance ?? 0, currencyOf(holding))} ${currencyOf(holding)}`);
  if (holding.kind === "cd") parts.push(`${holding.rate}% APY`, `matures ${longDate.format(dateFromKey(holding.matures))}`);
  if (holding.kind === "bank" && holding.apy) parts.push(`${holding.apy}% APY`);
  if (valuation.unitPrice !== null) {
    parts.push(`${usd.format(valuation.unitPrice)}${holding.kind === "metal" ? "/oz" : ""}`);
  }
  return parts.join(" · ");
}

export function mountFinances(root, { store, fetchImpl = fetch }) {
  const model = createFinanceModel(store);
  const wallet = createWalletModel(store, model);
  let hidden = false;
  let prices = {};
  let lastFetched = null;
  let refreshing = false;
  let checkedPrices = false;
  let range = "3M";
  let editingId = null;
  let removeArmed = false;
  let holdings = [];
  let snapshots = [], initial = [];
  let txns = [];
  let bills = [];
  let purchases = { unlinked: [], unfinished: [] };
  let showAllTxns = false;
  let kindOrder = Object.keys(KINDS);
  const openWallets = new Set();
  let alive = true;

  root.textContent = "";
  const overlay = el("div", "finance-overlay");
  const panel = el("section", "finance-panel");
  panel.setAttribute("aria-label", "Finances");

  const head = el("header", "finance-head");
  const heading = el("div", "finance-heading");
  heading.append(el("h1", "finance-title", "Finances"));
  const headActions = el("div", "finance-head-actions");
  const hideButton = el("button", "finance-button");
  hideButton.type = "button";
  const plus = button("finance-primary finance-plus", "+");
  plus.setAttribute("aria-label", "Add");
  plus.setAttribute("aria-expanded", "false");
  plus.setAttribute("aria-controls", "finance-add-menu");
  headActions.append(hideButton, ...(visible("wishlist") ? [appLink("wishlist", "wishlist", "Wishlist")] : []), plus, appLink("settings/finances", "settings", "Finance settings"));
  head.append(heading, headActions);

  const addMenu = el("div", "finance-add-menu");
  addMenu.id = "finance-add-menu";
  addMenu.hidden = true;
  const choices = [
    ["Transaction", () => txnForm.open(null)],
    ["Account or holding", () => { closeForms(); form.open(null); }],
    ["Recurring bill", () => billForm.open(null)],
  ];
  // Transactions and bills need an account to come from.
  const needsAccount = [];
  for (const [title, run] of choices) {
    const item = button("finance-add-choice");
    const detail = el("span", "finance-row-detail");
    detail.hidden = true;
    item.append(el("span", "finance-row-name", title), detail);
    item.addEventListener("click", () => { setMenu(false); run(); });
    if (title !== "Account or holding") needsAccount.push([item, detail]);
    addMenu.append(item);
  }
  function setMenu(open) {
    addMenu.hidden = !open;
    plus.setAttribute("aria-expanded", String(open));
    if (!open) return;
    for (const [item, detail] of needsAccount) {
      item.disabled = !holdings.length;
      detail.textContent = "Add an account first";
      detail.hidden = holdings.length > 0;
    }
    addMenu.querySelector("button:not(:disabled)").focus();
  }
  plus.addEventListener("click", () => setMenu(addMenu.hidden));

  const body = el("div", "finance-body");

  // Summary
  const summary = el("section", "finance-summary");
  const netBox = el("div", "finance-figure");
  const netValue = el("output", "finance-figure-value");
  netBox.append(el("p", "finance-label", "Net worth"), netValue);
  const liquidBox = el("div", "finance-figure");
  const liquidValue = el("output", "finance-figure-value");
  liquidBox.append(el("p", "finance-label", "Liquid"), liquidValue);
  const assetsBox = el("div", "finance-figure");
  const assetsValue = el("output", "finance-figure-value");
  const assetsGain = el("p", "finance-gain");
  assetsBox.append(el("p", "finance-label", "Assets"), assetsValue, assetsGain);
  const summaryMeta = el("div", "finance-summary-meta");
  const priceStatus = el("p", "finance-price-status");
  priceStatus.setAttribute("role", "status");
  summaryMeta.append(priceStatus);
  summary.append(netBox, liquidBox, assetsBox, summaryMeta);

  // Bills that have come due, each waiting for Record or Skip.
  const dueSection = el("section", "finance-due");
  dueSection.setAttribute("aria-label", "Bills due");

  // Apple Pay purchases that need an account or an amount.
  const walletSection = el("section", "finance-due finance-wallet-taps");
  walletSection.setAttribute("aria-label", "Apple Pay purchases");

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

  // One line for recurring bills; it opens their list.
  const billsToggle = button("finance-bills-toggle");
  billsToggle.setAttribute("aria-expanded", "false");
  billsToggle.setAttribute("aria-controls", "finance-bills");
  const billList = el("div", "finance-list finance-bills");
  billList.id = "finance-bills";
  billList.hidden = true;
  billsToggle.addEventListener("click", () => {
    billList.hidden = !billList.hidden;
    billsToggle.setAttribute("aria-expanded", String(!billList.hidden));
  });

  // Forms open here, under the totals, whichever + choice opened them.
  const form = buildForm();
  const txnForm = buildTxnForm();
  const billForm = buildBillForm();

  const balancesHead = el("div", "finance-holdings-head");
  balancesHead.append(el("h2", "finance-section-title", "Balances"));
  const list = el("div", "finance-groups");

  const historyTitle = el("div", "finance-holdings-head");
  historyTitle.append(el("h2", "finance-section-title", "History"));
  const txnList = el("div", "finance-list finance-txns");

  const forms = () => [form, txnForm, billForm];
  function closeForms() { forms().forEach((f) => f.close()); }

  // Side by side on a computer, one after the other on a phone.
  const columns = el("div", "finance-columns");
  const balances = el("section", "finance-balances");
  balances.append(balancesHead, list);
  const activity = el("section", "finance-activity");
  activity.append(historyTitle, history, txnList);
  columns.append(balances, activity);

  body.append(form.node, txnForm.node, billForm.node, summary, walletSection, dueSection, billsToggle, billList,
    columns);
  panel.append(head, addMenu, body);
  panel.addEventListener("pointerdown", (e) => {
    if (!addMenu.hidden && !addMenu.contains(e.target) && !plus.contains(e.target)) setMenu(false);
  });
  overlay.append(panel);
  root.append(overlay);

  const money = (n) => (hidden ? MASK : usd.format(n));
  const billMoney = (bill) => (hidden ? MASK : native(bill.amount, currencyOf(holdings.filter((h) => h.id === bill.holding)[0])));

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
      option.append(radio, el("span", "", { "Bank accounts": "Bank", CDs: "CD" }[label] ?? label));
      kindGroup.append(option);
    }

    const symbol = input("finance-input", { type: "text", autocomplete: "off", autocapitalize: "characters", spellcheck: false, maxLength: 15 });
    const symbolField = field("Ticker", symbol);
    // Several coins can share a ticker; Yahoo tells them apart by a numbered
    // id. The choice appears only when the ticker is ambiguous.
    const coinChoice = document.createElement("select");
    coinChoice.className = "finance-input";
    const coinField = field("Which coin", coinChoice);
    coinField.hidden = true;
    let coins = [];
    let lookup = Promise.resolve();
    let lookupSeq = 0;
    let lookupTimer = null;
    let lookedUp = null;
    const typedTicker = () => coinTicker(symbol.value.trim().toUpperCase().replace(/^\$/, ""));
    function findCoins(prefer) {
      clearTimeout(lookupTimer);
      const seq = ++lookupSeq;
      const ticker = typedTicker();
      lookedUp = ticker;
      coins = [];
      coinField.hidden = true;
      if (kind() !== "crypto" || !/^[A-Z0-9]{1,12}$/.test(ticker)) { lookup = Promise.resolve(); return; }
      lookup = fetchImpl(`/api/coins?ticker=${encodeURIComponent(ticker)}`)
        .then((res) => (res.ok ? res.json() : { coins: [] }))
        .catch(() => ({ coins: [] }))
        .then((body) => {
          if (seq !== lookupSeq) return;
          coins = Array.isArray(body.coins) ? body.coins : [];
          coinChoice.replaceChildren(...coins.map((c) => new Option(`${c.name} (${c.id})`, c.id)));
          if (coins.some((c) => c.id === prefer)) coinChoice.value = prefer;
          coinField.hidden = coins.length < 2;
        });
    }
    symbol.addEventListener("input", () => {
      clearTimeout(lookupTimer);
      lookupTimer = setTimeout(() => findCoins(), 350);
    });
    // The id to save: the chosen coin, the only match, or what was typed.
    const coinId = () => (coins.length ? coinChoice.value || coins[0].id : symbol.value);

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
    const apy = input("finance-input", { type: "number", min: "0", max: "100", step: "any", inputMode: "decimal", placeholder: "Optional" });
    const apyField = field("APY %", apy);
    const illiquid = input("", { type: "checkbox" });
    const illiquidField = el("label", "finance-field finance-check");
    illiquidField.append(illiquid, el("span", "finance-label", "Illiquid"));
    const principal = input("finance-input", { type: "number", min: "0", step: "0.01", inputMode: "decimal", placeholder: "Optional" });
    const principalField = field("Starting value", principal);
    const rate = input("finance-input", { type: "number", min: "0", max: "100", step: "any", inputMode: "decimal" });
    const rateField = field("Rate (APY %)", rate);
    const opened = input("finance-input", { type: "date" });
    const openedField = field("Opened (optional)", opened);
    const matures = input("finance-input", { type: "date" });
    const maturesField = field("Matures", matures);
    const current = input("finance-input", { type: "number", min: "0", step: "0.01", inputMode: "decimal" });
    const currentField = field("Current value", current);
    const currency = select("finance-input", "Currency");
    for (const c of CURRENCIES) currency.append(new Option(c, c));
    const currencyField = field("Currency", currency);
    const payTo = select("finance-input", "Pays into");
    const payToField = field("Pays into", payTo);
    let shownCurrent = "";
    const name = input("finance-input", { type: "text", autocomplete: "off", maxLength: 80 });
    const nameField = field("Name", name);
    // Coins given the same name are listed together as one wallet, so the
    // names already in use are offered.
    const walletList = document.createElement("datalist");
    walletList.id = "finance-wallets";
    nameField.append(walletList);
    const manualPrice = input("finance-input", { type: "number", min: "0", step: "any", inputMode: "decimal", placeholder: "Use live price" });
    const manualField = field("Your price", manualPrice);
    const cost = input("finance-input", { type: "number", min: "0", step: "0.01", inputMode: "decimal", placeholder: "Optional, shows your gain" });
    const costField = field("Total paid", cost);
    const error = el("p", "finance-form-error");
    error.setAttribute("role", "alert");
    const actions = el("div", "finance-form-actions");
    const save = el("button", "finance-primary", "Save");
    save.type = "submit";
    const cancel = el("button", "finance-button", "Cancel");
    cancel.type = "button";
    const remove = el("button", "finance-button finance-remove", "Remove");
    remove.type = "button";
    const addTxn = button("finance-button", "Add transaction");
    actions.append(save, cancel, addTxn, remove);
    const fields = el("div", "finance-fields");
    fields.append(symbolField, coinField, metalField, quantityField, balanceField, costField, nameField, manualField,
      principalField, rateField, openedField, maturesField, currentField, payToField, apyField, illiquidField, currencyField);
    const own = el("div", "finance-list finance-own");
    node.append(kindGroup, fields, error, actions, own);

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
      if (k === "crypto") name.setAttribute("list", walletList.id);
      else name.removeAttribute("list");
      quantityField.hidden = !KINDS[k].priced;
      quantityField.firstChild.textContent = k === "stock" ? "Shares" : k === "metal" ? "Weight" : "Amount";
      unit.hidden = k !== "metal";
      balanceField.hidden = KINDS[k].priced || k === "cd";
      for (const f of [principalField, rateField, openedField, maturesField, currentField, payToField]) f.hidden = k !== "cd";
      apyField.hidden = k !== "bank";
      currencyField.hidden = KINDS[k].priced;
      illiquidField.hidden = k !== "bank";
      balanceField.firstChild.textContent = k === "cash" ? "Amount" : "Balance";
      name.placeholder = { stock: "Optional", crypto: "Optional, e.g. Coinbase", metal: "Optional, e.g. Coins in safe", bank: "e.g. Checking", cd: "Optional, e.g. Ally 12-month", cash: "Optional, e.g. Wallet" }[k];
      nameField.firstChild.textContent = k === "bank" ? "Account" : "Name";
      manualField.hidden = !KINDS[k].priced;
      costField.hidden = !KINDS[k].priced;
      manualField.firstChild.textContent = k === "metal" ? "Your price per oz" : "Your price";
    }
    Object.values(kindInputs).forEach((radio) => radio.addEventListener("change", () => { layout(); findCoins(); }));

    function open(holding) {
      editingId = holding?.id ?? null;
      removeArmed = false;
      node.reset();
      error.textContent = "";
      const h = holding || { kind: "stock", unit: "oz", metal: "gold" };
      kindInputs[h.kind].checked = true;
      symbol.value = h.kind === "crypto" ? coinTicker(h.symbol) : h.symbol ?? "";
      metal.value = h.metal ?? "gold";
      unit.value = h.unit ?? "oz";
      quantity.value = h.quantity ?? "";
      balance.value = h.balance ?? "";
      name.value = h.name ?? "";
      walletList.replaceChildren(...walletNames().map((w) => new Option(w)));
      manualPrice.value = h.manualPrice ?? "";
      cost.value = h.cost ?? "";
      apy.value = h.apy ?? "";
      currency.value = currencyOf(h);
      illiquid.checked = h.illiquid === true;
      principal.value = h.principal ?? "";
      rate.value = h.rate ?? "";
      opened.value = h.opened ?? "";
      matures.value = h.matures ?? "";
      shownCurrent = h.kind === "cd" ? String(h.balance) : "";
      current.value = shownCurrent;
      current.placeholder = "Grows from the rate";
      fillSelect(payTo, holdings.filter(isLiquid).map((a) => [a.id, label(a)]), h.payTo ?? "");
      remove.hidden = !holding;
      addTxn.hidden = !holding || h.kind === "cd";
      own.textContent = "";
      const mine = holding ? txns.filter((t) => t.holding === holding.id || t.to === holding.id) : [];
      if (mine.length) {
        own.append(el("h3", "finance-group-title", "Transactions"));
        for (const t of mine) own.append(txnRow(t));
      }
      remove.textContent = "Remove";
      save.textContent = holding ? "Save" : "Add";
      layout();
      findCoins(h.symbol);
      node.hidden = false;
      (KINDS[h.kind].priced && h.kind !== "metal" ? symbol : h.kind === "bank" ? name : h.kind === "metal" ? quantity : balance).focus();
    }

    function closeForm() {
      editingId = null;
      node.hidden = true;
    }
    addTxn.addEventListener("click", () => {
      const id = editingId;
      closeForm();
      txnForm.open(null, id);
    });

    node.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      error.textContent = "";
      if (kind() === "crypto" && typedTicker() !== lookedUp) findCoins();
      await lookup;
      const fieldsIn = {
        kind: kind(), name: name.value, symbol: kind() === "crypto" ? coinId() : symbol.value, metal: metal.value, unit: unit.value,
        quantity: quantity.value, balance: balance.value, manualPrice: manualPrice.value, cost: cost.value,
        apy: apy.value, illiquid: illiquid.checked, principal: principal.value, rate: rate.value,
        opened: opened.value, matures: matures.value, payTo: payTo.value, currency: currency.value,
        current: current.value === shownCurrent ? "" : current.value,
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
      } catch (err) {
        error.textContent = err instanceof FinanceValidationError ? err.message : "Couldn't remove that. Try again.";
      }
    });

    return { node, open, close: closeForm };
  }


  // Deposits, withdrawals and transfers for bank and cash; buys and sells
  // that change only how much of an investment is held.
  function buildTxnForm() {
    const shell = formShell();
    const { node } = shell;
    let editing = null;
    const kindGroup = el("fieldset", "finance-kinds");
    kindGroup.append(el("legend", "finance-label", "Type"));
    const kindInputs = {};
    for (const [kind, { label: text }] of Object.entries(TXN_KINDS)) {
      const option = el("label", "finance-kind");
      const radio = input("finance-kind-radio", { type: "radio", name: "txn-kind", value: kind });
      kindInputs[kind] = radio;
      option.append(radio, el("span", "", text));
      kindGroup.append(option);
    }
    const holding = select("finance-input");
    const holdingField = field("Account", holding);
    const to = select("finance-input");
    const toField = field("To", to);
    const amount = input("finance-input", { type: "number", min: "0", step: "any", inputMode: "decimal" });
    const amountField = field("Amount", amount);
    const paid = input("finance-input", { type: "number", min: "0", step: "0.01", inputMode: "decimal", placeholder: "Optional, shows your gain" });
    const paidField = field("Total paid", paid);
    const date = input("finance-input", { type: "date" });
    const note = input("finance-input", { type: "text", autocomplete: "off", maxLength: 80, placeholder: "Optional, e.g. Paycheck" });
    const fields = el("div", "finance-fields");
    fields.append(holdingField, toField, amountField, paidField, field("Date", date), field("Note", note));
    node.append(kindGroup, fields, shell.error, shell.actions);

    const kind = () => Object.keys(kindInputs).find((k) => kindInputs[k].checked) || "deposit";

    function layout() {
      const k = kind();
      const liquidKind = TXN_KINDS[k].liquid;
      const choices = holdings.filter((h) => (liquidKind ? isLiquid(h) : isPriced(h)));
      fillSelect(holding, choices.map((h) => [h.id, label(h)]));
      holdingField.firstChild.textContent = k === "transfer" ? "From" : liquidKind ? "Account" : "Holding";
      toField.hidden = k !== "transfer";
      paidField.hidden = !["buy", "sell"].includes(k);
      paidField.firstChild.textContent = k === "sell" ? "Sale proceeds" : "Total paid";
      fillSelect(to, holdings.filter((h) => isLiquid(h) && h.id !== holding.value).map((h) => [h.id, label(h)]));
      const h = choices.find((c) => c.id === holding.value);
      amountField.firstChild.textContent = liquidKind ? (h && currencyOf(h) !== "USD" ? `Amount (${currencyOf(h)})` : "Amount")
        : !h ? "Amount"
        : h.kind === "stock" ? "Shares"
          : h.kind === "crypto" ? `Amount of ${h.symbol}`
            : `Weight (${h.unit === "g" ? "grams" : "troy oz"})`;
      shell.error.textContent = choices.length ? "" : liquidKind
        ? "Add a bank account or cash first."
        : "Add a stock, coin or metal first.";
    }
    Object.values(kindInputs).forEach((radio) => radio.addEventListener("change", layout));
    holding.addEventListener("change", layout);

    // txn: the one being edited; holdingId: a holding to start from.
    function open(txn, holdingId) {
      closeForms();
      editing = txn?.id ?? null;
      shell.reset(!!txn, txn ? "Save" : "Add");
      const start = holdings.find((h) => h.id === (txn?.holding ?? holdingId));
      kindInputs[txn?.kind ?? (start && !isLiquid(start) ? "buy" : "withdraw")].checked = true;
      layout();
      // A refill keeps a value only if it is still offered, so the starting
      // holding is applied once the type's choices are in.
      if (start) { holding.value = start.id; layout(); }
      if (txn?.to) to.value = txn.to;
      amount.value = txn?.amount ?? "";
      paid.value = txn?.cost ?? txn?.proceeds ?? "";
      date.value = txn?.date ?? model.today();
      note.value = txn?.note ?? "";
      node.hidden = false;
      node.scrollIntoView({ block: "nearest" });
      amount.focus({ preventScroll: true });
    }
    function close() {
      editing = null;
      node.hidden = true;
    }

    node.addEventListener("submit", async (event) => {
      event.preventDefault();
      shell.save.disabled = true;
      shell.error.textContent = "";
      const fieldsIn = { kind: kind(), holding: holding.value, to: to.value, amount: amount.value, cost: paid.value, proceeds: paid.value, date: date.value, note: note.value };
      try {
        if (editing) await model.updateTransaction(editing, fieldsIn);
        else await model.addTransaction(fieldsIn);
        close();
        await reload();
        await recordSnapshot();
      } catch (err) {
        shell.fail(err, "Couldn't save that. Try again.");
      } finally {
        shell.save.disabled = false;
      }
    });
    shell.cancel.addEventListener("click", close);
    shell.remove.addEventListener("click", async () => {
      if (!shell.arm()) return;
      try {
        await model.removeTransaction(editing);
        close();
        await reload();
        await recordSnapshot();
      } catch (err) {
        shell.fail(err, "Couldn't remove that. Try again.");
      }
    });
    return { node, open, close };
  }

  function buildBillForm() {
    const shell = formShell();
    const { node } = shell;
    let editing = null;
    const name = input("finance-input", { type: "text", autocomplete: "off", maxLength: 80, placeholder: "e.g. Rent" });
    const amount = input("finance-input", { type: "number", min: "0", step: "0.01", inputMode: "decimal" });
    const account = select("finance-input");
    const every = select("finance-input");
    fillSelect(every, Object.entries(EVERY), "month");
    const next = input("finance-input", { type: "date" });
    const fields = el("div", "finance-fields");
    fields.append(field("Name", name), field("Amount", amount), field("Paid from", account),
      field("How often", every), field("Next due", next));
    node.append(fields, shell.error, shell.actions);

    function open(bill) {
      closeForms();
      editing = bill?.id ?? null;
      shell.reset(!!bill, bill ? "Save" : "Add");
      const accounts = holdings.filter(isLiquid);
      fillSelect(account, accounts.map((h) => [h.id, label(h)]), bill?.holding);
      shell.error.textContent = accounts.length ? "" : "Add a bank account or cash first.";
      name.value = bill?.name ?? "";
      amount.value = bill?.amount ?? "";
      every.value = bill?.every ?? "month";
      next.value = bill?.next ?? model.today();
      node.hidden = false;
      node.scrollIntoView({ block: "nearest" });
      name.focus({ preventScroll: true });
    }
    function close() {
      editing = null;
      node.hidden = true;
    }

    node.addEventListener("submit", async (event) => {
      event.preventDefault();
      shell.save.disabled = true;
      shell.error.textContent = "";
      const fieldsIn = { name: name.value, amount: amount.value, holding: account.value, every: every.value, next: next.value };
      try {
        if (editing) await model.updateRecurring(editing, fieldsIn);
        else await model.addRecurring(fieldsIn);
        close();
        await reload();
      } catch (err) {
        shell.fail(err, "Couldn't save that. Try again.");
      } finally {
        shell.save.disabled = false;
      }
    });
    shell.cancel.addEventListener("click", close);
    shell.remove.addEventListener("click", async () => {
      if (!shell.arm()) return;
      try {
        await model.removeRecurring(editing);
        close();
        await reload();
      } catch (err) {
        shell.fail(err, "Couldn't remove that. Try again.");
      }
    });
    return { node, open, close };
  }


  function dayLabel(key) {
    const d = dateFromKey(key);
    return d.getFullYear() === new Date().getFullYear() ? shortDate.format(d) : longDate.format(d);
  }

  // "+$155.20 (+17.3%)"; hidden mode keeps only the percent.
  function gainText(gain, pct) {
    const sign = (n) => (n >= 0 ? "+" : "−");
    const percent = pct === null ? "" : `${sign(pct)}${Math.abs(pct).toFixed(1)}%`;
    if (hidden) return percent;
    return percent ? `${sign(gain)}${usd.format(Math.abs(gain))} (${percent})` : `${sign(gain)}${usd.format(Math.abs(gain))}`;
  }

  const holdingName = (id) => {
    const h = holdings.find((x) => x.id === id);
    return h ? label(h) : "Removed holding";
  };

  // A transaction as a row: the account (or From -> To), the type, date and
  // note, and the signed change. Quantities hide with the money.
  function txnRow(t) {
    const from = holdings.find((h) => h.id === t.holding);
    const row = button("finance-row");
    const account = t.kind === "transfer" ? `${holdingName(t.holding)} to ${holdingName(t.to)}` : holdingName(t.holding);
    const kind = TXN_KINDS[t.kind].label;
    const title = t.note || kind;
    row.setAttribute("aria-label", `Edit ${kind.toLowerCase()}, ${t.note ? `${t.note}, ` : ""}${account}, ${dayLabel(t.date)}`);
    const info = el("span", "finance-row-info");
    info.append(el("span", "finance-row-name", title),
      el("span", "finance-row-detail", [account, dayLabel(t.date)].join(" · ")));
    const sign = t.kind === "transfer" ? "" : TXN_KINDS[t.kind].sign > 0 ? "+" : "−";
    const figure = TXN_KINDS[t.kind].liquid
      ? (hidden ? MASK : `${sign}${native(t.amount, currencyOf(from))}`)
      : (hidden ? "••" : `${sign}${qty.format(t.amount)} ${unitWord(from, t.amount)}`.trim());
    row.append(info, el("span", "finance-row-value", figure));
    row.addEventListener("click", () => txnForm.open(t));
    return row;
  }

  function renderSummary() {
    const t = totals(holdings, prices);
    netValue.textContent = money(t.net);
    liquidValue.textContent = money(t.liquid);
    assetsValue.textContent = money(t.assets);
    history.hidden = localStorage.getItem(prefKey("finance.chart")) === "off";
    assetsGain.replaceChildren();
    if (!hidden && initial.some(isPriced)) {
      for (const [key, label, since] of [["day", "24h", Date.now() - DAY], ["all", "All time", 0]]) {
        if (localStorage.getItem(prefKey("finance." + key)) === "off") continue;
        const { gain, included, total } = investmentSummary(initial, txns, prices, since);
        const coverage = included < total ? " · " + included + "/" + total + " assets" : "";
        const line = el("span", gain == null ? "" : gain >= 0 ? "finance-up" : "finance-down",
          label + " " + (gain == null ? (refreshing ? "Loading…" : since ? "No price history" : "Missing cost or price") : gainText(gain, null) + coverage));
        line.style.display = "block";
        assetsGain.append(line);
      }
    }
    hideButton.textContent = hidden ? "Show" : "Hide";
    hideButton.setAttribute("aria-pressed", String(hidden));
    hideButton.setAttribute("aria-label", hidden ? "Show balances" : "Hide balances");
    panel.classList.toggle("finance-hidden", hidden);
    const notes = [];
    if (checkedPrices && t.missing) notes.push(`${t.missing} without a price, left out of the totals`);
    else if (checkedPrices && t.stale && !refreshing) notes.push(`${t.stale} using the last known price`);
    priceStatus.textContent = notes.join(" · ");
    priceStatus.classList.toggle("finance-warning", notes.length > 0);
  }

  // An unnamed stock or coin takes the market's name for it ("Apple Inc."),
  // so the row does not repeat the ticker already in its detail line.
  function label(holding) {
    if (holding.name) return holding.name;
    const quoted = prices[priceSymbol(holding)]?.name;
    if (quoted && (holding.kind === "stock" || holding.kind === "crypto")) return quoted.replace(/ USD$/, "");
    return displayName(holding);
  }

  // Inside a wallet the shared name is already the heading, so each coin
  // shows its market name.
  function holdingRow(h, v, inWallet = false) {
    const row = pressable("finance-row");
    row.dataset.id = h.id;
    const title = inWallet ? label({ ...h, name: "" }) : label(h);
    row.setAttribute("aria-label", `Edit ${title}`);
    const info = el("span", "finance-row-info");
    info.append(el("span", "finance-row-name", title));
    const detail = holdingDetail(h, v, hidden);
    if (detail) info.append(el("span", "finance-row-detail", detail));
    const tags = el("span", "finance-row-tags");
    if (h.illiquid) tags.append(el("span", "finance-tag", "Illiquid"));
    if (isPriced(h) && h.quantity && h.cost == null && localStorage.getItem(prefKey("finance.all")) !== "off") tags.append(el("span", "finance-tag", "Missing cost"));
    if (v.source === "manual") tags.append(el("span", "finance-tag", "Your price"));
    const word = isPriced(h) ? "price" : "rate";
    if (v.source === "stale" && !refreshing) tags.append(el("span", "finance-tag finance-tag-warn", `Last known ${word}`));
    if (v.source === "missing") tags.append(el("span", "finance-tag finance-tag-bad", `No ${word} found`));
    if (tags.childElementCount) info.append(tags);
    const figure = el("span", "finance-row-figure");
    figure.append(el("span", "finance-row-value", v.value === null ? `No ${isPriced(h) ? "price" : "rate"}` : money(v.value)));
    const g = gainOf(h, prices);
    if (g) {
      const line = el("span", `finance-row-gain ${g.gain > 0 ? "finance-up" : g.gain < 0 ? "finance-down" : ""}`.trim(), gainText(g.gain, g.pct));
      figure.append(line);
    }
    row.append(info, figure);
    onPress(row, row, () => { closeForms(); form.open(h); });
    return row;
  }

  function walletRows(walletName, items) {
    const open = openWallets.has(walletName);
    const coins = el("div", "finance-wallet-coins");
    coins.id = `finance-wallet-${[...walletName].map((c) => c.charCodeAt(0).toString(36)).join("-")}`;
    coins.hidden = !open;
    for (const { h, v } of items) coins.append(holdingRow(h, v, true));
    const row = pressable("finance-row finance-wallet");
    row.setAttribute("aria-expanded", String(open));
    row.setAttribute("aria-controls", coins.id);
    const info = el("span", "finance-row-info");
    const symbols = [...new Set(items.map(({ h }) => coinTicker(h.symbol)))].join(", ");
    info.append(el("span", "finance-row-name", walletName),
      el("span", "finance-row-detail", hidden ? symbols : `${items.length} ${items.length === 1 ? "coin" : "coins"} · ${symbols}`));
    const total = items.reduce((sum, { v }) => sum + (v.value ?? 0), 0);
    const figure = el("span", "finance-row-figure");
    figure.append(el("span", "finance-row-value", money(total)));
    const chevron = el("span", "finance-chevron");
    chevron.setAttribute("aria-hidden", "true");
    row.append(info, figure, chevron);
    // The wallet moves as one: row and coins share an entry in the list.
    const entry = el("div", "finance-wallet-entry");
    entry.dataset.id = `wallet:${walletName.toLowerCase()}`;
    onPress(row, entry, () => {
      const now = coins.hidden;
      coins.hidden = !now;
      row.setAttribute("aria-expanded", String(now));
      if (now) openWallets.add(walletName); else openWallets.delete(walletName);
    });
    entry.append(row, coins);
    makeSortable(coins, { group: `finance-coins-${entry.dataset.id}`, onReorder: () => saveOrder(entry.parentElement) });
    return entry;
  }

  // Rows are not <button>s because the drag code leaves real buttons alone;
  // they act like one for keyboard and screen reader use.
  function pressable(className) {
    const node = el("div", className);
    node.tabIndex = 0;
    node.setAttribute("role", "button");
    return node;
  }

  // A click that ends a drag is not a press. The drag marks the moved
  // element, which for a wallet is its entry rather than the row.
  function onPress(node, moved, run) {
    node.addEventListener("click", () => { if (!moved.dataset.dndSuppressClick) run(); });
    node.addEventListener("keydown", (event) => {
      if (event.target !== node || (event.key !== "Enter" && event.key !== " ")) return;
      event.preventDefault();
      run();
    });
  }

  // Saves one type's order as it now stands on screen, wallets expanded.
  async function saveOrder(entries) {
    const ids = [];
    for (const child of entries.children) {
      if (!child.dataset.id) continue;
      if (child.dataset.id.startsWith("wallet:")) {
        for (const coin of child.querySelector(".finance-wallet-coins").children) ids.push(coin.dataset.id);
      } else ids.push(child.dataset.id);
    }
    try { await model.reorder(ids); } catch { /* the reload below puts it back */ }
    await reload();
  }

  async function saveKindOrder() {
    const shown = [...list.children].map((n) => n.dataset.id).filter(Boolean);
    const rest = kindOrder.filter((k) => !shown.includes(k));
    try { await model.setKindOrder([...shown, ...rest]); } catch { /* reload restores it */ }
    await reload();
  }

  // Coin names already in use, offered when naming a coin.
  function walletNames() {
    return [...new Set(holdings.filter((h) => h.kind === "crypto" && h.name).map((h) => h.name))];
  }

  function renderHoldings() {
    // A price refresh landing mid-drag would rebuild the list out from under
    // the finger; the drop reloads it anyway.
    if (list.querySelector(".dragging")) return;
    list.textContent = "";
    if (!holdings.length) {
      list.append(el("p", "finance-empty", "Use + to add your first balance."));
      return;
    }
    for (const kind of kindOrder) {
      const group = holdings.filter((h) => h.kind === kind);
      if (!group.length) continue;
      const section = el("section", "finance-group");
      section.dataset.id = kind;
      const valued = group.map((h) => ({ h, v: valueHolding(h, prices) }));
      const subtotal = valued.reduce((sum, { v }) => sum + (v.value ?? 0), 0);
      const groupHead = el("div", "finance-group-head");
      groupHead.append(el("h3", "finance-group-title", KINDS[kind].label), el("span", "finance-group-total", money(subtotal)));
      const rows = el("div", "finance-entries");
      section.append(groupHead, rows);
      // Two or more coins with the same name (any case) are one wallet: a
      // row with its total that opens to the coins. It sits where its first
      // coin is.
      const entries = new Map();
      for (const item of valued) {
        const key = kind === "crypto" && item.h.name ? item.h.name.toLowerCase() : item.h.id;
        if (!entries.has(key)) entries.set(key, []);
        entries.get(key).push(item);
      }
      for (const items of entries.values()) {
        if (items.length > 1) rows.append(walletRows(items[0].h.name, items));
        else rows.append(holdingRow(items[0].h, items[0].v));
      }
      makeSortable(rows, { group: `finance-entries-${kind}`, onReorder: () => saveOrder(rows) });
      list.append(section);
    }
    // Sections move by their heading; pressing a row moves the row.
    makeSortable(list, { group: "finance-sections", onReorder: saveKindOrder });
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
        ? "One day of history so far."
        : "No history yet."));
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

  function renderDue() {
    dueSection.textContent = "";
    const today = model.today();
    const due = bills.filter((b) => b.next <= today);
    dueSection.hidden = !due.length;
    if (!due.length) return;
    dueSection.append(el("h2", "finance-group-title", due.length === 1 ? "1 bill due" : `${due.length} bills due`));
    for (const bill of due) {
      const row = el("div", "finance-due-row");
      const info = el("span", "finance-row-info");
      info.append(el("span", "finance-row-name", bill.name),
        el("span", "finance-row-detail", `Due ${dayLabel(bill.next)} · ${holdingName(bill.holding)}`));
      const pay = button("finance-primary", "Record");
      pay.setAttribute("aria-label", `Record ${bill.name} as paid`);
      const skip = button("finance-button", "Skip");
      skip.setAttribute("aria-label", `Skip ${bill.name} this time`);
      const error = el("p", "finance-form-error");
      error.setAttribute("role", "alert");
      const act = async (fn) => {
        pay.disabled = skip.disabled = true;
        try {
          await fn(bill.id);
          await reload();
          await recordSnapshot();
        } catch (err) {
          error.textContent = err instanceof FinanceValidationError ? err.message : "Couldn't do that. Try again.";
          pay.disabled = skip.disabled = false;
        }
      };
      pay.addEventListener("click", () => act(model.payRecurring));
      skip.addEventListener("click", () => act(model.skipRecurring));
      const buttons = el("span", "finance-due-actions");
      buttons.append(pay, skip);
      row.append(info, el("span", "finance-row-value", billMoney(bill)), buttons, error);
      dueSection.append(row);
    }
  }

  // Runs one action on a purchase row, then redraws from what was saved.
  function purchaseAction(controls, error, run) {
    return async () => {
      controls.forEach((c) => { c.disabled = true; });
      error.textContent = "";
      try {
        await run();
        await reload();
        await recordSnapshot();
      } catch (err) {
        error.textContent = err instanceof FinanceValidationError ? err.message : "Couldn't save that. Try again.";
        controls.forEach((c) => { c.disabled = false; });
      }
    };
  }

  function purchaseError() {
    const error = el("p", "finance-form-error");
    error.setAttribute("role", "alert");
    return error;
  }

  // The account chosen for each unlinked card, kept through a redraw.
  const picked = new Map();

  function renderPurchases() {
    // A sync landing mid-entry must not wipe what is being typed.
    if (walletSection.contains(document.activeElement) && document.activeElement.value) return;
    walletSection.textContent = "";
    const { unlinked, unfinished } = purchases;
    walletSection.hidden = !unlinked.length && !unfinished.length;
    if (walletSection.hidden) return;
    walletSection.append(el("h2", "finance-group-title", "Apple Pay"));
    const accounts = holdings.filter(isLiquid).map((h) => [h.id, label(h)]);

    for (const { name, taps } of unlinked) {
      const many = taps.length > 1;
      const row = el("div", "finance-due-row");
      const info = el("span", "finance-row-info");
      info.append(el("span", "finance-row-name", name), el("span", "finance-row-detail", many ? `${taps.length} purchases` : "1 purchase"));
      const known = taps.every((t) => t.amount > 0 && t.currency === "USD");
      const value = el("span", "finance-row-value", known ? money(taps.reduce((sum, t) => sum + (t.refund ? -t.amount : t.amount), 0)) : "");
      const pick = select("finance-input", `Account for ${name}`);
      fillSelect(pick, [["", accounts.length ? "Pick its account" : "Add an account first"], ...accounts, ["off", "Don't log this card"]], picked.get(name) ?? "");
      const error = purchaseError();
      const choice = el("span", "finance-tap-entry");
      const controls = [pick];
      const choose = (className, text, action) => {
        const node = button(className, text);
        node.addEventListener("click", purchaseAction(controls, error, async () => {
          await action();
          picked.delete(name);
        }));
        controls.push(node);
        choice.append(node);
      };
      const showChoice = () => {
        choice.replaceChildren();
        controls.length = 1;
        const holding = pick.value;
        if (holding === "off") {
          choose("finance-primary", "Turn off this card", () => wallet.link(name, null));
        } else if (holding) {
          choose("finance-primary", "Only log new purchases", () => wallet.link(name, holding));
        }
      };
      pick.addEventListener("change", () => {
        picked.set(name, pick.value);
        showChoice();
      });
      showChoice();
      const list = el("ul", "finance-tap-list");
      for (const tap of taps) {
        const line = el("li", "finance-tap");
        const drop = button("finance-button", "Dismiss");
        drop.setAttribute("aria-label", `Dismiss ${tap.merchant}, ${tap.amountText || "no amount"}`);
        drop.addEventListener("click", purchaseAction([drop], error, () => wallet.dismiss(tap)));
        line.append(el("span", "finance-tap-name", `${tap.merchant} · ${dayLabel(tap.date)}`), el("span", "finance-tap-amount", tap.amountText || ""), drop);
        list.append(line);
      }
      row.append(info, value, pick, choice, list, error);
      walletSection.append(row);
    }

    for (const tap of unfinished) {
      const row = el("form", "finance-due-row");
      row.noValidate = true;
      const info = el("span", "finance-row-info");
      info.append(el("span", "finance-row-name", tap.merchant),
        el("span", "finance-row-detail", [tap.refund && "Refund", dayLabel(tap.date), label(tap.account)].filter(Boolean).join(" · ")));
      const amount = input("finance-input", { type: "number", min: "0", step: "0.01", inputMode: "decimal", placeholder: `Amount in ${currencyOf(tap.account)}` });
      amount.setAttribute("aria-label", `Amount in ${currencyOf(tap.account)} at ${tap.merchant}`);
      if (tap.amount > 0 && tap.currency === currencyOf(tap.account)) amount.value = tap.amount;
      const add = button("finance-primary", "Add", "submit");
      const drop = button("finance-button", "Dismiss");
      const error = purchaseError();
      const controls = [amount, add, drop];
      row.addEventListener("submit", (event) => {
        event.preventDefault();
        add.focus();
        purchaseAction(controls, error, () => wallet.finish(tap, amount.value))();
      });
      drop.addEventListener("click", purchaseAction(controls, error, () => wallet.dismiss(tap)));
      const entry = el("span", "finance-tap-entry");
      entry.append(amount, add, drop);
      row.append(info, el("span", "finance-row-value", tap.amountText || ""), entry, error);
      walletSection.append(row);
    }
  }

  function renderTxns() {
    txnList.textContent = "";
    billsToggle.hidden = !bills.length;
    if (!bills.length) billList.hidden = true;
    if (bills.length) {
      const nextBill = bills[0];
      billsToggle.textContent = `${bills.length === 1 ? "1 recurring bill" : `${bills.length} recurring bills`} · next ${nextBill.name}, ${dayLabel(nextBill.next)}`;
    }
    if (holdings.length && !txns.length) {
      txnList.append(el("p", "finance-empty", "No transactions yet."));
    }
    for (const t of showAllTxns ? txns : txns.slice(0, RECENT)) txnList.append(txnRow(t));
    if (txns.length > RECENT) {
      const more = button("finance-text-button", showAllTxns ? "Show recent only" : `Show all ${txns.length}`);
      more.addEventListener("click", () => { showAllTxns = !showAllTxns; renderTxns(); });
      txnList.append(more);
    }

    billList.textContent = "";
    for (const bill of bills) {
      const row = button("finance-row");
      row.setAttribute("aria-label", `Edit ${bill.name}`);
      const info = el("span", "finance-row-info");
      info.append(el("span", "finance-row-name", bill.name),
        el("span", "finance-row-detail", `${EVERY[bill.every]} · ${holdingName(bill.holding)} · next ${dayLabel(bill.next)}`));
      row.append(info, el("span", "finance-row-value", billMoney(bill)));
      row.addEventListener("click", () => billForm.open(bill));
      billList.append(row);
    }
  }

  function renderAll() {
    renderSummary();
    renderPurchases();
    renderDue();
    renderHoldings();
    renderChart();
    renderTxns();
  }

  // Pays out matured CDs and credits monthly interest. Waits for this
  // device's first sync, so a new device never works from half its data.
  async function settle() {
    if (!(await store.meta("cursor"))) return;
    if (await model.settle()) await reload();
  }

  async function reload() {
    await wallet.settle();
    initial = await model.rawHoldings();
    [holdings, snapshots, txns, bills, kindOrder, purchases] = await Promise.all([
      model.holdings(), model.snapshots(), model.transactions(), model.recurring(), model.kindOrder(), wallet.waiting(),
    ]);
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
    checkedPrices = true;
    if (!alive) return;
    const next = { ...prices };
    for (const symbol of symbols) {
      const quote = result?.prices?.[symbol];
      if (quote) next[symbol] = { price: quote.price, dayPrice: quote.dayPrice, asOf: quote.asOf, name: quote.name };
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

  function onKeydown(event) {
    if (event.key !== "Escape") return;
    const open = forms().find((f) => !f.node.hidden);
    if (!addMenu.hidden) { setMenu(false); plus.focus(); } else if (open) open.close();
    else location.hash = "";
  }
  function onSyncApplied() {
    reload().then(settle).catch(() => { priceStatus.textContent = "Couldn't refresh Finances. Reload to try again."; });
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
    await settle();
    await refreshPrices();
  })().catch(() => { priceStatus.textContent = "Couldn't load Finances. Reload to try again."; });

  return () => {
    alive = false;
    document.removeEventListener("keydown", onKeydown);
    window.removeEventListener("samuelos-sync-applied", onSyncApplied);
  };
}
