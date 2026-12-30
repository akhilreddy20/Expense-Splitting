# ADR-016: Idempotency keys live in PostgreSQL, from Phase 2

**Status:** Accepted (Phase 2, decision D1)

## Context

A phone that gets no answer must repeat the request, and an expense must still be recorded once. The Phase 1 documents placed idempotency in Phase 5, together with the offline queue. But the app writes money from Phase 2 on.

## Options

1. Wait for Phase 5. Duplicates are possible until then.
2. Redis with an expiry. Fast, but it can forget (eviction, restart), and it cannot commit together with the expense.
3. **A row in PostgreSQL, in the same transaction as the expense** (chosen). Redis may later answer repeats faster; it never decides.

## Decision

- The three expense writes require `Idempotency-Key`, a UUID created by the app for one exact content.
- First statement: insert the key. On conflict, read the stored row: other request hash is `422`, same hash returns the stored answer. Last statement: store the answer. A deferred check refuses to commit a key without one.
- Refusals (4xx) roll back and are not remembered.
- Keys are kept 7 days and purged by a script. After that, the expense itself still carries the operation id (unique per author) and prevents a second copy.

Tried in PostgreSQL 16: a second insert waits for the first transaction, then sees its answer if it committed, and proceeds if it rolled back.

## Consequences

- One more row and two more statements per write.
- The offline queue of Phase 5 gets a server that is already safe to repeat.
- The answer is stored as `jsonb`: equal in content, not necessarily in key order.
