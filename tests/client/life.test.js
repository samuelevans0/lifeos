import { it, expect } from "vitest";
import { investmentProfit } from "../../client/core/finance-model.js";
import { computeStreaks } from "../../client/core/streak.js";

it("counts frozen completions on either side of a skipped day", () => {
  const result = computeStreaks({
    today:"2026-12-20", habits:[{id:"a",kind:"check",createdOn:"2026-12-18"}],
    entries:["2026-12-18","2026-12-20"].map(date=>({habitId:"a",date,value:1})),
    pauses:[{habitId:"ALL",from:"2026-12-18",to:"2026-12-20"}]
  });
  expect(result.overall).toBe(2);
  expect(result.perHabit.a).toBe(2);
});

it("excludes contributions and withdrawals and includes realized proceeds",()=>{
  const assets = [{kind:"stock",id:"a",symbol:"ABC",quantity:2,cost:16,addedAt:1}];
  const prices = {ABC:{price:12,dayPrice:10}};
  const txns = [
    {holding:"bank",kind:"deposit",amount:1000},
    {holding:"bank",kind:"withdraw",amount:400},
    {holding:"a",kind:"buy",amount:1,cost:11,date:"2026-12-20",addedAt:Date.parse("2026-12-20T12:00:00Z")},
    {holding:"a",kind:"sell",amount:1,proceeds:13,date:"2026-12-20",addedAt:Date.parse("2026-12-20T13:00:00Z")}
  ];
  expect(investmentProfit(assets,txns,prices)).toBe(10);
  expect(investmentProfit(assets,txns,prices,Date.parse("2026-12-19T18:00:00Z"))).toBe(6);
  delete txns[3].proceeds;
  expect(investmentProfit(assets,txns,prices)).toBeNull();
});
