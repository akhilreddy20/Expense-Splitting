# SplitLedger data model

Two stores, one rule: **if data needs a join, a constraint or a transaction it lives in PostgreSQL; if it is an append-only, flexible-shape timeline it lives in MongoDB.** MongoDB is never the source of truth for money. If MongoDB were wiped, every balance and ledger line would still be exactly right; only the feed, comments and audit trail would be lost (the feed is rebuildable from outbox history while it is retained).

Source of truth for the SQL are the migrations in `apps/api/src/db/postgres/migrations`. They are applied to a real PostgreSQL 16 and attacked by the 33 cases of `apps/api/scripts/invariants.sql` on every test run. The Drizzle file `schema.ts` is the typed mirror.

Conventions used everywhere:

- **Money** is `BIGINT` minor units (paise) plus a 3-letter currency. Floats never touch money. Per-expense cap: 10^11 paise (INR 1 billion), enforced by a `CHECK`. Wire format is a decimal string (ADR-007).
- **Ledger sign convention:** `amount_minor > 0` means the group owes that user (creditor); `< 0` means that user owes the group (debtor). A user's balance is the sum of their entries.
- **IDs** are UUIDs (`gen_random_uuid()`), so clients can mint ids offline (`expense_key`, `client_op_id`) and ids are not guessable counters.
- **Never hard-delete** users, groups or financial rows. History must keep resolving. We use `disabled_at`, `archived_at`, `left_at`.

---

## 1. PostgreSQL

Every table has row level security enabled with no policies (migration 0002, ADR-013): only the owning role, which the API connects as, can read or write. A migration that adds a table must enable it too.

### 1.1 Entity-relationship diagram

```mermaid
erDiagram
  users ||--o{ refresh_token_families : "owns sessions"
  refresh_token_families ||--o{ refresh_tokens : "rotates"
  users ||--o{ group_members : "belongs to"
  groups ||--o{ group_members : "has"
  groups ||--o{ group_invites : "issues"
  groups ||--|| group_sequences : "has one counter"
  groups ||--o{ group_changes : "changes feed"
  groups ||--o{ expenses : "contains"
  expenses ||--o{ expense_payers : "paid by"
  expenses ||--o{ expense_splits : "split among"
  expenses ||--o| expenses : "supersedes"
  groups ||--o{ settlements : "settles"
  groups ||--o{ ledger_transactions : "books"
  expenses ||--o{ ledger_transactions : "produces"
  settlements ||--o| ledger_transactions : "produces"
  ledger_transactions ||--|{ ledger_entries : "has entries"
  ledger_transactions ||--o| ledger_transactions : "reverses"
  group_members ||--o{ ledger_entries : "affects"
  group_members ||--o| balances : "projected into"
  settlements ||--o{ webhook_events : "driven by"
  users ||--o{ idempotency_keys : "owns"
  users ||--o{ devices : "registers"
  users ||--o{ notification_preferences : "sets"
  users ||--o{ notification_deliveries : "receives"
  outbox }o--o| groups : "event about"
```

**Caption.** Everything hangs off `users` and `groups`; money lives in the chain `expenses -> ledger_transactions -> ledger_entries`, and `balances` is only a projection of the entries. Start your narration at the group, then follow one expense down to its ledger entries, and say out loud that `balances` can be deleted and rebuilt. Point at `outbox` last: it has no foreign keys to business rows on purpose, because it is a message queue that happens to live in the same transaction.

### 1.2 Tables

Format per table: purpose, columns (and why they exist), constraints, indexes (and the query each serves), invariants.

#### `users`
Purpose: login identities. Never hard-deleted.

