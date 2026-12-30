# Metrics (real numbers only)

Rule: nothing goes on a resume unless it is recorded here with how it was measured. Unmeasured values stay `[X]`.

## Measured so far

| Metric | Value | How measured | Phase |
|---|---|---|---|
| PostgreSQL tables in the schema | 21 | `information_schema.tables` after applying `0000_init.sql` (PostgreSQL 16) | 0 |
| Database-enforced invariants exercised adversarially | 24 cases (16 from Phase 0, 8 from migration 0001) | `apps/api/scripts/invariants.sql` against PostgreSQL 16 | 0-1 |
| Per-group writer serialization | second writer blocked about 2.0 s until first committed, then got seq 2 | two concurrent `psql` sessions, `UPDATE group_sequences ... RETURNING` | 0 |
| Unit/property tests | 4 passing (money wire format, 1 property test) | `npm test` | 0 |
| API tests (Phase 1) | 117 passing in 15 files, against real PostgreSQL 16 and Redis | `npm test -w apps/api` | 1 |
| Mobile tests (Phase 1) | 52 passing: API client, session, forms and whole-app flows on a scripted server | `npm test` in `apps/mobile` | 1 |
| Invite race | 20 parallel accepts of a 5-use invite: exactly 5 joined, `use_count` 5, 0 deadlock retries | `concurrency.test.ts` | 1 |
| Owner race | 50 rounds of two owners demoting each other: never ownerless | `concurrency.test.ts` | 1 |

## To be measured

| Metric | Target source | Phase |
|---|---|---|
| Test counts and coverage (`packages/shared`) | Jest coverage report in CI | 2-3 |
| PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` before/after: keyset pagination index, partial outbox index, balance index-only scan | 500k-expense seed | 3 |
| MongoDB `explain("executionStats")` before/after: `docsExamined`, `keysExamined`, `executionTimeMillis` for the feed index | seeded `activity_events` | 4 |
| Average transfer reduction from debt simplification over randomized groups | property/benchmark run | 3 |
| Concurrency test: parallel writes, exact totals, deadlocks = 0 | Jest concurrency test | 2 |
| Pipeline lag (commit to projected), p95 | worker metrics | 4 |
| FlatList render performance notes | on-device measurement | 2 |
