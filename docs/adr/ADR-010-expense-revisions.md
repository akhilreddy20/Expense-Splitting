# ADR-010: Append-only expense revisions with a write-once supersession pointer

## Context
Expenses must be editable and deletable without losing history, and listing "current expenses" must be fast.

## Options
1. Mutable rows with an audit table. Simple; history is a second-class citizen.
2. Pure append-only; find the head by `NOT EXISTS (successor)`. Pure, but the current-expense list needs an anti-join on every page.
3. **Append-only rows plus one write-once column `superseded_by_id`** (chosen).

## Decision
Edit inserts revision N+1 (`supersedes_id` = N) and sets `superseded_by_id` on N exactly once; delete inserts a `delete` revision (tombstone) and a ledger reversal. A trigger rejects every other UPDATE and every DELETE, and rejects re-pointing the pointer. The history index is partial (`superseded_by_id IS NULL AND revision_kind <> 'delete'`) so listing current expenses is a clean index range scan. `expense_key` (client-generated) is the stable logical id across revisions; `baseVersion` in an edit is checked against the head under the group lock (mismatch returns 409 with the server version).

## Consequences
- Good: full history, cheap current-list queries, ledger links per revision.
- Cost: "append-only" has one carefully guarded exception; every consumer must filter by head or use the partial index; comments reference `expense_key`, not the revision id.
