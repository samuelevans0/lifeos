# SamuelOS Finances (Phase 2 finances), plan

Status: awaiting Samuel's approval, 2026-11-17.

## Why

Samuel tried Ghostfolio and found the UI unclear. He wants one plain place to
enter holdings by hand and see what they are worth.

## Decisions (Samuel, 2026-11-17)

- Assets only, no debts.
- Types: stocks/ETFs, crypto, bank accounts, precious metals, cash on hand.
- Balances shown by default; the hide toggle is remembered per device.
- Built into SamuelOS, not a separate app.

## What he gets

- Finances card on the dashboard (the slot the original layout reserved):
  net worth, liquid value, change since last snapshot, eye toggle.
- Finances app from the dock: holdings grouped by type, add/edit/delete,
  each row showing quantity, price, value and its liquid flag.
- History chart: net and liquid lines, ranges 1M / 3M / 1Y / All.
- Hide mode replaces every money figure with dots, chart included (axis
  values hidden, shape kept).

## Data

Everything rides the existing `records` table as new types, so sync, backup
and export work unchanged:

- `holding`: `{kind: stock|crypto|bank|metal|cash, name, symbol?, quantity?,
  metal?: gold|silver|platinum|palladium, unit?: oz|g, balance?, liquid,
  manual_price?}`. Default liquid: everything on. Metals default liquid too
  but the flag is per holding.
- `finance_snapshot`: `{date, net, liquid}`, one per day, written by the
  client after a successful price refresh. Last write of the day wins.
  Days the app is not opened are drawn as a flat line between snapshots.
  This keeps record bodies opaque to the server (project rule).

## Prices

- New `GET /api/prices?symbols=` behind the existing session gate. It never
  sees holdings, only symbols.
- Source: Yahoo chart endpoint for stocks, crypto (`BTC-USD`) and metal spot
  proxies (`GC=F`, `SI=F`, `PL=F`, `PA=F`). Cached 15 minutes in D1
  (`price_cache` table, one migration) so repeat opens cost no upstream call.
- Fallbacks: CoinGecko for crypto if Yahoo fails; any holding can carry a
  manual price. A failed or stale price shows its age and keeps the last
  value instead of zeroing the total.
- First task verifies Yahoo answers from a deployed Worker before building on
  it; if blocked, switch stocks to Stooq CSV.

## Design

Reuse SamuelOS tokens, card and form components, Space Grotesk display. Plain
labels, no jargon. Phone first: 390px rows stay one line for name and value.

## Tests and verification

- Unit: valuation math (metal units, liquid split, stale prices), snapshot
  dedupe, price endpoint (auth gate, cache hit/miss, upstream failure).
- Browser harness `verify:finances`: add each type, toggle hide and reload,
  offline add then sync, failed price shown as stale, 390px layout.
- Full suite and build, deploy with a recorded rollback id, live API check.
- Owner check: log in on phone, add real holdings.

## Out of scope

Debts, bank linking, transactions/cost basis, multi-currency (USD only).
