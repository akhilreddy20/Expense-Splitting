# ADR-006: Ledger invariants are enforced by the database

## Context
"Entries in a transaction sum to zero" is the central correctness claim. Application code can have bugs; the database can reject them.

## Options
1. Application-level checks only, with a scanning test. Cheap, but a single missed code path commits bad money.
2. **Deferred constraint triggers** checking at COMMIT (chosen).
3. Statement-level triggers with transition tables. Faster for large transactions; more complex.

## Decision
Deferred constraint triggers (`AFTER INSERT ... DEFERRABLE INITIALLY DEFERRED`) enforce, at commit: ledger transaction entries sum to zero; headers are never empty; expense payers and splits each sum to the total; a group's balances sum to zero. `BEFORE UPDATE OR DELETE` triggers make ledger, payers and splits append-only; `expenses` allows only a one-time `superseded_by_id` write. Plain `CHECK`s, unique indexes and composite foreign keys cover amounts, uniqueness (including "a transaction is reversed once") and membership. Settlement transitions are guarded by a `BEFORE UPDATE` trigger.
Verified against PostgreSQL 16 by `apps/api/scripts/invariants.sql` (16 cases). Phase 2 converts this into automated Jest tests.

## Consequences
- Good: bad money cannot commit even from a buggy code path or an ad hoc SQL session.
- Cost: triggers add hidden behavior (documented in `schema.md`); per-row firing is O(k^2) per transaction of k entries (negligible for k up to about 12; use transition-table triggers if that changes); bulk loads for the perf seed script must still satisfy them (the seed inserts balanced transactions; it does not disable triggers).
- Not enforced in SQL by design: that entries equal payers-minus-splits and that `balances` equals the ledger. Those are application logic proven by property tests and the reconciliation test. Superuser can still disable triggers; that is an operational control, not a code path.
