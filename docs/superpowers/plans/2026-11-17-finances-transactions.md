# Finances transactions, plan

Status: approved and built 2026-11-17. Added at approval: an Assets figure (everything but bank and cash) beside Liquid, liquid fixed to bank and cash (checkbox removed), and recurring bills that come due and wait for Record or Skip. Removing a holding also removes its recurring bills.

## Decisions (Samuel, 2026-11-17)

- Bank and cash: deposit, withdrawal, and transfer between two of them.
- Stocks, crypto, metals: buy and sell change only the quantity held. No
  money moves automatically; he adjusts bank/cash himself.
- Each entry records amount (or quantity), date and an optional note.

## Design

- New record type `finance_txn`: `{holding, kind: deposit|withdraw|transfer|
  buy|sell, amount, to?, date, note?}`.
- A holding's balance or quantity becomes its entered starting value plus the
  sum of its transactions, computed on read. Two devices adding entries
  offline then both survive sync; a stored running balance would lose one
  under last-write-wins.
- A withdrawal, transfer or sell larger than the current amount is refused.
- Removing a holding that has transactions asks first and removes them too.

## UI

- "Add transaction" in the Finances header and on each holding's edit sheet.
- A holding's sheet lists its transactions, newest first; tap to edit or
  delete. A "Recent" section lists the last 10 across all holdings.
- Hide mode masks transaction amounts too.

## Verification

Unit tests for derivation, validation and transfers; browser harness extended
for each kind at 390px, hide mode and sync; full suite, build, deploy with
rollback id, live check.
