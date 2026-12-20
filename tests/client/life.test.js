import { it, expect } from "vitest";
import { investmentProfit, investmentSummary } from "../../client/core/finance-model.js";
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

it("bridges a partial freeze, awards a full freeze and reverses credit on undo", () => {
  const habits = ["a","b"].map(id => ({id,kind:"check",createdOn:"2026-12-17"}));
  const entries = ["2026-12-17","2026-12-20"].flatMap(date =>
    habits.map(h => ({habitId:h.id,date,value:1})));
  const pauses = [{habitId:"ALL",from:"2026-12-18",to:"2026-12-19"}];
  const score = () => computeStreaks({habits,entries,pauses,today:"2026-12-20"});
  expect(score().overall).toBe(2);
  entries.push({habitId:"a",date:"2026-12-18",value:1});
  expect(score()).toMatchObject({overall:2,perHabit:{a:3,b:2}});
  entries.push({habitId:"b",date:"2026-12-18",value:1});
  expect(score()).toMatchObject({overall:3,perHabit:{a:3,b:3}});
  entries.pop();
  expect(score().overall).toBe(2);
});

it("reports independent coverage for missing costs and missing day quotes", () => {
  const assets = [
    {kind:"stock",id:"a",symbol:"ABC",quantity:2,cost:null,addedAt:1},
    {kind:"metal",id:"b",metal:"gold",quantity:1,cost:100,addedAt:1},
    {kind:"cash",id:"c",balance:200},
  ];
  const prices = {ABC:{price:9,dayPrice:10},"GC=F":{price:110}};
  expect(investmentSummary(assets,[],prices,100)).toEqual({gain:-2,included:1,total:2});
  expect(investmentSummary(assets,[],prices)).toEqual({gain:10,included:1,total:2});
  assets[0].cost = 20;
  expect(investmentSummary(assets,[],prices)).toEqual({gain:8,included:2,total:2});
});
