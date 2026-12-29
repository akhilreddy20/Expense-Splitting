# ADR-012: Group authorization model and the "always an owner" invariant

## Context
Every group-scoped route, including MongoDB-backed ones later, must be denied to non-members, and ids must not be probeable. Role changes must never leave a group ownerless, even under races.

## Options
Authorization source: JWT claims listing groups; a Redis-cached membership set; **a PostgreSQL lookup per request** (chosen).
Non-member response: 403; **404** (chosen).
Owner invariant: application check only; **application check plus a deferred constraint trigger** (chosen).

## Decision
- One middleware, `requireGroupMember({ roles?, allowArchived? })`, runs a single indexed join of `group_members` and `groups`. No row: `404 NOT_FOUND`. Row but wrong role: `403 FORBIDDEN_ROLE`. Archived group with a write method: `409 GROUP_ARCHIVED`.
- Routes are declared as data (`RouteDef`) and a meta-test fails if any route containing `:groupId` lacks group authorization, so a new route cannot silently skip it.
- A deferred constraint trigger refuses to commit any state where a group has no active owner. Services return the friendly `LAST_OWNER` first; the trigger is the race-proof backstop.
- Membership rows are never deleted (`left_at` flag; delete is blocked by trigger), so ledger history keeps resolving. Rejoining reactivates the same row.
- Other members' emails are never exposed; only display names.
- Invite codes: 60-bit random, stored as HMAC-SHA256 with a server pepper (`INVITE_CODE_PEPPER`), expiring, use-limited, owner-created, and every failure reason returns one identical 404.

## Consequences
- Good: removal takes effect on the next request; no invalidation logic; ids are not probeable; the invariant holds under concurrency.
- Cost: one primary-key read per group request (about 0.2 ms; a short-TTL cache with invalidation is the 100x answer); an HMAC pepper is one more secret to manage and rotating it invalidates outstanding invites (acceptable, they expire in at most 30 days).
