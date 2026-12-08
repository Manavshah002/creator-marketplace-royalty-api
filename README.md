# Creator Marketplace Royalty API

A TypeScript/Express API for creator asset listings, secure downloads, simulated payments, and a double-entry marketplace ledger.

## Architecture

```mermaid
flowchart LR
  Client --> API[Express 5 API]
  API --> PG[(PostgreSQL 18)]
  API --> Redis[(Redis 7)]
  API --> S3[(S3 / local MinIO)]
  API --> Jobs[BullMQ queues]
  Jobs --> Worker[Media worker]
  Worker --> S3
  Worker --> PG
  Jobs --> DLQ[Webhook dead-letter queue]
```

## Local setup

Requirements: Docker Compose and Node.js 26.

```bash
npm install
npx prisma generate
docker compose up --build
```

The compose stack exposes the API at `http://localhost:3000`, PostgreSQL at `localhost:5432`, Redis at `localhost:6379`, and MinIO at `http://localhost:9000` (console: `http://localhost:9001`). The checked-in `.env` contains local-only defaults; do not use them outside local development. Copy `.env.example` and provide managed services and strong secrets for deployment.

For running commands directly on the host, change `DATABASE_URL`, `REDIS_URL`, and `S3_ENDPOINT` in `.env` to use `localhost` instead of service names.

## Development

```bash
npm run dev
npm run dev:worker
npm run typecheck
npm test
```

The API applies Prisma migrations on container startup. To run migrations manually, use `npm run db:migrate` during development or `npm run db:deploy` in deployment.

## API outline

- `POST /api/auth/register`, `/api/auth/login`, `/api/auth/refresh`
- `POST /api/assets` creates an asset and returns a presigned upload URL.
- `POST /api/assets/:id/uploaded` queues image processing after the upload completes.
- `POST /api/assets/:id/listing` lets the current owner list or relist a published asset at a price.
- `GET /api/assets` lists published storefront assets.
- `GET /api/assets/:id/download` returns a 60-second URL to the current owner's asset.
- `POST /api/ledger/purchases` purchases an asset; send a unique `Idempotency-Key`.
- `POST /api/webhooks/payment` accepts simulated payment events and requires `Idempotency-Key`.

Access tokens use `Authorization: Bearer <token>`. Public registration permits only `CREATOR` or `BUYER`; administrative privileges must be provisioned out-of-band. Each completed sale removes the asset from sale; the new owner must explicitly relist it before a secondary purchase can occur. Wallet balances are seeded at zero and the platform wallet is created lazily by the purchase flow. A separate payment settlement integration is intentionally outside this simulated API.

## Financial invariants

All monetary amounts are integer cents represented as PostgreSQL `BIGINT`/JavaScript `bigint`. Purchases lock the asset and all affected wallets inside a serializable transaction. Primary sales allocate 85% to the creator and 15% to the platform. Resales allocate the configured platform fee, creator royalty (basis points), and remaining proceeds to the current owner. Ledger debits equal credits for every order.

## Load test

The script at `tests/load/concurrent-purchase.js` uses k6 to submit simultaneous purchases. Configure `BASE_URL`, `ASSET_ID`, `BUYER_TOKEN`, and a unique `RUN_ID` before running:

```bash
k6 run -e BASE_URL=http://localhost:3000 -e ASSET_ID=<uuid> -e BUYER_TOKEN=<jwt> -e RUN_ID=local-1 tests/load/concurrent-purchase.js
```

| Date | VUs | Duration | Requests | Successful purchases | p95 latency | Notes |
|---|---:|---:|---:|---:|---:|---|
| TBD | TBD | TBD | TBD | TBD | TBD | Run against a dedicated test database |
