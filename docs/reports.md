# Part 6 · Sales and payment reconciliation

![Simulation dashboard](sales-dashboard.png)

## Open the dashboard

Sign in as an active, verified administrator. Choose **My profile → Sales & payments** or visit [/reports](http://127.0.0.1:5173/reports). Customer and volunteer sessions cannot use the reporting API. A practice administrator can use the simulation only.

For a fresh installation follow the [local setup](../README.md#local-setup). For local practice set PAYMENT_MODE=simulate in backend/.env and run `npm run demo:admin -w backend` once. Keep the generated login private. Create a simulated purchase as a separate customer. Seed fixtures use a different environment, so an empty report is expected until the first gateway checkout.

The dashboard uses existing PostgreSQL records. No Part 6 migration is required. Never point practice scripts at production.

## Filter and export

1. Choose a date range, campaign and gateway, then select **Apply & refresh**. Blank filters include all matching checkouts in the active payment environment. Dates include both endpoints and use the order creation date in India (UTC+05:30).
2. **Overview** shows the gross, refund and net amounts, payment activity, gateway split, payment methods and daily figures.
3. **Merchandise** groups the purchase-time product name, colour and size. Use net units for pre-order planning. Check held units separately before arranging handover. These reports do not maintain inventory.
4. **Reconciliation** lists orders and their payment attempts. Search by order number, gateway order ID or payment ID. The status filter and search narrow the ledger and orders CSV only. The summary cards retain the date, campaign and gateway filters.
5. Use each CSV button to export all rows in that selection. Money columns use rupees with two decimal places. CSV values are quoted and formula-like text is escaped. The order file contains gateway references, so restrict distribution to authorised staff.

## How totals work

The report starts with merchandise orders that reached a gateway in the active environment. Orders without a gateway, event admission and seed fixtures are excluded. All calculations use integer paise.

| Measure | Calculation |
| --- | --- |
| Paid orders and gross sales | Count one verified, successful, nonduplicate INR payment linked as the accepted payment for each order. The paid amount must equal the order total. Fully refunded sales remain in gross. |
| Unallocated | Successful charges outside that accepted payment. Investigate separately. |
| Failed attempts | Count declined attempts even when a later attempt succeeds. |
| Refunds | Sum only successful refunds of accepted payments. Rejected, failed, pending and processing refunds have no sales deduction. |
| Net sales | Gross less successful refunds, before any fees or settlement deductions. |
| Net units | Paid quantities less completed full-order refunds. Partial refunds are outside the current policy. |
| Collected | Net units handed over at the collection desk. |
| Held | Uncollected net units with a review, pending refund or unavailable collection record. |
| Awaiting pickup | Net units less collected and held. Collection hours and scan checks still apply. |

For example, two ₹1,499 hoodies and a failed retry yield ₹2,998 gross and two units. An extra successful charge of ₹2,998 is shown separately. A confirmed full refund brings net sales and net units to zero. Later refunds update the original order's date, so a previous period can change. Use this for merchandise reporting, not a bank statement.

## Investigate a discrepancy

Expand an order to compare the expected amount with its payment references, refund statuses and collection state. The **Review** filter lists flagged orders. Add a note with a non-sensitive case reference. The dashboard shows the ten most recent checks and notes per order with actor and time. Never include passwords, OTPs or bank credentials.

- In simulation, **Run local check** validates the stored amounts, accepted payment and outstanding issues. It makes no network request.
- In test mode, configure the [provider credentials](payments.md) first. **Reconcile with gateway** fetches payment attempts for the original provider order. A missing local payment can enter through the same transaction logic as webhooks. A verified eligible success can issue the original receipt and pickup entitlement. Repeated checks do not generate a second sale.
- Select up to ten orders to check sequentially. A lookup failure is reported separately. Refresh and retry after checking the connection, credentials or rate limit. Missing gateway references need the existing order recovery process.
- **Matched** means the attempt references, statuses, amounts and currencies agree. **No attempts** means no local payment has been recorded. **Differences** indicates unequal attempt records. **Review required** indicates a discrepancy or consistency problem. A gateway response that omits a recorded success opens a review hold. A later confirmation can clear that specific hold if no other discrepancy remains.
- Extra charges, disputed amounts, unexpected refunds and late captures require investigation with the provider. A note cannot mark an order paid or release a hold. Use the [refund desk](refunds.md) for eligible refunds. Payment reconciliation does not initiate refunds or payments.

## Implementation and limits

The verified admin middleware protects GET /api/admin/reports and POST /api/admin/reports/:id/reconcile and /api/admin/reports/:id/note. The ID is the local gateway order UUID. The existing payment-level reconcile endpoint uses the same service. Reads use the existing ledger and order-item snapshots. Checks and notes write audit records.

Reports currently load the filtered data set in memory and display ledger rows in groups of twenty. Narrow the date range for larger events. This version supports simulation and test gateways. Bank payout matching, fees, settlement files and live payments remain outside its scope.

Run `npm test` against a dedicated migrated and seeded development database. Gateway tests use mocked HTTP and real PostgreSQL transactions. Before any sandbox rollout, compare both gateway dashboards with the ledger for successful, failed, duplicated and refunded orders.
