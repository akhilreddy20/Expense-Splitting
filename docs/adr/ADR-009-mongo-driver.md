# ADR-009: Native MongoDB driver + Zod, not Mongoose

## Context
Three collections, small and append-only, with discriminated per-event payloads. We already validate every boundary with Zod.

## Decision
Use the official `mongodb` driver with typed collections and Zod schemas (shared where the shape is shared). Mongoose's schema/middleware layer would duplicate Zod, hide query behavior behind abstractions (hurting the "explain the query plan" goal), and add little for append-only documents.

## Consequences
- Good: one validation system; queries and indexes are explicit; easy to read `explain("executionStats")` output against the code.
- Cost: no automatic casting or population (we do not need them); we write `ensureMongoIndexes` ourselves (it is idempotent and runs at boot).