- `id uuid` PK. `email text` normalized (lowercase, trimmed) so uniqueness is case-insensitive without an extension. `password_hash text` argon2id output (includes salt and parameters). `display_name text` shown to other members. `created_at`, `updated_at`. `disabled_at` soft-disable (blocks login, keeps history).
- Constraints: `UNIQUE(email)`, `CHECK(email = lower(email) AND email = btrim(email))`, display name 1-80 chars.
- Indexes: the unique constraint serves `WHERE email = $1` (login).
- Invariants: no two accounts share an email; the DB itself rejects non-normalized emails, so a buggy client path cannot create a duplicate-by-case account.

#### `refresh_token_families`
Purpose: one row per login session (device). Rotation chain = family. Revoking the family kills every token in it (reuse detection, logout).

- `id`, `user_id`, `device_label` (human text for a "your sessions" list), `created_at`, `last_used_at`, `revoked_at`, `revoked_reason` (`logout | logout_all | reuse_detected | expired | password_changed`).
- Constraints: `revoked_at` and `revoked_reason` are both null or both set.
- Index `rtf_user_live_idx (user_id) WHERE revoked_at IS NULL` serves logout-all (`UPDATE ... WHERE user_id=$1 AND revoked_at IS NULL`) and the sessions list.
- Invariant: a revoked family stays revoked, with its original time and reason (trigger `rtf_revocation_final`, migration 0001).

#### `refresh_tokens`
Purpose: every refresh token ever issued in a family, stored **hashed**. Kept after use so reuse can be detected.

- `id`, `family_id`, `token_hash bytea(32)` sha256 of the opaque random token (a DB leak does not leak usable tokens), `parent_id` (token this one was rotated from, gives an audit chain), `issued_at`, `expires_at`, `used_at` (set once, on rotation).
- Constraints: `UNIQUE(token_hash)`; hash length 32; `expires_at > issued_at`.
- Indexes: `UNIQUE(token_hash)` serves refresh lookup. `UNIQUE (family_id) WHERE used_at IS NULL` **enforces exactly one live token per family**. `refresh_tokens_parent_unique` allows at most one child per token. `refresh_tokens_expires_idx` and `refresh_tokens_used_idx` serve the purge script.
- Trigger `refresh_tokens_guard`: only `used_at` may change, once. `parent_id` is `ON DELETE SET NULL` so the purge can delete old parents.
- Invariant: presenting a token whose `used_at` is already set is reuse; the whole family is revoked in the same transaction as the audit outbox row.

#### `groups`
Purpose: an expense-sharing group. One currency per group (no FX in scope).

- `id`, `name` (1-100), `currency char(3)` (ISO, `CHECK ~ '^[A-Z]{3}$'`), `created_by`, `created_at`, `archived_at`.
- `currency` and `created_by` are immutable (trigger `groups_immutable_core`, migration 0001).
- A trigger creates the group's `group_sequences` row on insert, so the sequence row can never be missing.

#### `group_members`
Purpose: membership and roles. **The only authority for "may this user touch this group"**, including for MongoDB-backed endpoints.

- PK `(group_id, user_id)`, `role` (`owner | member`), `joined_at`, `left_at` (soft leave: ledger entries keep pointing at the member row).
- Index `group_members_user_active_idx (user_id) WHERE left_at IS NULL` serves "list my groups" and the authorization lookup by user.
- Invariants: other tables use `(group_id, user_id)` as a **composite foreign key into this table**, so a ledger entry, balance or settlement for a non-member is physically impossible. "At least one active owner per group" is enforced in the service layer under the group lock, with the deferred constraint trigger `group_members_keep_owner` as the backstop (migration 0001). Rows are never deleted (trigger `group_members_no_delete`).

#### `group_invites`
Purpose: join codes/links.

- `id`, `group_id`, `code_hash bytea(32)` (code shown once, only `HMAC-SHA256(INVITE_CODE_PEPPER, code)` stored), `created_by`, `expires_at` (mandatory expiry), `max_uses`, `use_count`, `revoked_at`, `created_at`.
- Constraints: `UNIQUE(code_hash)` serves join-by-code lookup; `use_count <= max_uses`.
- Invariant: acceptance increments `use_count` with a guarded `UPDATE ... WHERE use_count < max_uses AND revoked_at IS NULL AND expires_at > now()`, so concurrent accepts cannot exceed `max_uses`.

