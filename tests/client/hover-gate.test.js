import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";

// A phone keeps :hover on whatever was tapped last, so every hover style sits
// inside @media (hover: hover).
function ungatedHover(css) {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const open = [];
  const found = [];
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === "{") {
      const selector = text.slice(start, i).trim();
      if (selector.includes(":hover") && !open.some((s) => /hover:\s*hover/.test(s))) found.push(selector);
      open.push(selector);
      start = i + 1;
    } else if (text[i] === "}") {
      open.pop();
      start = i + 1;
    } else if (text[i] === ";") start = i + 1;
  }
  return found;
}

describe("hover styles", () => {
  it("catches one outside the media query", () => {
    expect(ungatedHover(".a:hover { color: red; } @media (hover: hover) { .b:hover { color: red; } }")).toEqual([".a:hover"]);
  });
  it("are all gated in app.css", () => {
    expect(ungatedHover(readFileSync("public/app.css", "utf8"))).toEqual([]);
  });
});
