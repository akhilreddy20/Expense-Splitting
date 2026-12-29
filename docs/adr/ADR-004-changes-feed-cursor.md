# ADR-004: Safe changes-feed cursor (why a naive bigserial is unsafe)

## Context
Mobile clients pull "everything that changed since cursor X". If the cursor is a `bigserial`/identity column, the order in which ids are *allocated* differs from the order in which transactions *commit*. Transaction A takes id 5, B takes id 6, B commits first; a client reads `id > 4`, sees 6, advances its cursor to 6; A then commits id 5 and the client **never receives it**. For a money app that is silent data loss.

## Options
1. `bigserial` + `id > cursor`. Unsafe as above.
2. Timestamps. Unsafe (clock skew, same-millisecond ties, same commit-order problem).
3. `txid_current()` / `pg_snapshot_xmin` visibility tricks. Correct but intricate and easy to misuse.
4. **Per-group sequence allocated under a row lock** (chosen).

## Decision
Every write transaction on a group executes `UPDATE group_sequences SET last_seq = last_seq + 1 WHERE group_id = $1 RETURNING last_seq`. The row lock is held until commit, so transaction B cannot allocate 6 until A has committed 5: **sequence order equals commit order within a group**. Each client-visible change inserts a `group_changes(group_id, seq, ...)` row. Clients pull `WHERE group_id = $1 AND seq > $cursor ORDER BY seq LIMIT $n`; the cursor is the last seq received (opaque, base64 in the API).

## Consequences
- Good: provably gap-free in commit order per group; a plain primary-key range scan; no snapshot tricks.
- Cost: writers to the **same group** serialize (fine: groups have tens of members and a handful of writes per minute; see ADR-005). Cursors are per group, so a "global" feed means one cursor per group.
- Test (Phase 5): force out-of-order commit attempts; assert the feed never skips a row.
