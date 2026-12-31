# Campus Supply

Part 6 adds admin payment reconciliation, merchandise sales reports and CSV downloads. Event admission stays free. No stock is tracked. Only local simulations and gateway test environments are supported.

[Sales and reconciliation guide](docs/reports.md) · [Admin dashboard preview](docs/sales-dashboard.png)

[Refund setup, workflow and recovery](docs/refunds.md) · [Mobile admin preview](docs/refund-admin.png)

[Payment page](docs/payment.jpg) · [Mobile confirmation](docs/payment-mobile.jpg) · [Payment setup and testing](docs/payments.md)

[Shopping bag](docs/bag.jpg) · [Desktop checkout](docs/checkout.jpg) · [Mobile checkout](docs/checkout-mobile.jpg)

![Desktop preview](docs/storefront.jpg)

[Send real verification codes with Google Apps Script](docs/google-mail.md)

## Local setup

Use Node 24 LTS, npm and PostgreSQL. Create an empty development database owned by your local application role. In PowerShell run the following from the repository root.

```powershell
npm ci
Copy-Item backend/.env.example backend/.env
```

Set DATABASE_URL in backend/.env to your own connection string. Keep port 5000 for the Vite proxy. Never point the fixture scripts at production.

```powershell
npm run db:setup
npm test
npm run build
npm run dev
```

Open http://127.0.0.1:5173. The development server proxies /api to Express on 127.0.0.1:5000. GET /api/health checks the database. GET /api/products returns the earliest closing open campaign or null. Stop both servers with Ctrl+C.

The setup command generates Prisma Client, applies versioned migrations and seeds once. The campaign closes 30 days after seeding. To adjust its dates, run `npx prisma studio` inside backend and edit the demo campaign. Use a dedicated development database for tests.

## Data model

[Prisma schema](backend/prisma/schema.prisma) · [PostgreSQL constraints](backend/prisma/migrations/0002_constraints/migration.sql)

```mermaid
erDiagram
 User ||--o{ Session : has
 User ||--o{ AuthToken : verifies
 User ||--o{ Cart : owns
 Campaign ||--o{ Cart : accepts
 Cart ||--o{ CartItem : holds
 Variant ||--o{ CartItem : selected
 Cart o|--o{ Order : creates
 User ||--o{ Order : places
 Campaign ||--o{ Order : receives
 Campaign ||--o{ Product : offers
 Product ||--o{ Variant : defines
 Variant ||--o{ OrderItem : identifies
 Order ||--|{ OrderItem : contains
 Order ||--o{ GatewayOrder : initiates
 GatewayOrder ||--o{ Payment : tracks
 Payment ||--o{ Refund : has
 Order ||--o{ PaymentDiscrepancy : flags
 Payment o|--o{ PaymentDiscrepancy : identifies
 Payment o|--o{ WebhookEvent : receives
 Payment ||--o| Receipt : funds
 Order ||--o| Receipt : generates
 Order ||--o| Collection : permits
 User o|--o{ Collection : confirms
 User o|--o{ Refund : approves
 User o|--o{ AuditLog : records
```

Amounts are integer paise. Order items preserve size, colour, name and unit price. Each checkout key, receipt per order and collection per order is unique. Provider identifiers are scoped to the gateway. The database records payment attempts separately so later reconciliation can preserve duplicate charges.

Fixtures include 14 demo users, 6 products, 22 variants and 13 orders. All provider references are fictional. The sample users have no login credentials. The integration suite covers database constraints, verified sessions, password recovery, cart merging, stale versions, ownership, checkout concurrency and cancellation.

For future schema changes run `npx prisma migrate dev --name change_name` in backend and review the generated SQL. Commit schema and migration files together. Apply migrations without seeds in deployment using `npx prisma migrate deploy`.

## Try the storefront locally

