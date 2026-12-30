# API surface (design only, no implementation)

Base path `/v1`. JSON everywhere. Minor-unit amounts are decimal strings. Every error uses one shape (see `design/overall-lld.md` section 3). Exact request/response Zod schemas are written per phase in the LLD (Gate A) before any route is coded.

**Columns.** *Auth*: `none` = public; `JWT` = valid access token. *Group-authz*: membership in `group_members` (active) is checked by one central middleware; non-members get `404`. *Idem*: `Idempotency-Key` header required (`422` on same key with a different payload). *Rate tier*: `auth` 10/min/IP (login, register, accept invite) plus, for login, failed-attempt counters of 10/hour per email+IP and 100/hour per email; `refresh` 60/min/IP; `write` 60/min/user; `read` 300/min/user; `hook` signature-gated, generous. *PG/Mongo*: stores touched.

| Phase | Method | Path | Auth | Idem | Group-authz | Tier | Reads | Writes |
|---|---|---|---|---|---|---|---|---|
| 1 | POST | `/auth/register` | none | no | no | auth | PG users | PG users, family, token, outbox |
| 1 | POST | `/auth/login` | none | no | no | auth | PG users | PG family, token, outbox |
| 1 | POST | `/auth/refresh` | refresh token | no | no | refresh | PG tokens | PG tokens, family, outbox (on reuse) |
| 1 | POST | `/auth/logout` | JWT | no | no | write | PG | PG family |
| 1 | POST | `/auth/logout-all` | JWT | no | no | write | PG | PG families, outbox |
| 1 | GET | `/me` | JWT | no | no | read | PG users | none |
| 1 | POST | `/groups` | JWT | no | no | write | none | PG group, member, sequence (trigger), outbox |
| 1 | GET | `/groups` | JWT | no | no | read | PG members, groups | none |
| 1 | GET | `/groups/:groupId` | JWT | no | yes | read | PG | none |
| 1 | PATCH | `/groups/:groupId` | JWT (owner) | no | yes | write | PG | PG |
| 1 | DELETE | `/groups/:groupId` (archive) | JWT (owner) | no | yes | write | PG | PG `archived_at` |
| 1 | GET | `/groups/:groupId/members` | JWT | no | yes | read | PG | none |
| 1 | PATCH | `/groups/:groupId/members/:userId` (role) | JWT (owner) | no | yes | write | PG | PG, outbox |
| 1 | DELETE | `/groups/:groupId/members/:userId` (remove or leave) | JWT (owner, or self) | no | yes | write | PG | PG, outbox |
| 1 | POST | `/groups/:groupId/invites` | JWT (owner) | no | yes | write | PG | PG invites |
| 1 | GET | `/groups/:groupId/invites` (active only, never returns codes) | JWT (owner) | no | yes | read | PG invites | none |
| 1 | DELETE | `/groups/:groupId/invites/:inviteId` | JWT (owner) | no | yes | write | PG | PG invites |
| 1 | POST | `/invites/accept` `{code}` | JWT | no | no (user is not yet a member) | auth | PG invites | PG member, invite use_count, outbox |
| 2 | POST | `/groups/:groupId/expenses` | JWT | **yes** | yes | write | PG | PG expense, payers, splits, ledger, balances, changes, outbox, idem |
| 2 | PUT | `/groups/:groupId/expenses/:expenseKey` (edit, needs `baseVersion`) | JWT | **yes** | yes | write | PG | same as create plus reversal |
| 2 | DELETE | `/groups/:groupId/expenses/:expenseKey?baseVersion=n` | JWT | **yes** | yes | write | PG | tombstone revision, reversal, balances, changes, outbox, idem |
| 2 | GET | `/groups/:groupId/expenses?cursor&limit` (keyset) | JWT | no | yes | read | PG | none |
| 2 | GET | `/groups/:groupId/expenses/:expenseKey` (head + history) | JWT | no | yes | read | PG | none |
| 2 | GET | `/groups/:groupId/balances` | JWT | no | yes | read | PG balances (projection) | none |
| 3 | GET | `/groups/:groupId/balances/simplified` | JWT | no | yes | read | PG balances | none (pure function) |
| 4 | GET | `/groups/:groupId/feed?cursor&limit` | JWT | no | yes (PG first) | read | PG members, users; Mongo `activity_events` | none |
| 4 | GET | `/groups/:groupId/expenses/:expenseKey/comments?cursor` | JWT | no | yes (PG first) | read | PG; Mongo `comments` | none |
| 4 | POST | `/groups/:groupId/expenses/:expenseKey/comments` | JWT | no | yes | write | PG membership, expense | **Mongo only** |
| 4 | DELETE | `/groups/:groupId/comments/:commentId` (soft; author or owner) | JWT | no | yes | write | PG; Mongo | **Mongo only** |
| 5 | GET | `/groups/:groupId/changes?cursor&limit` | JWT | no | yes | read | PG `group_changes` | none |
| 5 | POST | `/groups/:groupId/sync/push` (batch of ops, each with `clientOpId`) | JWT | per op | yes | write | PG | as each op |
| 6 | POST | `/groups/:groupId/settlements` (razorpay or manual) | JWT | **yes** | yes | write | PG | PG settlement, outbox, idem; Razorpay create order |
| 6 | GET | `/groups/:groupId/settlements` | JWT | no | yes | read | PG | none |
| 6 | GET | `/groups/:groupId/settlements/:settlementId` | JWT | no | yes | read | PG | none |
| 6 | POST | `/groups/:groupId/settlements/:settlementId/confirm` (receiver, manual) | JWT | **yes** | yes | write | PG | PG state to recorded, ledger, balances, changes, outbox, idem |
| 6 | POST | `/groups/:groupId/settlements/:settlementId/reject` (receiver, manual) | JWT | **yes** | yes | write | PG | PG state to failed, outbox |
| 6 | POST | `/webhooks/razorpay` | HMAC signature over raw body | n/a (event-id dedupe) | no | hook | PG settlement | PG webhook_events, settlement, ledger, balances, changes, outbox |
| 6 | POST | `/devices` `{fcmToken, platform}` | JWT | no | no | write | none | PG devices (upsert by token) |
| 6 | DELETE | `/devices/:deviceId` | JWT | no | no | write | PG | PG devices |
| 6 | GET / PUT | `/me/notification-preferences` | JWT | no | no | read / write | PG | PG |
| 1 | GET | `/healthz` (liveness), `/readyz` (PG, Mongo, Redis reachable) | none | no | no | none | all (ping) | none |