#### `group_sequences`
Purpose: the per-group counter that makes the changes-feed cursor safe (ADR-004) and serializes writers (ADR-005).

- `group_id` PK, `last_seq bigint`. Every write transaction runs `UPDATE group_sequences SET last_seq = last_seq + 1 WHERE group_id = $1 RETURNING last_seq`. That row lock is held to commit, so sequence order equals commit order.

#### `group_changes`
Purpose: one row per client-visible change, giving mobile a cursor-paged pull feed.

- PK `(group_id, seq)`, `entity_type` (`expense | settlement | member`), `entity_id`, `op` (`create | update | delete`), `created_at`.
- The PK index **is** the feed index: `WHERE group_id=$1 AND seq > $cursor ORDER BY seq LIMIT $n`.
- Invariant: `seq` values for a group are gap-free in commit order (gaps only if a transaction rolls back after allocating, and rollbacks release the sequence update too since it is in the same transaction, so there are none).

#### `expenses`
Purpose: immutable expense **revisions**. Edit = new revision row; delete = a `delete` revision (tombstone). The only mutation ever allowed is setting `superseded_by_id` once (trigger-enforced).

- `id` (this revision), `group_id`, `expense_key` (logical expense id, client-generated, shared by all revisions: lets the app create then edit while offline without waiting for server ids), `version` (1, 2, 3...), `supersedes_id`, `superseded_by_id`, `revision_kind` (`create | edit | delete`), `description`, `category`, `currency`, `total_minor`, `split_type`, `expense_date`, `created_by`, `client_op_id` (idempotency/offline op id, for traceability and replay), `group_seq` (sequence value allocated in the same transaction), `first_seq` (the `group_seq` of revision 1, copied to every later revision: the stable place in the list, ADR-017), `created_at`.
- Constraints: `total_minor > 0 AND <= 10^11`; `UNIQUE(expense_key, version)`; `(version = 1) = (supersedes_id IS NULL)`; `(revision_kind='create') = (version=1)`; `UNIQUE(supersedes_id)` (linear history, no forks); `UNIQUE(created_by, client_op_id) WHERE client_op_id IS NOT NULL` (per author, like the idempotency key); `category` 1 to 40 characters; `first_seq = group_seq` exactly for version 1.
- Indexes: `expenses_history_keyset_idx (group_id, expense_date DESC, first_seq DESC) WHERE superseded_by_id IS NULL AND revision_kind <> 'delete'` serves the keyset-paginated history `WHERE group_id=$1 AND ... AND (expense_date, first_seq) < ($d, $s) ORDER BY expense_date DESC, first_seq DESC LIMIT $n`; the partial predicate keeps old revisions and tombstones out of the index entirely. `UNIQUE(expense_key, version)` serves "all revisions of one expense" and the optimistic `baseVersion` check.
- Invariants (all DB-enforced): amounts positive and capped; payers sum = total; splits sum = total (deferred triggers); delete revisions carry no payers/splits; a revision continues its predecessor (same group, key and `first_seq`, next version, not after a delete, pointer set); currency is the group's; everybody involved is or was a member; no UPDATE of anything except the write-once pointer; no DELETE.

#### `expense_payers`
Purpose: who actually paid, per revision (supports multiple payers).

- PK `(expense_id, user_id)`, `paid_minor > 0`. Index on `user_id` serves "what did this user pay" and FK checks.
- Invariant: `SUM(paid_minor) = expenses.total_minor` at commit; append-only.

#### `expense_splits`
Purpose: who owes what, per revision, after rounding.

