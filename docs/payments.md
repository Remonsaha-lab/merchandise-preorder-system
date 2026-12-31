# Test payments

The application supports **test payments only**. A customer must own the merchandise order and have a valid session. Use fictitious customer information. Neither the application nor its simulator asks for a bank PIN, OTP or card number.

## Local walkthrough

Set `PAYMENT_MODE=simulate` in backend/.env and restart the backend. This mode is disabled when NODE_ENV is production. Keep this development server local. Use separate databases for testing, staging and any future production environment.

Place an order, select either provider and choose Simulate. Try a failed UPI attempt, retry, select Pending and then Success. The simulator creates signed sample notifications locally. Cashfree pending is represented as a status lookup. In this mode the public webhook routes are disabled. The database marks gateway orders with environment **simulate**. These records are never proof of a real payment.

## Provider test accounts

Stop the app before changing the environment. For an existing installation on Windows stop the backend before regenerating Prisma Client. Run `npm ci`, then `npm run db:setup` against a development database, then `npm run dev`. The fourth migration preserves old fixtures and orders.

1. Set `PAYMENT_MODE=test` in backend/.env. Configure one or both providers. Empty or incomplete providers are hidden. Create new merchandise orders after switching environments.
2. For Razorpay set RAZORPAY_KEY_ID (must start with rzp_test_), RAZORPAY_KEY_SECRET and a separate RAZORPAY_WEBHOOK_SECRET matching your test webhook. Enable automatic capture. Subscribe to payment.authorized, payment.captured, payment.failed and order.paid at **/api/webhooks/razorpay**. The browser loads [Standard Checkout](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps/) on demand.
3. For Cashfree use sandbox CASHFREE_CLIENT_ID and CASHFREE_CLIENT_SECRET with CASHFREE_ENVIRONMENT=sandbox. The app pins API 2025-01-01, the sandbox REST host and the v3 sandbox web SDK. Enable [payment success, failed and user dropped events](https://www.cashfree.com/docs/api-reference/payments/latest/payments/webhooks) at **/api/webhooks/cashfree**. Use a [permitted checkout domain](https://www.cashfree.com/docs/payments/online/web/redirect) and set APP_ORIGIN to the exact frontend origin without a trailing slash.
4. Configure each dashboard with a reachable HTTPS URL ending in its path above. Forward the original body and headers unchanged to Express port 5000. For local testing publish only these two POST routes through a provider-compatible HTTPS relay. Never expose PostgreSQL, local mail, environment files or the Vite development server. A remote deployment also needs a TLS reverse proxy serving the SPA and forwarding /api to the backend.
5. In hosted checkout select a test UPI method when available. Use only the provider's test instruments. [Cashfree sandbox](https://www.cashfree.com/docs/payments/online/resources/sandbox-environment) provides testsuccess@gocash and testfailure@gocash. Razorpay test checkout may offer success@razorpay and failure@razorpay. Intent, QR and VPA availability vary by account and device. For another gateway use a fresh order.
6. Confirm the test payment in the provider dashboard, verify signed webhook deliveries returned HTTP 200, then compare the order ID, payment reference, INR amount and history. Retry a failed attempt and replay a webhook. Expect only one acceptance audit event. Test closing the tab before the redirect. No live keys or live-mode switch are supported.

## How processing works

- The backend reserves a single gateway order per merchandise order under a row lock, then calls the provider outside the transaction. Razorpay receives integer paise and a unique receipt. Cashfree receives rupees, a stable order ID and an idempotency UUID. An ambiguous create result triggers lookup by receipt or order ID instead of another charge. If no match can be established, consult the provider dashboard before further intervention.
- Razorpay checkout responses require the stored order ID and a valid checkout signature. The callback alone cannot mark an order paid. Cashfree returns trigger a server-side lookup. Provider API and webhook results share the same transactional processor. Only captured Razorpay or successful Cashfree payments matching the provider, order, amount and INR qualify.
- [Razorpay](https://razorpay.com/docs/webhooks/validate-test/) and [Cashfree](https://www.cashfree.com/docs/payments/online/webhooks/signature-verification) signatures are checked against raw request bytes before JSON parsing. Only normalised payment data is retained. Event IDs and transaction IDs are deduplicated independently. Unmatched signed events are retried with backoff.
- The API process checks for due work every 30 seconds. It polls batches of recent test orders (last 24 hours) at roughly five-minute intervals, retries failed notifications and closes expired unpaid orders. Keep the process running. Later corrections can be handled by a signed notification or manual reconciliation. Extra, late, conflicting or mismatched payments are held for review. No automatic refund or collection happens.
- This is a test integration. Local automated tests stub provider HTTP calls. Passing them does not certify a merchant account, external webhook delivery, UPI app or hosted checkout.

## Endpoints

Authenticated writes use the same Origin, JSON and X-Campus headers as checkout. Webhooks use provider signatures instead of browser authentication.

| Method | Path under /api | Purpose |
| --- | --- | --- |
| GET | /payments/gateways | Active mode and provider options |
| POST | /payments/initiate or /payments/:id/retry | Send orderId, provider and idempotencyKey UUID |
| POST | /payments/razorpay/verify | Send orderId and checkout response fields |
| POST | /payments/cashfree/verify or /payments/refresh | Request provider lookup by orderId |
| GET | /payments/:id/status or /payments/:id/history | Owner-only order status or attempts |
| POST | /payments/simulate | Local mode only, orderId, outcome and method |
| GET | /admin/payments or /admin/payments/:id | Staff with ADMIN role only, payment rows |
| GET | /admin/webhooks or /admin/discrepancies | Recent events and flagged charges |
| POST | /admin/payments/:id/reconcile | Recheck the gateway order for a local payment UUID |

The [admin sales dashboard](reports.md) supports payment checks, discrepancy investigation and exports. Review flags require investigation before resolution. For refund events and approval, follow [the refund guide](refunds.md). Settlement matching remains future work. See [the test collection flow](collection.md).
