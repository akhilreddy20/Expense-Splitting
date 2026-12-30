# SplitLedger

A Splitwise-style expense-sharing app built as an SDE-2 portfolio project: React Native + TypeScript, Node/Express, **PostgreSQL** (money, ledger, outbox), **MongoDB** (activity feed, comments, audit logs), Redis (rate limits, queues), Razorpay, FCM.

**Status: Phase 1 (auth, groups, members, invites) is complete with API and Android app. Phase 2 (expenses, splits, ledger, balances): API done, app next.** The polished README (architecture diagram, outbox diagram, tradeoffs, perf numbers, screenshots) is a Phase 6 deliverable. Until then, read:

| Document                                                   | What it is                                                                                   |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| [`docs/architecture.md`](docs/architecture.md)             | component diagram, six flow diagrams, the 15 hardest interview questions                     |
| [`docs/design/overall-hld.md`](docs/design/overall-hld.md) | system-level HLD: requirements, capacity math, failure matrix, security, scaling, narratives |
| [`docs/design/overall-lld.md`](docs/design/overall-lld.md) | module map, error model, logging, migrations, testing strategy, catalogs                     |
| [`docs/schema.md`](docs/schema.md)                         | every table, column, index, invariant; MongoDB collections and TTL                           |
| [`docs/adr/`](docs/adr/README.md)                          | the decision records                                                                         |
| [`docs/api-surface.md`](docs/api-surface.md)               | every endpoint, auth, idempotency, rate tier, stores touched                                 |

## Run locally (Windows PowerShell + Docker Desktop)

```powershell
# 1. Install dependencies (Node 20.19+; Node 22 recommended)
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

### Hosted databases (Supabase, MongoDB Atlas)

Docker is the default. To use hosted databases for development, change `DATABASE_URL` and `MONGO_URL` in `.env`, then:

1. **Supabase:** open Database Settings, SSL Configuration, download the certificate, save it as `certs/supabase.crt` and set `DATABASE_CA_CERT=certs/supabase.crt`. Remote connections are always encrypted; the certificate also proves the server is really Supabase. `NODE_ENV=production` refuses to start without it.
2. **Supabase:** run `npm run db:migrate`. Migration `0002` closes every table to Supabase's public Data API. Connect as the role that ran the migrations (`postgres`), because row level security hides all rows from other roles.
3. **Atlas:** add your current IP address under Network Access. A blocked IP shows up as `tlsv1 alert internal error`.
4. Run `npm run smoke`. It fails if a table is exposed or the PostgreSQL connection is not encrypted.

`npm run db:reset` only touches the Docker databases. `npm test` always uses the Docker PostgreSQL and Redis, and refuses a database whose name does not end in `_test`.

Stop everything with `npm run db:down`; wipe volumes and start clean with `npm run db:reset`.

Optional: attack the database invariants yourself (expects a freshly migrated, EMPTY database; run `npm run db:reset` then `npm run db:migrate` first):

```powershell
Get-Content apps/api/scripts/invariants.sql | docker compose exec -T postgres psql -U splitledger -d splitledger
```

Each `CASE` line states whether it should succeed or error. `npm test` runs the same file and also checks that each case fails for the right reason.

Housekeeping, safe at any time (schedule daily): `npm run tokens:purge -w apps/api` and `npm run idempotency:purge -w apps/api`.

## Repo layout

```
apps/api/          Express API, workers, db/postgres, db/mongo, scripts
apps/mobile/       React Native app, installs on its own: see apps/mobile/README.md
packages/shared/   Zod schemas, types, money and split engine (pure functions), (later) debt simplification
docs/              architecture, design (HLD/LLD per phase), schema, ADRs, perf, metrics
```

## Working agreement

One phase at a time; each phase has a design gate (HLD + LLD, no code) and a code gate (tests green, lint and typecheck clean, docs updated). Branch per phase, conventional commits, never commit secrets.
