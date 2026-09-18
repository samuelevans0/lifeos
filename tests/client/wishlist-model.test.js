import { describe, expect, it } from "vitest";
import "fake-indexeddb/auto";
import { openDb } from "../../client/core/idb.js";
import { createStore } from "../../client/core/store.js";
import { createWishlistModel, normaliseWishlistLink, WishlistValidationError } from "../../client/core/wishlist-model.js";

let count = 0;
async function fresh() {
  const db = await openDb(`wishlist-${count++}`);
  return createWishlistModel(createStore({ db, deviceId: "test" }));
}

describe("Wishlist model", () => {
  it("keeps unbought items first and moves checked items into bought", async () => {
    const wishlist = await fresh();
    const desk = await wishlist.add({ name: "Desk" });
    const headphones = await wishlist.add({ name: "Headphones", price: "249.99" });
    await wishlist.togglePurchased(headphones);
    expect((await wishlist.list()).map((item) => [item.name, item.purchased])).toEqual([
      ["Desk", false], ["Headphones", true],
    ]);
    expect((await wishlist.list())[1].price).toBe(249.99);
    expect(desk).toBeTruthy();
  });

  it("normalises a pasted bare hostname into a safe clickable link", () => {
    expect(normaliseWishlistLink("store.example.com/item")).toBe("https://store.example.com/item");
    expect(normaliseWishlistLink("https://store.example.com/item")).toBe("https://store.example.com/item");
  });

  it("rejects invalid names, prices, and non-web links", async () => {
    const wishlist = await fresh();
    await expect(wishlist.add({ name: " " })).rejects.toBeInstanceOf(WishlistValidationError);
    await expect(wishlist.add({ name: "Desk", price: "-1" })).rejects.toBeInstanceOf(WishlistValidationError);
    await expect(wishlist.add({ name: "Desk", link: "javascript:alert(1)" })).rejects.toBeInstanceOf(WishlistValidationError);
  });

  it("edits a saved item without changing its bought state", async () => {
    const wishlist = await fresh();
    const id = await wishlist.add({ name: "Headphones" });
    await wishlist.togglePurchased(id);
    await wishlist.update(id, { name: "Headphones", price: "199", link: "shop.example.com" });
    expect(await wishlist.list()).toMatchObject([{
      id, name: "Headphones", price: 199, link: "https://shop.example.com/", purchased: true,
    }]);
  });
});
