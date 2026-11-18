# Finances one-button layout and cost basis, plan

Status: awaiting approval (2026-11-17).

## Decisions (Samuel, 2026-11-17)

- One + button in the header opens a chooser: Transaction, Account or
  holding, Recurring bill. The three section Add buttons go.
- Top: totals (net, liquid, assets), the due-bills box, a one-line Bills row
  that opens the bill list, then Balances (holdings grouped by type).
- Below: History, with the net/liquid chart at its head, then every
  transaction newest first.
- Cost basis for stocks, crypto and metals: "Total paid" on the holding,
  "Total paid" on each buy, and each sell removes cost in proportion
  (average cost). Gain or loss in dollars and percent per holding, and an
  overall gain line under Assets. Bank and cash have no gain.

## Data

- Holding body gains optional `cost` (starting total paid); buy txns gain
  optional `cost`. Current cost is derived in date order like quantity.
  Editing a holding's Total paid stores the starting cost that yields it
  (cost is affine in the starting figure, so it inverts exactly).
- A holding with no starting cost, or any buy without one, shows no gain
  rather than a wrong one.

## Verification

Unit tests for cost derivation, sells and edits; harness updated for the +
chooser, new layout, gain display and hide mode; full suite, build, deploy
with rollback id.
