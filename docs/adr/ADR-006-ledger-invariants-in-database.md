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

## Amendment (Phase 2 design, proposed, decision D9): the ledger must match its expense

The last consequence above left one check out of the database: that entries equal payers minus splits. While designing Phase 2 this was tried, and an expense whose ledger entries had all signs swapped was accepted, because it still sums to zero. Everybody's debt would be reversed, in a table that can never be corrected in place.

Migration `0003` therefore adds a deferred trigger on `ledger_transactions`: entries of an `expense` equal paid minus owed per person, and an `expense_reversal` is the exact opposite of the transaction it reverses. The measured cost of a whole create stays at about 9 ms with 4 participants and 18 ms with 100.

Still outside the database: that `balances` equals the ledger. That would need a sum over the whole ledger on every write; the reconciliation of ADR-003 covers it.
