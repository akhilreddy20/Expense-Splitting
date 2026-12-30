# ADR-017: Stable expense order, and guards for the revision chain

**Status:** Accepted (Phase 2). Amends the index of ADR-010.

## Context

Two gaps in the Phase 0 schema, both reproduced while designing Phase 2:

1. The list was ordered by date and then by the revision's random id. Six expenses added on one day came back as 3, 1, 6, 5, 2, 4, and every edit creates a new id, so the item would jump.
2. Nothing tied revisions together. Saving revision 2 without setting the pointer on revision 1 was accepted, and the expense then existed twice.

## Decision

- Column `first_seq`: the group sequence number of revision 1, copied to every later revision. The list is ordered by `expense_date DESC, first_seq DESC`, and the partial index follows.
- A deferred trigger checks at commit that each revision continues its predecessor (same group, key and `first_seq`, next version, not after a delete, pointer set), that pointers lead to the real successor, that the currency is the group's, and that everybody involved belongs or belonged to the group.

## Alternatives

- Time-ordered ids (UUIDv7): fixes the order of new expenses, but an edit still moves the item.
- `created_at` of revision 1: ties are possible, and it needs the same extra column.
- Checks only in the service: that is where the mistakes would be made.

## Consequences

- `0003` fails on a database that already contains expenses. None does.
- Changing an expense's date moves it in the list, as people expect.
