# SplitLedger: overall LLD (living document)

Updated every phase. Current version: **Phase 1** (backend and mobile app) (module map, cross-cutting design, empty catalogs). Each later phase appends to the catalogs in section 8 and lists what changed in section 9. Companion: [`overall-hld.md`](overall-hld.md), [`../schema.md`](../schema.md).

## 1. Module map

```
splitledger/
  packages/shared/src/            PURE code, no I/O, runs on server and phone
    money.ts                      bigint money rules, wire schemas, MAX_AMOUNT_MINOR      (Phase 0)
    enums.ts                      closed vocabularies mirroring SQL CHECKs                (Phase 0)
    events.ts                     outbox envelope, EVENT_TYPES, EVENT_ROUTING             (Phase 0)
    split/                        equal, exact, percentage, shares, largest remainder     (Phase 2)
    simplify/                     greedy heap debt simplification                         (Phase 3)
    schemas/                      Zod request/response schemas per route                  (Phase 1+)
  apps/api/src/
    config.ts                     validated env (Zod), fail fast
    http/                         app factory, middleware, routes (thin)                  (Phase 1+)
    services/                     business transactions, one per use case                 (Phase 1+)
    repositories/                 SQL/Mongo access, one per aggregate                     (Phase 1+)
    db/postgres/                  schema.ts, migrations/, pool + tx helper
    db/mongo/                     schemas.ts, collections.ts (+ ensureMongoIndexes)
    workers/                      relay, projector, notifier, reminders                   (Phase 4/6)
    lib/                          logger, errors, ids, crypto helpers
  apps/api/scripts/               migrate, smoke, invariants.sql, seed, reconcile, dlq-replay
  apps/mobile/                    React Native app                                        (Phase 1+)
```

```mermaid
flowchart TB
  routes["http/routes (thin: parse, call service, shape response)"]
  mw["http/middleware (rate limit, validate, authn, group authz)"]
  svc["services (business transactions, own the tx boundary)"]
  repo["repositories (SQL / Mongo access)"]
  pg["db/postgres"]
  mg["db/mongo"]
  wk["workers (relay, projector, notifier)"]
  shared["packages/shared (pure)"]

  routes --> mw
  routes --> svc
  svc --> repo
  svc --> shared
  repo --> pg
  repo --> mg
  wk --> svc
  wk --> repo
  mw --> repo
  routes --> shared
```

**Caption.** Dependencies point downward only: routes call services, services call repositories, repositories touch the databases, and everything may use the pure `shared` package. Workers sit beside routes and reuse the same services and repositories, so there is one implementation of each business rule. When narrating, name the forbidden arrows: routes never touch a database, repositories never call services, and `shared` imports nothing from the apps.

## 2. Dependency rules (enforced by review and, from Phase 1, an ESLint `no-restricted-imports` rule)

