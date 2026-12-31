# Part 4 · Receipts and collection

Campus Supply issues a digital receipt and a single-use pickup pass for a verified merchandise payment. Entry remains free. **All examples and current handovers are for practice. Never release real merchandise against these passes.**

[Example PDF](sample-receipt.pdf) · [Volunteer view](collection-desk.jpg)

## Try the complete flow

1. Follow the [local setup](../README.md) with PAYMENT_MODE=simulate. Stop the existing dev servers before installing dependencies with npm ci. Start both apps with npm run dev.
2. Create a customer account, verify the email and place a merchandise order. Choose a simulated gateway, then Success. Failed or pending attempts cannot generate a pass.
3. Open **Receipt & pickup QR** or return through **My profile → My orders**. Download the PDF and save the PNG. The example PDF above has a spent code. Use your own new code for a successful scan.
4. For local practice, run `npm run demo:volunteer -w backend` once from the repository root. The script creates a separate volunteer on local PostgreSQL and writes a random sign-in to an ignored backend/.mail/volunteer-*.txt file. The first line is the email and the second is the password. Each invocation creates a new user. Do not share this file or commit it.
5. Sign in as that volunteer in a private window or separate browser profile. Regular tabs share the same sign-in cookie. Visit **My profile → Open collection desk**. A customer's account cannot approve a handover. The practice account cannot approve gateway sandbox orders.
6. Select the counter number. Use the rear camera with permission on localhost or HTTPS. Alternatively upload the saved PNG or paste the text decoded by a QR reader. Images are decoded by the browser. The API receives the pass string, not the picture. The scanner needs an internet or local connection to the backend.
7. Check the name with the customer, compare each product, size, colour and quantity and prepare the whole bundle. Select **Confirm test collection** once. Wait for the recorded result. A scan alone never consumes the pass.
8. Select **Scan next pass** and rescan the same image. The desk should block the second attempt and display the previous counter and time. The customer's open receipt refreshes within about 15 seconds. Reload to see the result immediately.

## How the pipeline works

```mermaid
sequenceDiagram
    participant G as Payment processor
    participant DB as PostgreSQL
    participant C as Customer
    participant V as Volunteer
    G->>DB: Lock order and accept verified charge
    G->>DB: Create unique receipt and pickup record
    G->>DB: Commit all changes together
    C->>DB: Request receipt through owner-only API
    DB-->>C: Order snapshot, receipt and eligible pass
    C->>V: Present QR
    V->>DB: Verify through staff API
    DB-->>V: Name and item list
    V->>DB: Confirm order, token and counter
    DB->>DB: Lock, recheck, collect, complete and audit
    DB-->>V: Confirm once or reject
```

### 1. Receipt issuance

The payment ledger calls `issue` inside the payment acceptance transaction. Existing unique constraints cover receipt order ID, receipt payment ID, receipt number and collection order ID. Repeated callbacks cannot issue a second pass. Eligible Part 3 orders are upgraded on the owner's first receipt request. Old catalogue fixtures with no accepted payment do not qualify.

The receipt uses the checkout-time item names, colours, sizes, quantities and prices. The original receipt number and issuance time stay fixed. The PDF is rendered on request so a later copy can show an updated collection status. Its order reference, provider, transaction reference, method, line totals and INR amount come from PostgreSQL. This is a test payment acknowledgement, not a tax invoice.

The **Email my receipt** button sends the PDF only to the verified address associated with the order. Without SMTP the app saves the PDF in backend/.mail and explicitly indicates that no message was sent. PDF creation and SMTP happen outside payment acceptance, so a mail outage cannot reverse a paid order.

### 2. QR privacy and access

The QR holds an opaque code derived from a server secret, the payment environment and private record IDs. No customer information or bank details are encoded. Only the code hash is indexed in PostgreSQL. The same pass appears in the PDF, PNG and account. Keep all copies private. Anyone holding a screenshot can present it before its owner, so volunteers should check the customer's identity.

Development generates an ignored backend/.pickup-key. Back it up securely with the database. Production configuration requires a private PICKUP_SECRET of at least 32 characters. Use a high-entropy random value shared across instances and keep it stable. Changing or losing it invalidates existing passes. Do not put it in frontend variables or source control.

### 3. Atomic collection

The API requires an active, verified VOLUNTEER or ADMIN. Both operations check the token, test environment, accepted payment, amount, order state, refund state, discrepancies, collection window, pass state and item totals. A future collection start still allows the owner to download the pass. The staff API enforces the opening time. A revoked, expired, disputed, refunded or already collected pass is blocked.

Confirmation takes a PostgreSQL row lock on the order and rechecks everything. It conditionally changes exactly one READY collection with no collection time or revocation. It stores the server time, staff ID and counter, changes the order to COMPLETED and writes an ORDER_COLLECTED audit event. All writes commit together. A competing counter waits for the lock, then sees the recorded handover and receives HTTP 409. [Refund requests](refunds.md) acquire the same order lock. If the request commits first, the scanner rejects the saved code. If collection commits first, the refund request fails.

If the connection fails after confirmation, **do not repeat the handover**. Recheck online and inspect the previous time and counter with the organiser. A saved screenshot can remain readable after pickup, but its database record can never be consumed twice through these routes. No offline or partial collection is supported.

## API reference

All paths use /api. Authenticated POSTs use the existing Origin, X-Campus and JSON checks.

| Method and path | Access | Result |
| --- | --- | --- |
| GET /orders/:id/receipt | Order owner | Receipt details and eligible QR data URL |
| GET /orders/:id/receipt.pdf | Order owner | PDF download |
| POST /orders/:id/receipt/email | Order owner | Send to original verified address or save locally |
| POST /collection/verify | Staff | Submit token for a read-only review |
| POST /collection/confirm | Staff | Submit token, reviewed orderId and counter to record the handover |

Run `npm test` on a seeded development database. The collection integration test submits two concurrent requests under different staff accounts and verifies one success, one conflict, one collector and one audit record.
