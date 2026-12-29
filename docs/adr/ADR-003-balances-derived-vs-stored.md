# ADR-003: Balances are derived; the stored table is a rebuildable projection

## Context
Reading "who owes what" must be fast, but storing a mutable balance as truth makes bugs unrecoverable and audits impossible.

## Options
1. Only derive from the ledger on every read (`SUM ... GROUP BY user_id`). Always right; cost grows with ledger size.
2. Store balances as the only truth and update in place. Fast; history lost; one bug corrupts permanently.
3. **Ledger is truth; maintain a `balances` projection in the same transaction; reconcile** (chosen).

## Decision
`ledger_entries` (append-only) is the source of truth. The `balances` table is updated in the same transaction as the entries (so it is never stale after commit) and is declared a projection: it can be dropped and rebuilt from the ledger at any time. A deferred trigger asserts the group's balances sum to zero at commit.
Reconciliation function (Phase 3): for each group, `SUM(amount_minor) GROUP BY user_id` from the ledger must equal `balances.balance_minor`, and group totals must be zero. It runs in tests, as a CLI, and (optionally) as a nightly job that alerts on drift.

## Consequences
- Good: O(members) reads; any drift is detectable and repairable; edit/delete are just more ledger rows.
- Cost: every write maintains two representations; the application must keep them consistent (the reconciliation test and property tests guard this; the SQL zero-sum triggers catch gross errors).
- Escape hatch: if the projection is ever wrong, rebuild it and file a bug; money was never at risk because the ledger is authoritative.
