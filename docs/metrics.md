# Metrics (real numbers only)

Rule: nothing goes on a resume unless it is recorded here with how it was measured. Unmeasured values stay `[X]`.

## Measured so far

| Metric | Value | How measured | Phase |
|---|---|---|---|
| PostgreSQL tables in the schema | 21 | `information_schema.tables` after applying `0000_init.sql` (PostgreSQL 16) | 0 |
| Database-enforced invariants exercised adversarially | 16 cases (14 invalid states rejected, 2 valid accepted) | `apps/api/scripts/invariants.sql` against PostgreSQL 16 | 0 |
| Per-group writer serialization | second writer blocked about 2.0 s until first committed, then got seq 2 | two concurrent `psql` sessions, `UPDATE group_sequences ... RETURNING` | 0 |
| Unit/property tests | 4 passing (money wire format, 1 property test) | `npm test` | 0 |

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