## Notes

- **No admin HTTP surface.** Dead-letter replay, outbox replay and reconciliation are CLI scripts (`apps/api/scripts`), so there is no privileged endpoint to attack.
- **Mongo-only write:** comment endpoints write Mongo and no PostgreSQL rows, so they do not violate "never dual write". Trade-off: no feed event or push for comments in v1.
- **Settlement `reject`** is the manual flow's receiver decline. Whether `failed` is terminal for Razorpay payments that the user can retry is finalized in the Phase 6 design.
- **`POST /invites/accept` is rate-limited on the `auth` tier** (invite-code guessing); codes are high-entropy, hashed, expiring and use-limited.
- **404 vs 403.** Non-members get `404` on group routes to avoid leaking which group ids exist; role failures for members (non-owner doing owner things) get `403`.
- **Phase 1 design updates.** `POST /auth/logout` revokes the session identified by the access token's `sid` claim (no body). `GET /groups` returns at most 100 groups (archived ones flagged). Other members' emails are never returned, only display names. Exact contracts: `design/phase-1-lld.md` section 3.
- **Phase 2 design updates (proposed).** Plain balances move from Phase 3 to Phase 2. Delete needs `baseVersion`, so nobody deletes a version they have not seen. `Idempotency-Key` is a UUID and is enforced from Phase 2 (ADR-016). Archiving a group with open balances is refused. Exact contracts: `design/phase-2-lld.md` section 3.
