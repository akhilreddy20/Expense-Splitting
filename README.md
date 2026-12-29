# SplitLedger

A Splitwise-style expense-sharing app built as an SDE-2 portfolio project: React Native + TypeScript, Node/Express, **PostgreSQL** (money, ledger, outbox), **MongoDB** (activity feed, comments, audit logs), Redis (rate limits, queues), Razorpay, FCM.

**Status: Phase 1 backend (auth, groups, members, invites). The mobile app is next.** The polished README (architecture diagram, outbox diagram, tradeoffs, perf numbers, screenshots) is a Phase 6 deliverable. Until then, read:

| Document                                                   | What it is                                                                                   |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| [`docs/architecture.md`](docs/architecture.md)             | component diagram, six flow diagrams, the 15 hardest interview questions                     |
| [`docs/design/overall-hld.md`](docs/design/overall-hld.md) | system-level HLD: requirements, capacity math, failure matrix, security, scaling, narratives |
| [`docs/design/overall-lld.md`](docs/design/overall-lld.md) | module map, error model, logging, migrations, testing strategy, catalogs                     |
| [`docs/schema.md`](docs/schema.md)                         | every table, column, index, invariant; MongoDB collections and TTL                           |
| [`docs/adr/`](docs/adr/README.md)                          | ten decision records                                                                         |
| [`docs/api-surface.md`](docs/api-surface.md)               | every endpoint, auth, idempotency, rate tier, stores touched                                 |

## Run locally (Windows PowerShell + Docker Desktop)

```powershell
# 1. Install dependencies (Node 20.12+; Node 22 recommended)
npm install

# 2. Create your env file
Copy-Item .env.example .env
# then fill in JWT_ACCESS_SECRET and INVITE_CODE_PEPPER (two different values from):
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# 3. Start PostgreSQL, MongoDB and Redis; waits until all are healthy
npm run db:up

# 4. Apply the PostgreSQL migration
npm run db:migrate

# 5. Prove all three stores work (runs a real Postgres transaction, ensures Mongo indexes, pings Redis)
npm run smoke

# 6. Start the API on http://localhost:3000 (check http://localhost:3000/readyz)
npm run api:dev

# Quality gates (same as CI). The API tests need step 3 running; they use their own splitledger_test database
npm run format:check
npm run lint
npm run typecheck
npm test
```

Stop everything with `npm run db:down`; wipe volumes and start clean with `npm run db:reset`.

Optional: attack the database invariants yourself (expects a freshly migrated, EMPTY database; run `npm run db:reset` then `npm run db:migrate` first):

```powershell
Get-Content apps/api/scripts/invariants.sql | docker compose exec -T postgres psql -U splitledger -d splitledger
```

Each `CASE` line states whether it should succeed or error.

## Repo layout

```
apps/api/          Express API, workers, db/postgres, db/mongo, scripts
apps/mobile/       React Native app (generated in Phase 1, not here yet)
packages/shared/   Zod schemas, types, money utils, (later) split + simplify pure functions
docs/              architecture, design (HLD/LLD per phase), schema, ADRs, perf, metrics
```

## Working agreement

One phase at a time; each phase has a design gate (HLD + LLD, no code) and a code gate (tests green, lint and typecheck clean, docs updated). Branch per phase, conventional commits, never commit secrets.
