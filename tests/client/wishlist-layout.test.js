import { expect, it } from "vitest";
import fs from "node:fs";
import { formatWishlistPrice } from "../../client/ui/wishlist.js";

const main = fs.readFileSync(new URL("../../client/main.js", import.meta.url), "utf8");

it("formats prices in dollars", () => {
  expect(formatWishlistPrice(249.99)).toBe("$249.99");
  expect(formatWishlistPrice(null)).toBe("");
});

it("gives Wishlist an enabled dock tile and hash route", () => {
  expect(main).toMatch(/id:\s*"wishlist"[\s\S]*?enabled:\s*true/);
  expect(main).toMatch(/location\.hash === "#\/wishlist"/);
  expect(main).toMatch(/if \(id === "wishlist"\) location\.hash = "#\/wishlist"/);
});
