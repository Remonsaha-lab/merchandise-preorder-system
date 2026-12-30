# Campus Supply

Part 1 of a merchandise pre-order system. Event entry is free. The storefront reads an open campaign from PostgreSQL. Bag quantities and saved items live in the browser. No stock tracking, sign-in, order submission, payments, refunds or QR scanning are enabled yet.

![Desktop preview](docs/storefront.jpg)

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
 User ||--o{ Order : places
 Campaign ||--o{ Order : receives
 Campaign ||--o{ Product : offers
 Product ||--o{ Variant : defines
 Variant ||--o{ OrderItem : identifies
 Order ||--|{ OrderItem : contains
 Order ||--o{ GatewayOrder : initiates
 GatewayOrder ||--o{ Payment : tracks
 Payment ||--o{ Refund : has
 Payment o|--o{ WebhookEvent : receives
 Payment ||--o| Receipt : funds
 Order ||--o| Receipt : generates
 Order ||--o| Collection : permits
 User o|--o{ Collection : confirms
 User ||--o{ Refund : approves
 User o|--o{ AuditLog : records
```

Amounts are integer paise. Order items preserve size, colour, name and unit price. Each checkout key, receipt per order and collection per order is unique. Provider identifiers are scoped to the gateway. The database records payment attempts separately so later reconciliation can preserve duplicate charges.

Fixtures include 14 demo users, 6 products, 22 variants and 13 orders. All provider references are fictional. The sample users have no login credentials. The three integration tests exercise seeded data, checkout uniqueness, rollback, quantity validation and collection uniqueness.

For future schema changes run `npx prisma migrate dev --name change_name` in backend and review the generated SQL. Commit schema and migration files together. Apply migrations without seeds in deployment using `npx prisma migrate deploy`.

## Next milestone

Before enabling purchases, add authentication and server-side revalidation of campaign dates, variant ownership and totals. Verify signed gateway events before granting pickup rights. Lock the order during refund or collection confirmation. A unique collection record alone cannot prevent concurrent handovers.
