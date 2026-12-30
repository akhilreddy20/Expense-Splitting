# Architecture Decision Records

Short, honest records: context, options, decision, consequences. A decision is changed by adding a new ADR that supersedes the old one, never by silently editing history.

| ADR | Decision | Status |
|---|---|---|
| [001](ADR-001-polyglot-persistence.md) | PostgreSQL for money and relations, MongoDB for timeline data | Accepted |
| [002](ADR-002-transactional-outbox.md) | Transactional outbox, at-least-once delivery, idempotent consumers | Accepted |
| [003](ADR-003-balances-derived-vs-stored.md) | Ledger is truth; balances are a rebuildable projection with reconciliation | Accepted |
| [004](ADR-004-changes-feed-cursor.md) | Per-group sequence under a row lock for the changes-feed cursor | Accepted |
| [005](ADR-005-locking-and-lock-ordering.md) | Group row lock plus deterministic ordering | Accepted |
| [006](ADR-006-ledger-invariants-in-database.md) | Ledger invariants enforced by the database | Accepted |
| [007](ADR-007-orm-migrations-bigint.md) | Drizzle + hand-written SQL migrations; bigint domain, string wire | Accepted |
| [008](ADR-008-offline-queue-persistence.md) | SQLite (op-sqlite) for the offline queue | Proposed (confirm at the gate) |
| [009](ADR-009-mongo-driver.md) | Native MongoDB driver + Zod, not Mongoose | Accepted |
| [010](ADR-010-expense-revisions.md) | Append-only expense revisions with a write-once supersession pointer | Accepted |
| [011](ADR-011-auth-token-design.md) | HS256 access JWT, opaque rotating refresh token, 10 s grace, 7-day used-token retention | Accepted |
| [012](ADR-012-group-authorization.md) | Per-request PostgreSQL membership check, 404 for non-members, always-an-owner trigger | Accepted |
| [013](ADR-013-hosted-database-hardening.md) | Hosted databases: always TLS, row level security with no policies on every table | Accepted |
| [014](ADR-014-mobile-app-outside-workspaces.md) | The mobile app installs on its own, outside the npm workspaces | Accepted |
| [015](ADR-015-split-engine-and-rounding.md) | One split engine, largest remainder, fair ties | Proposed (Phase 2 gate) |
| [016](ADR-016-durable-idempotency.md) | Idempotency keys in PostgreSQL, from Phase 2 | Proposed (Phase 2 gate) |
| [017](ADR-017-expense-order-and-chain-guards.md) | Stable expense order and guards for the revision chain | Proposed (Phase 2 gate) |
