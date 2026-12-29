# ADR-007: ORM, migrations, and BIGINT handling

## Context
We need typed queries, committed SQL migrations, raw SQL for locking, and exact money arithmetic across PostgreSQL and JavaScript.

## Options
ORM: Drizzle, Kysely, Prisma, TypeORM. Migrations: generated vs hand-written.

## Decision
- **Drizzle ORM** for typed queries, plus raw SQL (`sql` template / `pg` client) for `FOR UPDATE`, `SKIP LOCKED`, the sequence `UPDATE ... RETURNING`, and constraint triggers. Kysely is the fallback if Drizzle's typing becomes a drag; both sit on `pg`.
- **Migrations are hand-written, reviewed SQL** in `src/db/postgres/migrations`, applied forward-only by drizzle's migrator. Reason: this schema depends on triggers, constraint triggers, partial and `INCLUDE` indexes, which `drizzle-kit generate` cannot emit. `schema.ts` is the typed mirror. Phase 1 adds a drift check (apply migrations to a scratch database, introspect, compare to `schema.ts`). Expand/contract for any destructive change.
- **BIGINT:** columns are `BIGINT`. node-postgres returns BIGINT as a *string*; Drizzle columns use `bigint({ mode: 'bigint' })` so code sees exact `bigint`. Domain money type is `bigint`. **Wire format: decimal strings** for every minor-unit field (JSON numbers are doubles). A `CHECK` caps single expenses/settlements at 10^11 paise; aggregates (balances) are bounded by BIGINT and serialized as strings. Tests cover the cap boundary and values beyond 2^53.

## Consequences
- Good: exactness end to end; schema depends on nothing the ORM cannot express; migrations are plain SQL anyone can read.
- Cost: two representations of the schema (SQL + Drizzle) must be kept in sync (drift check mitigates); the mobile app must handle string amounts (a tiny `Money` helper in `shared`).
