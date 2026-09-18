import { expect, it } from "vitest";
import fs from "node:fs";
import { calculateWishlistTotal, formatWishlistPrice } from "../../client/ui/wishlist.js";

const main = fs.readFileSync(new URL("../../client/main.js", import.meta.url), "utf8");

it("formats prices in dollars", () => {
  expect(formatWishlistPrice(249.99)).toBe("$249.99");
  expect(formatWishlistPrice(null)).toBe("");
});

it("totals wanted prices with inclusive and exclusive tag filters plus an adjustment", () => {
  const result = calculateWishlistTotal([
    { name: "Cube", price: 20, tags: ["Amazon", "Cubing"] },
    { name: "Headphones", price: 100, tags: ["Amazon"] },
    { name: "Gift", price: 10, tags: ["Sample Eligible"] },
    { name: "Bought", price: 50, tags: ["Amazon"], purchased: true },
    { name: "Unknown", price: null, tags: ["Cubing"] },
  ], { includeTags: "cubing, sample eligible", excludeTags: "sample eligible", adjustment: "-2.50" });
  expect(result).toEqual({ total: 17.5, matchedCount: 2, unpricedCount: 1 });
});

it("gives Wishlist an enabled dock tile and hash route", () => {
  expect(main).toMatch(/id:\s*"wishlist"[\s\S]*?enabled:\s*true/);
  expect(main).toMatch(/location\.hash === "#\/wishlist"/);
  expect(main).toMatch(/if \(id === "wishlist"\) location\.hash = "#\/wishlist"/);
});
