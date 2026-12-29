# ADR-005: Locking strategy and lock ordering

## Context
Concurrent writes to one group (two people add expenses at once, a settlement lands during an edit) must not corrupt balances, and must not deadlock.

## Options
1. Optimistic concurrency only (retry on conflict). Retry storms under contention; still needs a sequence.
2. SERIALIZABLE isolation for every write. Correct but needs retry loops for serialization failures everywhere.
3. Advisory locks. Works, but invisible to tooling and easy to leak.
4. **Explicit row locks at READ COMMITTED with a fixed lock order** (chosen).

## Decision
All money writes run at READ COMMITTED and acquire locks in this order, always:
1. Idempotency insert `(user_id, key)`. A duplicate blocks on the unique index until the first transaction finishes, then resolves to replay or 422. It never waits on a lock that a transaction holding a *later* lock also wants.
2. The group's `group_sequences` row (via the allocating `UPDATE`). This is the group lock; it serializes writers per group.
3. `balances` rows for affected users via `SELECT ... FOR UPDATE ORDER BY user_id` (ascending), then update.
Any new write path must follow the same order. Locks are held to commit; transactions are short and contain no network calls (the Razorpay call happens outside the transaction).

## Consequences
- Good: deadlock-free by construction (a total order on lock acquisition); simple to reason about; the same lock gives the changes-feed guarantee (ADR-004).
- Cost: per-group write throughput is bounded by one transaction at a time (tens to hundreds per second per group, far beyond realistic need).
- Test (Phase 2): N parallel writes (including multi-payer expenses with different user orderings) to one group; assert exact totals and zero deadlock errors (SQLSTATE 40P01).

## Amendment (Phase 1 design): the full lock hierarchy

Phase 1 adds membership writes, so the order is extended. Always acquire in this order, never the reverse:

| Level | Lock | Used by |
|---|---|---|
| A (auth domain; never held together with B to F) | `refresh_token_families` row(s) in ascending `id`, then token rows | refresh, logout, logout-all |
| B | idempotency insert `(user_id, key)` | money endpoints (Phase 2+) |
| C | `group_sequences` row (the **group lock**) | create group, every membership change, invite accept, archive (lock without incrementing), every Phase 2+ writer |
| D | `group_members` rows in ascending `user_id` | role change, remove, leave, accept |
| E | `balances` rows in ascending `user_id` | Phase 2+ |
| F (leaf) | `group_invites` row via the guarded `UPDATE` | accept, revoke |

Rules: take the lock at level C first, then *allocate* a sequence value only if something actually changed (so no-op requests leave no gaps). Invite revoke holds only level F and waits on nothing else. See `design/phase-1-lld.md` section 7.
