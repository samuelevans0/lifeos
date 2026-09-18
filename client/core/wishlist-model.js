// A deliberately small local-first list. An item may begin as only a name;
// price and link become useful when Samuel has them, not prerequisites for
// capturing the thought.

const WISHLIST_TYPE = "wishlist_item";

export class WishlistValidationError extends Error {}

function fromRow(row) {
  return { id: row.id, updatedAt: row.updated_at, ...row.body };
}

function cleanName(name) {
  const value = String(name || "").trim();
  if (!value) throw new WishlistValidationError("Give the item a name.");
  if (value.length > 120) throw new WishlistValidationError("Item names can be up to 120 characters.");
  return value;
}

function cleanPrice(price) {
  if (price === "" || price === null || price === undefined) return null;
  const value = Number(price);
  if (!Number.isFinite(value) || value < 0 || value > 1_000_000) {
    throw new WishlistValidationError("Price needs to be between $0 and $1,000,000.");
  }
  return Math.round(value * 100) / 100;
}

export function normaliseWishlistLink(link) {
  const source = String(link || "").trim();
  if (!source) return "";
  const candidate = /^[a-z][a-z\d+.-]*:/i.test(source) ? source : `https://${source}`;
  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw new WishlistValidationError("Use a valid website link.");
  }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname) {
    throw new WishlistValidationError("Links need to be regular websites.");
  }
  return url.href;
}

function normalise(fields = {}, existing = {}) {
  return {
    name: cleanName(fields.name === undefined ? existing.name : fields.name),
    price: cleanPrice(fields.price === undefined ? existing.price : fields.price),
    link: normaliseWishlistLink(fields.link === undefined ? existing.link : fields.link),
    purchased: fields.purchased === undefined ? !!existing.purchased : !!fields.purchased,
    addedAt: Number.isFinite(existing.addedAt) ? existing.addedAt : Date.now(),
  };
}

export function createWishlistModel(store) {
  async function items() {
    return (await store.list(WISHLIST_TYPE))
      .map(fromRow)
      .sort((a, b) => Number(a.purchased) - Number(b.purchased) || b.addedAt - a.addedAt || a.name.localeCompare(b.name));
  }

  return {
    list: items,

    async add(fields = {}) {
      const id = crypto.randomUUID();
      await store.put(WISHLIST_TYPE, id, normalise(fields));
      return id;
    },

    async update(id, fields = {}) {
      const row = await store.get(id);
      if (!row || row.type !== WISHLIST_TYPE) return undefined;
      await store.put(WISHLIST_TYPE, id, normalise(fields, row.body));
      return id;
    },

    async togglePurchased(id) {
      const row = await store.get(id);
      if (!row || row.type !== WISHLIST_TYPE) return undefined;
      await store.put(WISHLIST_TYPE, id, { ...row.body, purchased: !row.body.purchased });
      return id;
    },

    remove: (id) => store.remove(id),
  };
}
