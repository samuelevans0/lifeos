import { expect, it } from "vitest";
import { mergeDockOrder } from "../../client/ui/phone-dock.js";

it("moves Home and keeps hidden apps in their slots", () => {
  expect(mergeDockOrder(["home","mail","gym","learn"], ["learn","gym","home"]))
    .toEqual(["learn","mail","gym","home"]);
});

it("includes newly available apps and normalizes duplicate saved IDs", () => {
  expect(mergeDockOrder(["mail","home","home"], ["gym","home","mail"]))
    .toEqual(["gym","home","mail"]);
});
