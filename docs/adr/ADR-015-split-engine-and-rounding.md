# ADR-015: One split engine, largest remainder, fair ties

**Status:** Accepted (Phase 2, decision D3)

## Context

100.00 cannot be divided by three. Some rule must decide who pays the odd paisa, the shares must always add up to the total, and the app's preview must show exactly what the server will store.

## Options

1. Round every share. Simple, but the sum drifts from the total.
2. Give the whole difference to one person. Adds up, but that person can be almost `n` paise worse off.
3. **Largest remainder** in integer arithmetic (chosen): round down, then give one unit each to the largest remainders.

For equal remainders (every equal split has them): order by user id, by input order, or **by a hash of expense and user** (chosen).

## Decision

`packages/shared` holds one pure function used by the server and the app. Weights are integers (1, basis points, or share counts), amounts are `bigint`. Ties are ordered by a 32-bit hash of `expenseKey:userId` (FNV-1a plus the MurmurHash3 finalizer), then by user id.

Tried with 200,000 random splits: every total exact, no share a full unit off, independent of input order. On 3,000 bills of 100.00 between three people, ordering by user id gave the odd paisa to the same person every time.

**Corrected in Gate B.** The design used plain FNV-1a. A test with similar user ids showed one of three people getting the odd paisa 50% of the time, because FNV barely mixes the last characters. With the finalizer the shares are 33 to 34% for three people and 20% for five, for similar and for random ids (30,000 bills each).

## Consequences

- The result depends on the expense key, so the key must exist before the preview. It does: the app creates it.
- Two identical bills can put the odd paisa on different people. That is intended, and needs one sentence of explanation.
- Stored shares are never recalculated. If this function ever changes, old expenses keep their numbers.
