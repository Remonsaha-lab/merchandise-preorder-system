# Part 5 · Merchandise refunds

The customer can request the full original merchandise amount before pickup. An administrator makes the decision. This version excludes partial refunds, returns after collection and live payments. Event entry remains free.

## Try it locally

1. Follow the [local setup](../README.md#local-setup). For an existing Part 4 installation, stop the backend, set PAYMENT_MODE=simulate in backend/.env and run `npm run db:setup` in the repository root against local development PostgreSQL. Migration 0005 adds decision and reconciliation fields and a partial unique index. Use versioned migrations to preserve the index.
2. Run `npm run demo:admin -w backend` and then `npm run dev`. Open the private file named by the command in backend/.mail. The first line is the login and the second is the password. Keep this file local. Practice accounts are restricted to simulation for staff operations.
3. As a customer, complete a simulated purchase. Open **My orders**, select the order, save the pickup QR and choose **Request full refund**. Enter a reason of 5–400 characters and submit. Both the current page and the scanner should show a hold.
4. In a separate browser profile, sign in as the practice administrator. Open **My profile → Manage refunds** or visit /refunds. Search by order number. Review the customer, merchandise, amount and reason. Decline with an explanation to restore pickup or approve and confirm the amount.
5. In simulation, choose **Simulate success** or **Simulate failure**. Both options send a signed fixture through the webhook processor. Refresh the customer order or wait for its next refresh. Use the [collection desk](collection.md) to check the original saved image. A successful refund blocks it permanently. A failure permits a fresh request or eligible pickup.

## State changes

| Action | Refund | Order payment | Collection |
| --- | --- | --- | --- |
| Customer submits | REQUESTED | REFUND_PENDING | BLOCKED |
| Admin declines | REJECTED | PAID | READY |
| Admin approves | PROCESSING | REFUND_PENDING | BLOCKED |
| Provider result unknown | PROCESSING | REFUND_PENDING | BLOCKED |
| Provider confirms failure | FAILED | PAID | READY |
| Provider confirms success | SUCCESS | REFUNDED | REVOKED |

The original successful payment and receipt remain available for accounting. The completed refund cancels the order and sets the collection revocation time. A READY pass must still pass the normal eligibility checks, including the collection window and payment review. A printed or saved code cannot bypass a database check.

## HTTP and database flow

- GET /api/orders/:id/refunds returns the owner's history and eligibility. POST to the same path takes a reason and UUID idempotencyKey. The backend derives the payment, provider and amount from the verified purchase. A repeated identical key returns the existing record.
- Pickup confirmation and refund initiation lock the same PostgreSQL order row. Each rechecks eligibility under the lock. A partial unique index permits only one requested, processing or successful full refund per payment. Declined and failed attempts remain in history.
- GET /api/admin/refunds lists records in the active environment. POST /api/admin/refunds/:id/decision accepts decision equal to approve or reject and a customer-visible note. A verified active admin must be different from the buyer. Each decision conditionally updates a pending request and records an audit event. Rejection requires a note.
- Approval commits before the network call. Concurrent decisions cannot cause two submissions. Provider responses, webhook deliveries and status lookups all use the same locked transition logic. Payment identities, environment, amount, INR currency and refund references must agree. A mismatch on a known payment raises a discrepancy and blocks collection.
- POST /api/admin/refunds/:id/check checks the provider in test mode. In simulation it accepts outcome equal to SUCCESS or FAILED. Customer and admin mutations use the existing session, origin and X-Campus checks.

## Connect the test gateways

Follow the [test account setup](payments.md#provider-test-accounts) with PAYMENT_MODE=test. Use a separate test database, a verified customer and a second verified account assigned ADMIN by the database operator. For local testing open Prisma Studio from backend with `npx prisma studio`, verify the staff email, and change only that user's role. Create a fresh test purchase for each gateway. Preserve the raw request body at the HTTPS webhook endpoint.

| Provider | Submission | Webhook subscriptions |
| --- | --- | --- |
| Razorpay | POST /v1/payments/{payment_id}/refund with paise, normal speed, the request UUID as receipt and X-Refund-Idempotency | /api/webhooks/razorpay for refund.created, refund.processed, refund.failed and refund.speed_changed |
| Cashfree | POST /pg/orders/{order_id}/refunds with rupees, the request UUID as refund_id and x-idempotency-key | /api/webhooks/cashfree for REFUND_STATUS_WEBHOOK and AUTO_REFUND_STATUS_WEBHOOK |

For a ₹1,499 purchase the server sends 149900 to Razorpay or 1499 to Cashfree. The frontend never supplies a refund amount. Razorpay uses the webhook secret over the original body. Cashfree uses the client secret over the timestamp followed by the original body. Signature verification precedes JSON parsing. Duplicate events and stale updates cannot reopen a revoked pass.

See [Razorpay creation](https://razorpay.com/docs/api/refunds/create-normal/), [Razorpay events](https://razorpay.com/docs/webhooks/refunds/), [Cashfree creation](https://www.cashfree.com/docs/api-reference/payments/latest/refunds/create), [Cashfree status](https://www.cashfree.com/docs/api-reference/payments/latest/refunds/get) and [Cashfree events](https://www.cashfree.com/docs/api-reference/payments/latest/refunds/webhooks).

## Recovery and testing

An HTTP 202 indicates an unconfirmed result. Keep pickup paused and use **Check gateway status**. The running API checks up to 20 due refunds every 30 seconds after at least 90 seconds since the previous check. Razorpay lookups use the provider refund ID or search the payment's refunds by receipt. Cashfree uses the order and merchant refund IDs.

Status checks are read-only at the gateway. If the process stops between approval and submission or the gateway never creates a record, the request can remain in PROCESSING. Investigate the original reference in the provider dashboard before operator intervention. There is no automatic resubmission or manual success override. External or partial refunds that cannot be matched to an approved request require investigation in the discrepancy log.

Run `npm test` against a seeded development database. The refund tests use PostgreSQL transactions and mocked HTTPS responses. For a sandbox acceptance test, compare the reference and amount with the gateway dashboard, check webhook delivery, then scan the saved QR after refund completion. Repeat for each provider.
