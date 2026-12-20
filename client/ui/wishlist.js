import { key as prefKey } from "../core/account.js";
import { appLink } from "./app-link.js";
// Wishlist is a direct dock app rather than Settings: it should be just as
// quick to capture a purchase idea as it is to check a task off.

import { createWishlistModel, WishlistValidationError } from "../core/wishlist-model.js";
import { makeSortable } from "./dnd.js";
import { lineIcon } from "./line-icon.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function formatWishlistPrice(price) {
  return price === null || price === undefined
    ? ""
    : new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" }).format(price);
}

function calculatorTags(value) {
  return [...new Set(String(value || "").split(",").map((tag) => tag.trim().toLocaleLowerCase()).filter(Boolean))];
}

// The calculator deliberately considers only the active wishlist. Bought
// things are history, not money still needed for the list.
export function calculateWishlistTotal(items, { includeTags = "", excludeTags = "", adjustment = "" } = {}) {
  const included = calculatorTags(includeTags);
  const excluded = calculatorTags(excludeTags);
  const extra = adjustment === "" ? 0 : Number(adjustment);
  if (!Number.isFinite(extra)) throw new Error("Use a valid adjustment.");
  const matched = items.filter((item) => {
    if (item.purchased) return false;
    const tags = new Set((item.tags || []).map((tag) => String(tag).toLocaleLowerCase()));
    return (!included.length || included.some((tag) => tags.has(tag)))
      && !excluded.some((tag) => tags.has(tag));
  });
  const priced = matched.filter((item) => Number.isFinite(item.price));
  const cents = priced.reduce((total, item) => total + Math.round(item.price * 100), 0) + Math.round(extra * 100);
  return {
    total: cents / 100,
    matchedCount: matched.length,
    unpricedCount: matched.length - priced.length,
  };
}

function linkLabel(link) {
  try { return new URL(link).hostname.replace(/^www\./, ""); }
  catch { return "Open link"; }
}

