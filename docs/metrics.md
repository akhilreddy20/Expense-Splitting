# Metrics (real numbers only)

Rule: nothing goes on a resume unless it is recorded here with how it was measured. Unmeasured values stay `[X]`.

## Measured so far

| Metric | Value | How measured | Phase |
|---|---|---|---|
| PostgreSQL tables in the schema | 21 | `information_schema.tables` after applying `0000_init.sql` (PostgreSQL 16) | 0 |
| Database-enforced invariants exercised adversarially | 33 cases (16 from Phase 0, 8 from migration 0001, 9 from 0003), each checked for the right error | `apps/api/scripts/invariants.sql`, run by `invariants.test.ts` in CI | 0-2 |
| Per-group writer serialization | second writer blocked about 2.0 s until first committed, then got seq 2 | two concurrent `psql` sessions, `UPDATE group_sequences ... RETURNING` | 0 |
| Unit/property tests | 4 passing (money wire format, 1 property test) | `npm test` | 0 |
| API tests (Phase 1) | 117 passing in 15 files, against real PostgreSQL 16 and Redis | `npm test -w apps/api` | 1 |
| Mobile tests (Phase 1) | 52 passing: API client, session, forms and whole-app flows on a scripted server | `npm test` in `apps/mobile` | 1 |
| Invite race | 20 parallel accepts of a 5-use invite: exactly 5 joined, `use_count` 5, 0 deadlock retries | `concurrency.test.ts` | 1 |
| Split engine | 100% of lines and branches; 5 property tests; ties spread 33 to 34% each among 3 people over 30,000 bills | Jest coverage threshold and a simulation | 2 |
| API tests (Phase 2) | 228 passing in 23 files; shared package 90 | `npm test` | 2 |
| Mobile tests (Phase 2) | 126 passing: form logic, every screen on a scripted server, all 18 worked split examples | `npm test` in `apps/mobile` | 2 |
| Real app client against the real server | lost answer, retry, edit, conflict, delete: one expense, exact balances, preview equal to what was booked | `mobileClient.test.ts` | 2 |
| Mutation check, app | 16 deliberate bugs in form, list and client; 15 caught at first, 16 after adding time zone tests | same script | 2 |
| Mutation check | 18 deliberate bugs in the expense code, 18 caught | script that breaks one line at a time and runs the expense tests | 2 |
| Random model test | 300 random creates, edits, deletes by 5 people: balances = ledger = independent calculator | `expenseModel.test.ts` | 2 |
| Parallel writes in one group | 200 mixed creates, edits, deletes at once: exact totals, 0 deadlock retries, sequence without gaps | `expenseModel.test.ts` | 2 |
| Same request 10 times at once | 1 expense, 10 equal answers | `idempotency.test.ts` | 2 |
| Create / edit an expense (4 people) | p95 11 ms / 17 ms, n = 400 | service call, PostgreSQL 16 on the same machine, all commit-time checks on | 2 |
| Repeat of a saved request | p95 2 ms, n = 400 | same | 2 |
| Expense list, page of 20 out of 50,000 | p95 3 ms on page 1 and about 2,300 pages deep, n = 300 each; index range scan, no sort | same, `EXPLAIN (ANALYZE, BUFFERS)` | 2 |
| Throughput of one group | about 90 creates per second (200 sent at once) | same | 2 |
| Owner race | 50 rounds of two owners demoting each other: never ownerless | `concurrency.test.ts` | 1 |

## To be measured

| Metric | Target source | Phase |
|---|---|---|
| Test counts and coverage (`packages/shared`) | Jest coverage report in CI | 2-3 |
| PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` before/after: keyset pagination index, partial outbox index, balance index-only scan | 500k-expense seed | 3 |
| MongoDB `explain("executionStats")` before/after: `docsExamined`, `keysExamined`, `executionTimeMillis` for the feed index | seeded `activity_events` | 4 |
| Average transfer reduction from debt simplification over randomized groups | property/benchmark run | 3 |
| Pipeline lag (commit to projected), p95 | worker metrics | 4 |
| FlatList render performance notes | on-device measurement | 2 |