1. Upgrade an existing checkout with `npm ci` and `npm run db:setup` after stopping any running development servers. The migrations retain existing orders. Keep your existing backend/.env.
2. Run `npm run dev`. Add a size to your bag and choose **Sign in to checkout**. Create an account using a test email, a 10-digit Indian mobile number and a password of at least 15 characters.
3. Without Google Apps Script or SMTP, local email messages are private text files in `backend/.mail/`. Enter the six-digit code from the latest VERIFY message on the registration page. You can refresh the same tab. Resend code becomes available 60 seconds after each request. After verification, sign in. RESET messages still contain a password reset link. These files contain one-time secrets. Keep them private and remove test messages after use.
4. Review the merged bag, edit quantities or sizes and proceed to checkout. Confirm the details and acknowledgement. The server records an unpaid order with a 15-minute deadline. Pick Razorpay or Cashfree, choose Simulate and try Failure → Retry → Success in local mode. Use a new order for the other provider. No money changes hands and no collection QR is issued.
5. Select your profile and **My orders** to inspect or cancel an eligible unpaid order. Sign out to return to guest shopping.

For inbox delivery, set SMTP_URL and MAIL_FROM in backend/.env and restart. Use the SMTP credentials issued by your provider and its authorized sender address. Run `npm run mail:check -w backend` to check the connection without sending an email. An example configuration is `SMTP_URL=smtps://USER:URL_ENCODED_SECRET@smtp.example.com:465` and `MAIL_FROM=sender@example.com`. Keep credentials out of Git. Local messages are never forwarded automatically. Select Resend code after changing mail settings. Set APP_ORIGIN to the exact frontend origin without a trailing slash. Production requires an HTTPS origin and SMTP. Serve the SPA and /api from the same origin with a history fallback. The local development UI uses http://127.0.0.1:5173. Registration codes expire in 10 minutes or after five incorrect guesses, reset links in 15 minutes and sessions after 7 days or 30 with Remember me.

## API notes

All writes require JSON, the configured Origin and the custom header `X-Campus: 1`. Use the HttpOnly session cookie from login. Guest selections stay in the browser. Account bags are scoped to the first open campaign by closing date. Saved favourites remain browser-local.

- /api/auth supports POST register, resend-verification, verify-email, login, logout, forgot-password, reset-password and change-password, GET me and PATCH profile. Registration always assigns CUSTOMER.
- GET /api/cart returns cartId and cartVersion. Send both in every cart mutation. POST /api/cart/items adds variantId and quantity. PATCH or DELETE /api/cart/items/:variantId edits or removes a line. DELETE /api/cart clears the bag. POST /api/cart/merge accepts items and a reusable mergeKey UUID.
- GET /api/checkout/preview returns a quote and totalAmount in paise. POST /api/orders takes cartId, cartVersion, quote, expectedTotal, checkoutKey UUID, customer and termsAccepted. Reuse the same request on a network retry. A changed request or stale cart returns 409. A new order, item snapshots, cart clearing and audit entry commit together.
- GET /api/orders and GET /api/orders/:id are owner-only. POST /api/orders/:id/cancel cancels an open unpaid order without a gateway attempt.

## Payments

See [sandbox setup and API details](docs/payments.md). Existing installations without PAYMENT_MODE default to test mode with no active gateways until configured. The sample .env uses explicit local simulation for an offline walkthrough.

## Receipts and collection

[Part 4 walkthrough](docs/collection.md) · [Sample PDF with a used test code](docs/sample-receipt.pdf) · [Staff preview](docs/collection-desk.jpg)

After a verified test payment, open **Receipt & pickup QR**. Use a separate browser profile for the volunteer. To create a local simulation-only volunteer run `npm run demo:volunteer -w backend`. The command saves a random login in backend/.mail. Open **My profile → Open collection desk** to review the item list and confirm once.

The original receipt and collection tables already enforce one record per order. No new migration is required for Part 4. Keep backend/.pickup-key private and stable across restarts. Set PICKUP_SECRET on shared servers. All payments and collections remain test-only.