export function mountWishlist(root, { store }) {
  const model = createWishlistModel(store);
  let editingId = null;
  let removeArmed = false;

  root.textContent = "";
  const overlay = el("div", "wishlist-overlay");
  const panel = el("section", "wishlist-panel");
  const head = el("header", "wishlist-head");
  const heading = el("div", "wishlist-heading");
  heading.append(el("h1", "wishlist-title", "Wishlist"));
  head.append(appLink("finances", "back", "Back to Finances"), heading, appLink("settings/wishlist", "settings", "Wishlist settings"));

  const body = el("div", "wishlist-body");
  const composer = el("form", "wishlist-composer");
  const name = document.createElement("input");
  name.className = "wishlist-input wishlist-name-input";
  name.name = "name";
  name.placeholder = "What do you want?";
  name.maxLength = 120;
  name.autocomplete = "off";
  name.setAttribute("aria-label", "Item name");
  const price = document.createElement("input");
  price.className = "wishlist-input wishlist-price-input";
  price.name = "price";
  price.type = "number";
  price.min = "0";
  price.max = "1000000";
  price.step = "0.01";
  price.inputMode = "decimal";
  price.placeholder = "Price";
  price.setAttribute("aria-label", "Price in dollars");
  const link = document.createElement("input");
  link.className = "wishlist-input wishlist-link-input";
  link.name = "link";
  // Browser `type=url` blocks `store.com/item` before submit, even though
  // the model deliberately turns that common phone-paste form into https.
  // Keep the mobile URL keyboard without delegating validation to the browser.
  link.type = "text";
  link.placeholder = "Link";
  link.autocomplete = "url";
  link.inputMode = "url";
  link.setAttribute("aria-label", "Website link");
  const tags = document.createElement("input");
  tags.className = "wishlist-input wishlist-tags-input";
  tags.name = "tags";
  tags.type = "text";
  tags.placeholder = "Tags, with commas";
  tags.autocomplete = "off";
  tags.setAttribute("aria-label", "Tags, separated by commas");
  const submit = el("button", "wishlist-submit", "Add");
  submit.type = "submit";
  const cancel = el("button", "wishlist-cancel", "Cancel");
  cancel.type = "button";
  const remove = el("button", "wishlist-cancel wishlist-remove", "Remove");
  remove.type = "button";
  // A name and Enter is enough to add something. The rest appears once there
  // is a name to attach it to.
  const more = el("div", "wishlist-composer-more");
  more.append(price, link, tags);
  const editActions = el("div", "wishlist-composer-edit");
  editActions.append(cancel, remove);
  const showMore = () => { more.hidden = !editingId && !name.value.trim(); };
  editActions.hidden = true;
  more.hidden = true;
  name.addEventListener("input", showMore);
  composer.append(name, submit, more, editActions);

  const status = el("p", "wishlist-status");
  status.setAttribute("role", "status");
  const calculator = el("section", "wishlist-calculator");
  calculator.append(el("p", "wishlist-calculator-kicker", "Wanted total"));
  const calculatorTotal = el("output", "wishlist-calculator-total", "$0.00");
  calculatorTotal.setAttribute("aria-live", "polite");
  const calculatorDetail = el("p", "wishlist-calculator-detail");
  const calculatorInputs = el("div", "wishlist-calculator-inputs");
  const includeTags = document.createElement("input");
  includeTags.className = "wishlist-input";
  includeTags.placeholder = "Include tags";
  includeTags.setAttribute("aria-label", "Only include items with these tags");
  const excludeTags = document.createElement("input");
  excludeTags.className = "wishlist-input";
  excludeTags.placeholder = "Exclude tags";
  excludeTags.setAttribute("aria-label", "Exclude items with these tags");
  const adjustment = document.createElement("input");
  adjustment.className = "wishlist-input wishlist-adjustment-input";
  adjustment.type = "number";
  adjustment.step = "0.01";
  adjustment.placeholder = "Adjust total ($)";
  adjustment.setAttribute("aria-label", "Amount to add or subtract from the total");
  calculatorInputs.append(includeTags, excludeTags, adjustment);
  calculatorInputs.hidden = true;
  const filter = el("button", "wishlist-filter", "Filter");
  filter.type = "button";
  filter.setAttribute("aria-expanded", "false");
  // Closing the filters clears them, so the total never hides a filter that
  // is out of sight.
  filter.addEventListener("click", () => {
    calculatorInputs.hidden = !calculatorInputs.hidden;
    filter.setAttribute("aria-expanded", String(!calculatorInputs.hidden));
    if (!calculatorInputs.hidden) { includeTags.focus(); return; }
    for (const input of [includeTags, excludeTags, adjustment]) input.value = "";
    includeTags.dispatchEvent(new Event("input"));
  });
  calculator.append(calculatorTotal, calculatorDetail, filter, calculatorInputs);
  const active = el("div", "wishlist-list");
  const boughtSection = el("section", "wishlist-bought");
  const boughtHeading = el("h2", "wishlist-bought-heading", "Bought");
  const bought = el("div", "wishlist-list wishlist-bought-list");
  boughtSection.append(boughtHeading, bought);
  body.append(composer, status, calculator, active, boughtSection);
  panel.append(head, body);
  overlay.append(panel);
  root.append(overlay);

  function setStatus(message = "", error = false) {
    status.className = error ? "wishlist-status wishlist-status-error" : "wishlist-status";
    status.textContent = message;
  }

  function resetComposer() {
    editingId = null;
    composer.reset();
    removeArmed = false;
    remove.textContent = "Remove";
    submit.textContent = "Add";
    editActions.hidden = true;
    showMore();
  }

  function startEditing(item) {
    editingId = item.id;
    name.value = item.name;
    price.value = item.price ?? "";
    link.value = item.link || "";
    tags.value = (item.tags || []).join(", ");
    submit.textContent = "Save";
    removeArmed = false;
    remove.textContent = "Remove";
    editActions.hidden = false;
    showMore();
    composer.scrollIntoView({ block: "nearest" });
    name.focus();
  }

  function itemView(item) {
    const row = el("article", item.purchased ? "wishlist-item wishlist-item-bought" : "wishlist-item");
    row.dataset.id = item.id;
    const drag = el("span", "wishlist-drag-handle");
    drag.append(lineIcon("updown", 14));
    drag.setAttribute("aria-hidden", "true");
    drag.title = "Drag to reorder";
    const check = document.createElement("input");
    check.type = "checkbox";
    check.className = "check wishlist-check";
    check.checked = !!item.purchased;
    check.setAttribute("aria-label", item.purchased ? `Mark ${item.name} wanted` : `Mark ${item.name} bought`);
    check.addEventListener("change", async () => {
      try { await model.togglePurchased(item.id); await refresh(); }
      catch { setStatus("Couldn’t update that item. Try again.", true); }
    });

    const info = el("div", "wishlist-item-info");
    const title = el("h2", "wishlist-item-name");
    const edit = el("button", "wishlist-item-edit", item.name);
    edit.type = "button";
    edit.setAttribute("aria-label", `Edit ${item.name}`);
    edit.addEventListener("click", () => startEditing(item));
    title.append(edit);
    info.append(title);
    const details = el("div", "wishlist-item-details");
    if (item.link) {
      const anchor = document.createElement("a");
      anchor.className = "wishlist-link";
      anchor.href = item.link;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      anchor.textContent = linkLabel(item.link);
      details.append(anchor);
    }
    for (const tag of item.tags || []) details.append(el("span", "wishlist-tag", tag));
    if (details.childElementCount) info.append(details);

    row.append(check, info);
    if (item.price !== null && item.price !== undefined) row.append(el("span", "wishlist-price", formatWishlistPrice(item.price)));
    row.append(drag);
    return row;
  }

  function updateCalculator(items) {
    try {
      const result = calculateWishlistTotal(items, {
        includeTags: includeTags.value,
        excludeTags: excludeTags.value,
        adjustment: adjustment.value,
      });
      calculatorTotal.textContent = formatWishlistPrice(result.total);
      const labels = [`${result.matchedCount} ${result.matchedCount === 1 ? "item" : "items"}`];
      if (result.unpricedCount) labels.push(`${result.unpricedCount} without a price`);
      calculatorDetail.textContent = labels.join(" · ");
      calculator.classList.remove("wishlist-calculator-error");
    } catch (error) {
      calculatorTotal.textContent = "No total";
      calculatorDetail.textContent = error.message;
      calculator.classList.add("wishlist-calculator-error");
    }
  }

  function wireSortableList(list, purchased) {
    makeSortable(list, {
      group: purchased ? "wishlist-bought" : "wishlist-wanted",
      onReorder: async () => {
        try {
          await model.reorder([...list.children]
            .filter((row) => row.dataset.id)
            .map((row) => row.dataset.id), purchased);
          await refresh();
        } catch { setStatus("Couldn’t reorder that item. Try again.", true); }
      },
    });
  }

  async function refresh() {
    const items = await model.list();
    const wanted = items.filter((item) => !item.purchased);
    const boughtItems = items.filter((item) => item.purchased);
    active.textContent = "";
    bought.textContent = "";
    if (!wanted.length) active.append(el("p", "wishlist-empty", "Add a wish above to start your list."));
    for (const item of wanted) active.append(itemView(item));
    for (const item of boughtItems) bought.append(itemView(item));
    boughtSection.hidden = !boughtItems.length || localStorage.getItem(prefKey("wishlist.showBought")) === "no";
    updateCalculator(items);
    wireSortableList(active, false);
    wireSortableList(bought, true);
  }

  composer.addEventListener("submit", async (event) => {
    event.preventDefault();
    submit.disabled = true;
    setStatus();
    try {
      const fields = { name: name.value, price: price.value, link: link.value, tags: tags.value };
      if (editingId) await model.update(editingId, fields);
      else await model.add(fields);
      resetComposer();
      await refresh();
    } catch (error) {
      setStatus(error instanceof WishlistValidationError ? error.message : "Couldn’t save that item. Try again.", true);
    } finally {
      submit.disabled = false;
    }
  });
  cancel.addEventListener("click", resetComposer);
  remove.addEventListener("click", async () => {
    if (!removeArmed) { removeArmed = true; remove.textContent = "Sure?"; return; }
    try {
      await model.remove(editingId);
      resetComposer();
      await refresh();
    } catch { setStatus("Couldn’t remove that item. Try again.", true); }
  });
  [includeTags, excludeTags, adjustment].forEach((input) => input.addEventListener("input", async () => {
    try { updateCalculator(await model.list()); }
    catch { setStatus("Couldn’t calculate Wishlist. Reload to try again.", true); }
  }));

  function onKeydown(event) {
    if (event.key === "Escape") location.hash = "";
  }
  function onSyncApplied() {
    refresh().catch(() => setStatus("Couldn’t refresh Wishlist. Reload to try again.", true));
  }
  document.addEventListener("keydown", onKeydown);
  window.addEventListener("samuelos-sync-applied", onSyncApplied);
  refresh().catch(() => setStatus("Couldn’t load Wishlist. Reload to try again.", true));

  return () => {
    document.removeEventListener("keydown", onKeydown);
    window.removeEventListener("samuelos-sync-applied", onSyncApplied);
  };
}