- PK `(expense_id, user_id)`, `owed_minor >= 0` (the final share after largest-remainder), `input_value` (what the user typed: basis points for percentage, share count for shares; kept so the edit screen can re-render the original intent and so the engine can be re-verified).
- Invariant: `SUM(owed_minor) = total_minor` at commit; append-only.

#### `settlements`
Purpose: a payment from one member to another, with a state machine (Phase 6).

- `id`, `group_id`, `from_user_id` (debtor), `to_user_id` (creditor), `amount_minor`, `currency`, `method` (`razorpay | manual`), `status` (`created | pending | paid | recorded | failed`), `failure_reason`, `razorpay_order_id`, `razorpay_payment_id`, `requested_by`, `client_op_id`, `group_seq`, timestamps (`paid_at`, `recorded_at`).
- Constraints: composite FKs prove both parties are members; `from <> to`; amount positive and capped; Razorpay ids only on Razorpay settlements; `failed` requires a reason; `UNIQUE(razorpay_order_id)`, `UNIQUE(razorpay_payment_id)`.
- Trigger `settlements_transition_guard`: only `created->pending|failed`, `pending->paid|failed`, `paid->recorded`; `recorded` and `failed` are terminal; core fields (parties, amount, method) are immutable.
- Indexes: `(group_id, status, created_at DESC)` serves the group's settlement list; `(to_user_id, created_at DESC) WHERE status='pending'` serves the receiver's "confirm payment" inbox; the unique Razorpay columns serve webhook lookup by order id.

#### `ledger_transactions`
Purpose: header for one balanced set of ledger entries. Gives reversal links and uniqueness rules.

- `id`, `group_id`, `kind` (`expense | expense_reversal | settlement`), `expense_id`, `settlement_id`, `reverses_txn_id`, `group_seq`, `created_at`.
- Constraints: the references must match `kind` (settlement needs `settlement_id` only; expense needs `expense_id` only; reversal needs `expense_id` and `reverses_txn_id`); `UNIQUE(reverses_txn_id)` (**a transaction can be reversed at most once**); `UNIQUE(expense_id, kind)`; `UNIQUE(settlement_id)`; `UNIQUE(id, group_id)` (target of the composite FK from entries).
- Append-only trigger; deferred trigger requires at least one entry by commit.
- Deferred trigger `ledger_transactions_match` (0003): an `expense` transaction equals paid minus owed for every person, and a reversal is the exact opposite of the transaction it reverses. Sums to zero is not enough: swapped signs also sum to zero.

#### `ledger_entries`
Purpose: the source of truth for who owes what. Append-only signed minor units.

- `id bigint identity` (high volume, never exposed), `ledger_txn_id`, `group_id` (denormalized, proven consistent by the composite FK to the header), `user_id`, `amount_minor` (never 0), `currency`, `created_at`.
- FKs: `(ledger_txn_id, group_id) -> ledger_transactions(id, group_id)`; `(group_id, user_id) -> group_members`.
- Indexes: `ledger_entries_group_user_idx (group_id, user_id) INCLUDE (amount_minor)` serves balance derivation/reconciliation `SELECT user_id, SUM(amount_minor) ... WHERE group_id=$1 GROUP BY user_id` as an index-only scan; `ledger_entries_txn_idx (ledger_txn_id)` serves the zero-sum trigger and reversal generation.
- Invariants: **each transaction's entries sum to zero at commit** (deferred constraint trigger, ADR-006); no UPDATE/DELETE ever.

Worked example. Dinner INR 300.00 paid by A, split equally A/B/C (`total_minor = 30000`):

| entry | user | amount_minor | meaning |
|---|---|---|---|
| 1 | A | +30000 | A paid the bill (group owes A) |
| 2 | A | -10000 | A's own share |
| 3 | B | -10000 | B's share |
| 4 | C | -10000 | C's share |

Sum = 0. Net balances: A +20000, B -10000, C -10000. Editing the total to 200.00 writes a reversal transaction (`expense_reversal`, the exact negation, `reverses_txn_id` = the original) and a new `expense` transaction for the new revision, both in the same database transaction.