1. `packages/shared` imports only `zod` and itself. No Node, no React Native, no I/O. It is consumed by both API and mobile.
2. Routes contain no SQL and no business rules. Services own transactions (`withTransaction(fn)`); repositories take a transaction handle and never open their own.
3. Only the **outbox writer** (inside services' transactions) and **workers** cross the PostgreSQL/Mongo boundary conceptually. A single request handler must never use both a PostgreSQL write and a Mongo write (the comment endpoints write Mongo only).
4. Workers call services/repositories, never routes.
5. Mobile imports `@splitledger/shared` for types and schemas and never re-declares an API shape (hard rule 8: the backend is the source of truth).

## 3. Error model

One response shape for every non-2xx:

```json
{ "error": { "code": "EXPENSE_VERSION_CONFLICT", "message": "Human-readable, safe to show.", "requestId": "8b2f...", "details": { } } }
```

`details` is optional, safe for clients (for example a field map for validation errors, or `serverVersion` for a 409). Internals (stack traces, SQL, driver messages, table names) are never returned.

| HTTP | `code` examples | When |
|---|---|---|
| 400 | `VALIDATION_FAILED` | Zod failure on params, query or body; `details.fields` |
| 401 | `UNAUTHENTICATED`, `TOKEN_EXPIRED`, `INVALID_CREDENTIALS`, `REFRESH_INVALID`, `REFRESH_REUSED` | missing/invalid/expired access token; bad login; unknown/expired/revoked refresh token; reuse detected |
| 403 | `FORBIDDEN_ROLE` | member lacks the role (for example owner-only action) |
| 404 | `NOT_FOUND`, `INVITE_INVALID` | missing resource **or** caller is not a group member (no existence leak) |
| 409 | `EXPENSE_VERSION_CONFLICT`, `ALREADY_MEMBER`, `EMAIL_TAKEN`, `LAST_OWNER`, `MEMBER_HAS_BALANCE`, `GROUP_ARCHIVED`, `GROUP_HAS_BALANCES`, `EXPENSE_EXISTS`, `EXPENSE_DELETED`, `MEMBER_LEFT`, `ILLEGAL_STATE_TRANSITION` | optimistic conflict or state conflict; may carry server state |
| 413 | `PAYLOAD_TOO_LARGE` | body limit |
| 422 | `IDEMPOTENCY_KEY_REUSED`, `UNBALANCED_SPLIT`, `PARTICIPANT_NOT_MEMBER` | semantically invalid |
| 429 | `RATE_LIMITED` | with `Retry-After` |
| 500 | `INTERNAL` | unexpected; logged with `requestId`; generic message |
| 503 | `DEPENDENCY_UNAVAILABLE` | Mongo/Redis/PG unreachable for that endpoint |

Implementation: typed `AppError(code, httpStatus, message, details?)`; one error-handling middleware maps `ZodError`, `AppError` and unknown errors. PostgreSQL error codes map to domain errors in one place (`23505` unique violation to the relevant conflict, `23514` check/trigger violation to `INTERNAL` plus an alert because the application should have prevented it, `40P01` deadlock and `40001` serialization to a bounded retry).

## 4. Configuration

All configuration via environment variables, parsed once by `loadConfig()` in `src/config.ts` with Zod; the process exits at boot on any invalid value, reporting only the **names** of bad fields, never values. `.env.example` is the documented list; `.env` is git-ignored. Phase additions: `JWT_ACCESS_SECRET`, Razorpay keys and webhook secret, Firebase service account path. Secrets come from the environment (CI secrets, platform secret store), never from the repo.

## 5. Logging and correlation ids

- `pino` JSON logs. Each request gets a `requestId` (accept inbound `X-Request-Id` only if it matches a safe pattern, else generate a UUID) returned in the `X-Request-Id` response header and in every error body.
- The `requestId` is copied into the outbox event `meta` (with `ip` and `userAgent` for audit) so a log line, an outbox row, a worker job and a Mongo audit document are all joinable by one id.
- Workers log `eventId` and `jobId` on every line.
- **Never log:** passwords, access or refresh tokens, token hashes, Razorpay secrets or webhook signatures, FCM tokens, full request bodies, `Authorization` headers. pino `redact` paths enforce it for headers and known body fields; a test asserts a login request produces no log line containing the password.
- Log levels: `info` for request completion (method, route pattern, status, duration), `warn` for security events and handled conflicts, `error` for unexpected failures.

## 6. Migrations strategy

- Forward-only, hand-written SQL in `apps/api/src/db/postgres/migrations`, numbered `NNNN_name.sql`, tracked in `meta/_journal.json`, applied by `npm run db:migrate` (drizzle migrator; each file in a transaction).
- Never edit an applied migration; add a new one. Destructive changes use expand/contract across two releases.
- CI applies all migrations to an empty PostgreSQL service container on every PR; the smoke script verifies the expected tables exist. From Phase 1 a drift check compares the migrated schema to `schema.ts`.
- Mongo indexes are created idempotently at boot by `ensureMongoIndexes` (safe to run repeatedly; changing an index definition means creating the new index, then dropping the old one).

## 7. Testing strategy

| Layer | Tool | Proves |
|---|---|---|
| Pure logic (`shared`) | Jest + `fast-check` | split rounding exactness, simplification properties, money wire format; coverage threshold enforced in CI |
| Repositories and services | Jest + **real PostgreSQL** (Testcontainers locally, service container in CI) | transactions, rollback completeness, constraint behavior, locking |
| Concurrency | Jest, N parallel connections | exact totals and no deadlock (SQLSTATE `40P01`) under parallel writes to one group |
| HTTP | Supertest against the app + real PG | status codes, error shape, validation, auth, **non-member denied on every group route** |
| Workers | Jest + real PG + `mongodb-memory-server` + BullMQ on Redis | duplicate delivery gives one document, crash/restart safety, DLQ behavior |
| Database invariants | `invariants.sql` by hand with psql, and the same file in Jest | the triggers and constraints in `schema.md` 1.3 |
| Mobile | Jest + React Native Testing Library; manual device checks | sync engine state machine, optimistic UI, interceptor single-flight refresh |
| CI | GitHub Actions | format, lint, typecheck, test, migrate, smoke on every PR |

**No in-memory PostgreSQL fake:** it cannot reproduce row locking, deferred constraint triggers, or `SKIP LOCKED`, which are the behaviors under test.

Naming rule for the test plan (each phase LLD): `design claim -> test name`, one to one.

## 8. Catalogs (each phase appends)

### 8.1 Algorithms

| Algorithm | Defined in | Complexity | Phase |
|---|---|---|---|
| Largest-remainder rounding | phase-2-lld, ADR-015 | O(n log n) | 2 |
| Lock ordering and write transaction script | phase-2-lld, ADR-005 | n/a | 2 |
| Keyset pagination encoding | phase-2-lld, ADR-017 | O(log n + page) | 2 |
| Money text parsing and formatting | phase-2-lld | O(n) | 2 |
| Debt simplification (heap greedy) | phase-3-lld | O(n log n), at most n-1 transfers | 3 |
| Balance reconciliation | phase-3-lld, ADR-003 | O(ledger rows in group) | 3 |
| Outbox relay (`SKIP LOCKED`) | phase-4-lld, ADR-002 | O(batch) | 4 |
| Feed cursor encoding | phase-4-lld | O(log n + page) | 4 |
| Per-group sequence allocation | phase-5-lld, ADR-004 | O(1) | 5 |
| Retry with exponential backoff and jitter | phase-5-lld | n/a | 5 |
| Webhook signature verification and dedupe | phase-6-lld | O(body) | 6 |

### 8.2 State machines

| Machine | Defined in | Phase |
|---|---|---|
| Refresh-token family (live, rotated, revoked) | phase-1-lld | 1 |
| Expense revision (create, edit, delete) | phase-2-lld, ADR-010 | 2 |
| Outbox row (unpublished, published, purged) | phase-4-lld | 4 |
| Idempotency key (claimed, answered, purged) | phase-2-lld, ADR-016 | 2; Redis fast path in 5 |
| Mobile sync operation (pending, in-flight, failed, done) | phase-5-lld | 5 |
| Settlement (created, pending, paid, recorded, failed) | phase-6-lld; DB guard already in migration `0000` | 6 |

### 8.3 Contracts

| Contract | Defined in | Status |
|---|---|---|
| Outbox event envelope and routing | `packages/shared/src/events.ts` | Phase 0 (envelope); per-type payloads in the emitting phase |
| Money wire format (decimal strings) | `packages/shared/src/money.ts`, ADR-007 | Phase 0 |
| HTTP error shape | section 3 above | Phase 0 |
| Route request/response schemas | phase-N-lld | per phase |
| Mongo document schemas | `apps/api/src/db/mongo/schemas.ts` | Phase 0 |

## 9. Change log

| Phase | What changed in the overall documents |
|---|---|
| 0 | Created. Module map, dependency rules, error model, config, logging, migrations, testing strategy, empty catalogs. |
| 1 (design approved) | Added section 11: Phase 1 error codes, middleware order, lock hierarchy, catalog entries, new dependency rules. |
| 1 (backend built) | Implemented; layering is enforced by ESLint `no-restricted-imports`. Differences from the design: phase-1-lld section 12. |
| 1 (hardening) | ADR-013 and migration `0002`; connection loss, 503 mapping, text rules, IPv6 limits. Every new table must enable row level security. |
| 1 (mobile) | App in `apps/mobile`, outside the workspaces (ADR-014). Differences from the design: phase-1-lld section 12. |
| 2 (design approved) | phase-2-hld and phase-2-lld; ADR-015 to ADR-017, amendment to ADR-006; error codes, algorithms and state machines above. |

## 10. Interview narrative (low level, system wide)

**Five minutes.** "The code has three layers and one pure package. Routes parse and respond, services own the database transaction for one use case, repositories hold the SQL. The pure `shared` package holds money rules, split engines and debt simplification, so the exact same code runs on the server and the phone, and it has no I/O so I can property-test it hard. A write is one service call that opens a PostgreSQL transaction, takes the group lock, writes the business rows, ledger entries, balances, a change-feed row and an outbox row, and commits; deferred triggers re-verify the arithmetic at commit. Workers reuse the same services and repositories; they never call routes. Errors have one shape with a request id that is also stamped into the outbox event, so I can follow one request through logs, the outbox, the queue and Mongo."

**Trickiest 'how exactly' questions.** (1) *How does the zero-sum guarantee work?* A deferred constraint trigger fires per inserted entry at COMMIT and sums the entries of that ledger transaction (using `numeric`, so no overflow); any non-zero sum aborts the commit. (2) *Why can't a transaction be reversed twice?* `UNIQUE(reverses_txn_id)`. (3) *How do you stop a client reading a stale cursor?* The per-group sequence allocation holds a row lock to commit, so sequence order equals commit order. (4) *How do you keep the Drizzle schema honest when the migrations are hand-written?* A drift check from Phase 1 migrates a scratch database and compares it with `schema.ts`. (5) *What stops a route from writing both databases?* The dependency rules plus review; services that write PostgreSQL never import the Mongo repository, and a lint rule enforces it from Phase 1.

**Bugs this design prevents.** Float rounding drift; lost or duplicated expenses on retry; a client skipping a late-committing change; unbalanced ledgers from application bugs; double-applied payment webhooks; Mongo and PostgreSQL drifting after a crash; IDOR via guessable ids; deadlocks from inconsistent lock order; silent edits to history.

## 11. Phase 1 additions

- **Error codes** added: see the table in section 3 (all Phase 1 codes are listed there).
- **Middleware order** is fixed in `phase-1-lld.md` section 1.6 and applied by one route loop (`RouteDef` tables), so every route gets the same chain and tests can iterate the table.
- **Lock hierarchy** (extends ADR-005): auth families, idempotency, group sequence row, member rows, balances, invite row. See `phase-1-lld.md` section 7.
- **Catalog entries:** state machine "Refresh-token family" and "Membership" (phase-1-lld section 5); algorithms "Refresh with rotation, grace and reuse" and "Invite code generation" (section 6); contracts: Phase 1 route schemas (section 3) and the 11 Phase 1 outbox event payloads (section 2.3).
- **Dependency rule added:** a lint rule forbids `services` importing `express` and `repositories` importing `services`; a route-table meta-test forbids any `:groupId` route without group authorization.