#### `balances`
Purpose: **derived projection** of the ledger for fast reads. Rebuildable. Never the source of truth (ADR-003).

- PK `(group_id, user_id)` with composite FK to `group_members`, `currency`, `balance_minor`, `updated_seq` (the `group_seq` of the last write that touched the row), `updated_at`.
- Deferred trigger: **all balances in a group sum to zero at commit**.
- Reconciliation: `SUM(ledger_entries.amount_minor) GROUP BY user_id` must equal `balances.balance_minor` for every member (tested from Phase 3).

#### `webhook_events`
Purpose: dedupe and audit of provider webhooks.

- `id`, `provider` (`razorpay`), `event_id` (provider's event id), `event_type`, `payload jsonb`, `settlement_id`, `received_at`, `processed_at`.
- `UNIQUE(provider, event_id)`: the dedupe. The insert happens in the **same transaction** as the settlement state change, so a duplicate is a no-op and a crash cannot leave "processed but not recorded" or the reverse.

#### `idempotency_keys`
Purpose: durable idempotency for money writes.

- PK `(user_id, key)` (the source of truth; Redis is only a fast path), `request_hash bytea(32)` (sha256 over method + path + canonical body and query; mismatch with same key = `422`), `method`, `path`, `response_status`, `response_body jsonb` (replayed), `created_at`, `expires_at`.
- Claimed first and answered last in the **same transaction** as the business write, so the key exists if and only if the effect committed. A deferred trigger refuses to commit a key without an answer (0003).
- Kept 7 days (ADR-016). Index `expires_at` serves the purge: `npm run idempotency:purge -w apps/api`.

#### `outbox`
Purpose: transactional outbox (ADR-002). A row is written in the same transaction as the business change.

- `id uuid` (also the BullMQ job id and the Mongo `eventId`), `group_id` (null for non-group events), `actor_id`, `aggregate_type`, `aggregate_id`, `event_type`, `schema_version`, `payload jsonb`, `created_at`, `published_at`, `attempts`, `last_error`.
- Indexes: `outbox_unpublished_idx (created_at, id) WHERE published_at IS NULL` serves the relay's `SELECT ... WHERE published_at IS NULL ORDER BY created_at, id LIMIT n FOR UPDATE SKIP LOCKED`; the partial index only holds the tiny backlog, so the hot query stays fast even with millions of published rows. `outbox_published_idx (published_at) WHERE published_at IS NOT NULL` serves the retention purge (published rows older than 7 days).
- No foreign keys on purpose: events outlive and are independent of their aggregates.

#### `devices`
Purpose: FCM tokens per user. `fcm_token UNIQUE` (a token belongs to one user; re-registering moves it), `platform` (`android | ios`), `app_version`, `last_seen_at`. Index `(user_id)` serves "all devices for this user". Invalid tokens (FCM `UNREGISTERED`) are deleted by the notifier.

#### `notification_preferences`
Purpose: per-user, per-category push opt-in. PK `(user_id, category)` with category in `expense | settlement | reminder`, `push_enabled` (default true when no row exists). Mute-per-group is explicitly out of scope for v1.

#### `notification_deliveries`
Purpose: idempotency record for the notifier. PK `(outbox_id, user_id)`. The consumer inserts `claimed`, sends, then marks `sent`; redelivery finds the row and skips (or retries when still `claimed` after a crash, accepting a rare duplicate push which the device collapses by tag; see architecture flow c). No FK to `outbox` because outbox rows are purged; this row outlives them.

### 1.3 Invariant catalog (what the database defends by itself)

| Invariant | Mechanism | Proven by |
|---|---|---|
| Money amounts positive, capped, integer | `CHECK` + `BIGINT` | invariants.sql case 6 |
| Each ledger transaction sums to zero | deferred constraint trigger | case 3 |
| Ledger transaction is never empty | deferred constraint trigger | case 4 |
| Ledger/expense payers/splits are append-only | `BEFORE UPDATE OR DELETE` trigger | cases 5, 11 |
| A transaction is reversed at most once | `UNIQUE(reverses_txn_id)` | case 8 |
| Payers and splits each sum to the expense total | deferred constraint trigger | case 7 |
| Group balances sum to zero | deferred constraint trigger | case 9 |
| Only group members appear in ledger/balances/settlements | composite FK to `group_members` | case 10 |
| Expense revision history is linear and write-once | `UNIQUE(supersedes_id)` + update guard | case 12 |
| A revision continues its predecessor; pointers lead to the real successor; nothing follows a delete | deferred constraint trigger (0003) | cases 27, 28, 32 |
| An expense has the currency of its group, and only people who belong or belonged to it | deferred constraint trigger (0003) | cases 29, 30 |
| The ledger equals paid minus owed, and a reversal is the exact opposite | deferred constraint trigger (0003) | cases 26, 31 |
| No idempotency key without an answer | deferred constraint trigger (0003) | case 33 |
| Settlement transitions are legal | `BEFORE UPDATE` trigger | case 13 |
| One live refresh token per family | partial unique index | case 14 |
| BIGINT exact beyond 2^53 | `BIGINT` + string/bigint handling | case 15, smoke script |

Deliberately **not** in SQL (application logic, covered by the reconciliation test and property tests): that `balances` equals the ledger sum, and the split rounding itself.

Known cost: the zero-sum trigger fires per inserted entry (each firing sums its transaction's few rows), so cost is O(k^2) for k entries per transaction. With k around 3-12 this is negligible; a statement-level transition-table trigger is the optimization if k grows (noted in ADR-006).

---

## 2. MongoDB

Mongo holds three collections. Authorization for every read is decided from PostgreSQL membership first; Mongo documents carry `groupId` but never decide who may read them. Every document refers to PostgreSQL rows by UUID string. Zod schemas: `apps/api/src/db/mongo/schemas.ts`. Indexes: `apps/api/src/db/mongo/collections.ts` (`ensureMongoIndexes`).

### 2.1 `activity_events`

Purpose: the group activity feed. One document per business event. **Written only by the activity projector** (an outbox consumer), never from a request path.

| Field | Type | Why it exists |
|---|---|---|
| `_id` | ObjectId | tiebreaker in the cursor `(createdAt, _id)` |
| `eventId` | string (uuid) | = `outbox.id`. **Unique index.** Makes projection idempotent |
| `groupId` | string (uuid) | which group's feed; also the first key of the feed index |
| `actorId` | string or null | who did it (names are resolved from PostgreSQL at read time, so renames apply) |
| `type` | string | one of `EVENT_TYPES` (`expense.created`, `member.joined`, ...) |
| `payload` | object | flexible per-type snapshot of what the user saw (amount, description, participants) |
| `schemaVersion` | int | lets old documents be read after payload shapes evolve |
| `createdAt` | Date | business time (`outbox.created_at`); the feed sorts by it |
| `projectedAt` | Date | when the projector wrote it; `projectedAt - createdAt` = pipeline lag |

Indexes:

- `{ eventId: 1 }` **unique** (`uq_eventId`): serves the projector upsert `updateOne({eventId}, {$setOnInsert: doc}, {upsert: true})`.
- `{ groupId: 1, createdAt: -1, _id: -1 }` (`feed_by_group`): serves `find({groupId, $or:[{createdAt:{$lt:c}}, {createdAt:c, _id:{$lt:i}}]}).sort({createdAt:-1,_id:-1}).limit(n)`. Equality key first, then sort keys in sort order, so no in-memory sort and the scan stops after `n` entries.

Invariants: unique `eventId` means N deliveries of one event yield exactly one document. Feed ordering caveat (honest): events are sorted by business time but projected slightly later and possibly out of order, so a late-projected older event can appear after a client has already paged past its position. The feed is for humans, not for sync; the money-correct sync path is the PostgreSQL `group_changes` feed.

### 2.2 `comments`

Purpose: threaded comments under an expense. Written from the request path, **Mongo-only** (the request writes no PostgreSQL rows, so rule 12 holds). Consequence stated openly: comments do not produce activity events or push in v1 (that would need an outbox row, hence a PostgreSQL write, hence a dual write).

| Field | Type | Why |
|---|---|---|
| `_id` | ObjectId | comment id, pagination tiebreaker |
| `groupId` | string | authorization context; first index key |
| `expenseKey` | string | the **logical** expense id, so comments survive edits (new revisions) |
| `parentId` | string or null | reply threading (one level of nesting enforced in the service) |
| `authorId` | string | who wrote it (membership checked in PostgreSQL) |
| `body` | string, 1-2000 | text |
| `createdAt`, `editedAt`, `deletedAt` | Date / null | soft delete keeps thread shape; body is blanked at read time |

Index: `{ groupId: 1, expenseKey: 1, createdAt: 1, _id: 1 }` (`thread_by_expense`) serves `find({groupId, expenseKey}).sort({createdAt:1,_id:1})` with keyset paging.

Authorization sequence: authenticate -> PostgreSQL `group_members` check (404 if not a member, no existence leak) -> verify the expense belongs to the group (PostgreSQL) -> read/write Mongo.

### 2.3 `audit_logs`

Purpose: security and money-relevant trail (login, token reuse detected, membership changes, settlement transitions). **Written only by the audit projector.**

| Field | Type | Why |
|---|---|---|
| `eventId` | string | = `outbox.id`, unique, idempotent projection |
| `action` | string | the event type |
| `actorId`, `groupId` | string or null | who / where |
| `ip`, `userAgent`, `requestId` | string or null | forensics and correlation with logs (captured at request time, carried in the outbox payload `meta`) |
| `summary.before/after` | objects | redacted state summaries; **never** passwords, tokens or hashes |
| `createdAt` | **BSON Date** | required type for the TTL index |

Indexes: `{eventId:1}` unique; `{createdAt:1}` with `expireAfterSeconds = 180 days` (TTL, `ttl_createdAt`); `{actorId:1, createdAt:-1}` (investigate one actor); `{groupId:1, createdAt:-1}` partial on string `groupId` (group audit trail).

TTL policy: **180 days**. Security investigations happen within weeks; the permanent financial record is the PostgreSQL ledger, so this collection is a convenience trail, not the legal record. Revisit if compliance requires longer. Note: the TTL monitor deletes on a 60-second cycle, so expiry is approximate by up to a minute.

### 2.4 Event routing (who consumes which event)

Defined in code as `EVENT_ROUTING` in `packages/shared/src/events.ts`.

| Event | activity feed | audit log | push |
|---|---|---|---|
| `group.created` | yes | no | no |
| `member.joined`, `member.left`, `member.role_changed` | yes | yes | no |
| `expense.created`, `expense.edited`, `expense.deleted` | yes | no | yes |
| `settlement.requested`, `settlement.paid`, `settlement.recorded` | yes | yes | yes |
| `settlement.failed` | yes | yes | no |
| `auth.login`, `auth.logout_all`, `auth.refresh_reuse_detected` | no | yes | no |

### 2.5 What if Mongo is down or wiped?

Down: reads of feed/comments fail with `503`; **money paths are unaffected** (they never touch Mongo); the outbox keeps accumulating and the projector catches up on recovery. Wiped: balances and ledger are untouched; feed and audit are rebuilt by replaying retained outbox rows (retention 7 days by default, so older history is lost, which is the explicit price of the cheaper store; extend outbox retention or archive it if a full rebuild is required).
