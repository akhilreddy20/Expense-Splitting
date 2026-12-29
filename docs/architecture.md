# SplitLedger architecture

> This file is the diagram-and-flow half of the system-level HLD. The formal checklist half (requirements, capacity math, failure matrix, security model, scaling roadmap, deployment, narratives) is [`design/overall-hld.md`](design/overall-hld.md). The two are kept in sync; each links to the other. Data model: [`schema.md`](schema.md). Decisions: [`adr/`](adr/). Endpoints: [`api-surface.md`](api-surface.md).

SplitLedger is a Splitwise-style expense-sharing mobile app. People create groups, add expenses split in several ways (equal, exact, percentage, shares; multiple payers), see who owes whom, simplify debts, and settle up (Razorpay or manual). It works offline and syncs later. The design goal is **money correctness first** (integer minor units, append-only ledger, database-enforced invariants), and **consistency across two datastores without dual writes** (transactional outbox).

## 1. Component diagram

```mermaid
flowchart LR
  subgraph Client["Mobile (React Native, Android first)"]
    UI["Screens + TanStack Query cache"]
    Q["Offline operation queue (SQLite)"]
    KC["Keychain/Keystore (tokens)"]
  end

  subgraph Backend["Backend (Node.js + TypeScript)"]
    API["Express API: auth, groups, expenses, balances, settlements, sync, feed, comments"]
    subgraph Workers["BullMQ workers (same codebase)"]
      REL["Outbox relay"]
      PROJ["Activity + audit projector"]
      NOTI["Notifier"]
      REM["Reminder scheduler"]
    end
  end

  subgraph Stores["Data stores"]
    PG[("PostgreSQL 16\nsystem of record:\nusers, groups, expenses,\nledger, balances, settlements,\nidempotency, OUTBOX")]
    MG[("MongoDB 7\nactivity_events,\ncomments, audit_logs")]
    RD[("Redis 7\nrate limits, idempotency\nfast path, BullMQ queues")]
  end

  FCM["Firebase Cloud Messaging"]
  RZP["Razorpay (test mode)"]
  GHA["GitHub Actions CI"]

  UI --> API
  Q --> API
  KC -.-> UI
  API -->|"SQL transactions (business change + outbox row)"| PG
  API -->|"rate limit, idem fast path"| RD
  API -->|"reads: feed, comments (authz from PG first)"| MG
  API -->|"create order"| RZP
  RZP -->|"signed webhook"| API
  REL -->|"SELECT FOR UPDATE SKIP LOCKED"| PG
  REL -->|"enqueue, jobId = outbox id"| RD
  RD --> PROJ
  RD --> NOTI
  RD --> REM
  PROJ -->|"idempotent upsert by eventId"| MG
  NOTI -->|"delivery record, device tokens"| PG
  NOTI --> FCM
  FCM -.->|push| UI
  GHA -.->|"lint, typecheck, test, build"| Backend
```

**Caption.** The API is the only thing the phone talks to, and it writes **only to PostgreSQL** on the money path: the business change and an outbox row commit together in one transaction. Workers read that outbox, push events through Redis queues, and fan out to MongoDB (feed, audit) and FCM (push), so the two datastores are never written in the same request. When you narrate it, trace one arrow: phone, API, PostgreSQL transaction, outbox, relay, queue, projector, MongoDB, and say "that gap is where at-least-once delivery and idempotent consumers live".

### 1.1 Component responsibilities (one job each)

| Component | Single responsibility | Talks to | Why it exists |
|---|---|---|---|
| Mobile app | Present data, capture intent, keep working offline | API only | Phone is untrusted; all rules re-checked server-side |
| Offline queue (SQLite) | Persist ordered pending operations with `clientOpId` | local only | Atomic multi-row writes and ordering survive app kill |
| API (Express) | Authenticate, authorize, validate, run business transactions, write outbox | PG, Redis, Mongo (reads), Razorpay | Single trusted boundary |
| PostgreSQL | System of record for money and relations; defend invariants | API, relay, notifier | Transactions, constraints, row locks |
| MongoDB | Append-only timeline data: feed, comments, audit | API (reads/comments), projector | Flexible shapes, cheap fan-out reads, TTL |
| Redis | Counters and queues; never the only copy of anything | API, workers | Speed. Idempotency and outbox truth live in PG |
| Outbox relay | Move committed outbox rows into the queue | PG, Redis | Turns a PG commit into a reliable event |
| Projector | Idempotently write feed + audit docs to Mongo | Redis, Mongo | Keeps Mongo off the request path |
| Notifier | Decide recipients, honor preferences, send FCM, prune bad tokens | Redis, PG, FCM | Push is a side effect, not part of the transaction |
| Reminder scheduler | Enqueue settle-up reminders by schedule key | Redis, PG | Reminders dedupe by key |
| Razorpay | Take payment | API (both directions) | Webhook, not client callback, is the truth |
| GitHub Actions | Gate every PR | all (service containers) | Lint, typecheck, test, build |

### 1.2 Data ownership

| Store | Owns |
|---|---|
| **PostgreSQL** | users, refresh-token families, groups, members and roles, invites, expenses (immutable revisions), payers, splits, ledger entries, balances projection, settlements, webhook events, idempotency keys, devices, notification preferences, notification deliveries, **outbox**, per-group change sequence and changes feed |
| **MongoDB** | `activity_events`, `audit_logs`, `comments` |
| **Redis** | rate-limit counters, idempotency fast path, BullMQ queues |

Authorization is **always** decided from PostgreSQL membership, including for Mongo-backed endpoints. If MongoDB were wiped, balances and ledgers stay exactly correct.

### 1.3 Where the outbox sits

Inside PostgreSQL, in the same transaction as the business change. It is the only bridge between the stores. Rule: **no request path writes to PostgreSQL and MongoDB**. (Comments are the one Mongo-writing endpoint; it writes Mongo only and no PostgreSQL rows.)

---

## 2. Key flows

### 2a. Login and refresh-token rotation with reuse detection

```mermaid
sequenceDiagram
  autonumber
  participant App as Mobile app
  participant API
  participant PG as PostgreSQL
  participant OB as outbox (in PG)

  Note over App,API: Login
  App->>API: POST /auth/login {email, password}
  API->>PG: SELECT user by email
  API->>API: argon2id verify
  API->>PG: BEGIN: INSERT family, INSERT refresh_token (sha256 hash), INSERT outbox auth.login
  PG-->>API: COMMIT
  API-->>App: access JWT (15 min) + opaque refresh token

  Note over App,API: Refresh (normal)
  App->>API: POST /auth/refresh {refreshToken}
  API->>PG: BEGIN, SELECT token by sha256(token) FOR UPDATE
  alt token unused, not expired, family live
    API->>PG: UPDATE used_at = now(), INSERT new token (parent = old), COMMIT
    API-->>App: new access + new refresh
  else token already used (REUSE)
    API->>PG: UPDATE family SET revoked_at, reason = reuse_detected
    API->>OB: INSERT auth.refresh_reuse_detected
    API->>PG: COMMIT
    API-->>App: 401 (family dead: attacker AND victim must log in again)
  end
```

**Caption.** Every refresh token is single-use and stored only as a hash; using it rotates to a new one in the same family. If an already-used token ever shows up again, either the attacker or the real user is replaying it, so we cannot tell who is honest and we revoke the entire family and write an audit event. Narrate it as "rotate on every use, remember the old ones, and treat a replay as theft".

Known wrinkle (decided in Phase 1 design): if the server rotates but the phone never receives the response (network drop), the phone retries with the old token and looks like reuse. Mitigation options: a short grace window where the immediately-previous token is re-answered with the same successor, or accept the logout. The mobile client also uses a single-flight refresh so two parallel 401s never send two refreshes.

### 2b. Add expense online (the transaction boundary)

```mermaid
sequenceDiagram
  autonumber
  participant App as Mobile app
  participant API
  participant RD as Redis
  participant PG as PostgreSQL

  App->>API: POST /groups/:id/expenses (Idempotency-Key: clientOpId)
  API->>API: rate limit, Zod validate, authenticate
  API->>PG: membership check (group_members)
  API->>RD: GET idem:{user}:{key}
  alt cached completed response with same request hash
    RD-->>API: stored response
    API-->>App: replay original response
  else miss
    API->>API: split engine (largest remainder) in memory
    API->>PG: BEGIN
    API->>PG: INSERT idempotency_keys (user_id, key)  -- unique, duplicate = replay or 422
    API->>PG: UPDATE group_sequences SET last_seq = last_seq + 1 RETURNING (GROUP LOCK)
    API->>PG: INSERT expense, payers, splits
    API->>PG: INSERT ledger_transaction + ledger_entries (sum = 0)
    API->>PG: UPSERT balances (rows in ascending user_id order)
    API->>PG: INSERT group_changes, INSERT outbox expense.created
    API->>PG: UPDATE idempotency_keys SET response = ...
    PG-->>API: COMMIT (deferred triggers verify every invariant here)
    API->>RD: SET idem cache (best effort)
    API-->>App: 201 {expense, version, groupSeq}
  end
```

**Caption.** One PostgreSQL transaction contains everything that must be true together: idempotency record, expense, payers, splits, ledger, balances, change-feed row and outbox row. The group row lock (the sequence update) serializes writers per group, and the deferred constraint triggers re-check the arithmetic at commit, so a bug in application code cannot commit unbalanced money. Narrate it as "all or nothing, one lock per group, the database double-checks my math, and Redis is only a speed-up".

### 2c. Outbox relay, projector, notifier, failure and replay

```mermaid
sequenceDiagram
  autonumber
  participant OB as outbox (PG)
  participant REL as Relay
  participant Q as BullMQ (Redis)
  participant PRJ as Projector
  participant MG as MongoDB
  participant NOT as Notifier
  participant FCM

  loop every ~500 ms
    REL->>OB: BEGIN, SELECT ... WHERE published_at IS NULL ORDER BY created_at, id LIMIT 100 FOR UPDATE SKIP LOCKED
    REL->>Q: add job (jobId = outbox.id)
    REL->>OB: UPDATE published_at = now(), COMMIT
  end
  Note over REL,Q: Crash after add, before COMMIT: row stays unpublished, re-enqueued next loop. jobId dedupes while the job exists, consumers are idempotent regardless.

  Q->>PRJ: job(eventId)
  PRJ->>MG: updateOne({eventId}, {$setOnInsert: doc}, {upsert: true})
  alt Mongo down or error
    PRJ-->>Q: throw, BullMQ retries with exponential backoff
    Note over Q: after N attempts the job moves to the dead-letter set
  else ok or duplicate delivery
    PRJ-->>Q: done (duplicate = no-op, unique eventId)
  end

  Q->>NOT: job(eventId)
  NOT->>OB: INSERT notification_deliveries (outbox_id, user_id) ON CONFLICT DO NOTHING
  alt row inserted (first delivery) or still 'claimed' after a crash
    NOT->>FCM: send(tag = outbox id)
    NOT->>OB: UPDATE status = sent
  else already sent
    NOT-->>Q: skip
  end
  Note over Q: Replay tooling: a CLI re-enqueues dead-letter jobs (or resets published_at for a range) after the fix. Safe because consumers are idempotent.
```

**Caption.** The relay turns committed outbox rows into queue jobs using `SKIP LOCKED`, so several relay instances never fight over the same row. Delivery is at-least-once, and each consumer makes the effect exactly-once from the business point of view: Mongo through a unique `eventId` upsert, FCM through a delivery record. Narrate failures explicitly: relay crash means a duplicate job (harmless), Mongo down means retries then the dead-letter queue, and recovery means replay.

Failure behaviors in one place:

| Failure | Behavior | Recovery |
|---|---|---|
| Relay crashes after enqueue, before commit | event enqueued twice | idempotent consumers; jobId dedupe is a bonus |
| Relay crashes before enqueue | row still unpublished | next loop picks it up |
| Duplicate delivery to projector | upsert hits unique `eventId` | no-op |
| Mongo down | projector job fails, retries with backoff | outbox and queue accumulate; drains on recovery; DLQ after N attempts |
| Poison event (bad payload) | fails every retry, lands in DLQ | fix code or data, replay via CLI |
| FCM down | notifier retries; delivery row stays `claimed` | retry succeeds; rare duplicate push is collapsed by tag |
| Notifier crash between FCM send and `sent` update | redelivery resends once | tolerated: at-least-once for push, collapsed on device |

### 2d. Add expense offline, then sync and conflict

```mermaid
sequenceDiagram
  autonumber
  participant UI as Screen
  participant Q as Offline queue (SQLite)
  participant TQ as TanStack Query cache
  participant API
  participant PG as PostgreSQL

  Note over UI,Q: Offline
  UI->>Q: enqueue {clientOpId, type: createExpense, expenseKey, payload}
  UI->>TQ: optimistic insert (marked pending)
  Note over UI,Q: Reconnect
  loop in order, one at a time
    Q->>API: POST op (Idempotency-Key = clientOpId)
    alt success
      API-->>Q: 201 {version, groupSeq}
      Q->>Q: delete op
    else network error or 5xx
      Q->>Q: backoff with jitter, retry (same clientOpId => safe)
    else 409 (edit with stale baseVersion)
      API-->>Q: 409 {serverVersion}
      Q->>UI: surface conflict
      UI->>Q: user keeps mine (re-send with new baseVersion) or theirs (drop op)
    else 4xx validation
      Q->>UI: mark op failed, ask user to fix or discard
    end
  end
  Q->>API: GET /groups/:id/changes?cursor=lastSeq
  API->>PG: SELECT ... WHERE group_id=$1 AND seq > $cursor ORDER BY seq LIMIT n
  API-->>TQ: changes + nextCursor (safe against out-of-order commits)
  TQ->>UI: reconcile optimistic rows with server truth
```

**Caption.** Offline writes are queued with a client-generated operation id that doubles as the idempotency key, so retrying after a timeout can never create a duplicate. Because the expense's logical id (`expenseKey`) is also client-generated, the user can create and then edit an expense offline without waiting for server ids. Narrate the conflict rule: expenses are append-only so conflicts are rare, a stale-version edit returns 409 with the server version for the user to resolve, and non-financial fields are last-writer-wins.

The pull cursor is safe because the sequence is allocated under a per-group row lock (ADR-004), unlike a plain `bigserial` where a higher id can become visible before a lower one commits.

### 2e. Simplify debts and settle up with Razorpay

```mermaid
sequenceDiagram
  autonumber
  participant App
  participant API
  participant PG as PostgreSQL
  participant RZP as Razorpay
  participant WH as Webhook handler (API)

  App->>API: GET /groups/:id/balances/simplified
  API->>PG: read balances projection
  API->>API: greedy max-creditor / max-debtor (pure function)
  API-->>App: suggested transfers (at most n-1)

  App->>API: POST /groups/:id/settlements (Idempotency-Key)
  API->>PG: INSERT settlement (status = created)
  API->>RZP: create order (amount in paise, receipt = settlement id)
  RZP-->>API: order_id
  API->>PG: UPDATE settlement SET status = pending, razorpay_order_id
  API-->>App: {settlementId, orderId, keyId}
  App->>RZP: open checkout (SDK)
  RZP-->>App: payment result (UNTRUSTED, UI hint only)

  RZP->>WH: POST webhook (X-Razorpay-Signature, X-Razorpay-Event-Id)
  WH->>WH: HMAC-SHA256 over the RAW body, reject if mismatch
  WH->>PG: BEGIN
  WH->>PG: INSERT webhook_events (unique provider+event_id)  -- duplicate => commit nothing, return 200
  WH->>PG: SELECT settlement FOR UPDATE (via order id), check amount and state
  WH->>PG: pending -> paid -> recorded, INSERT ledger txn + entries, UPSERT balances, outbox settlement.recorded
  PG-->>WH: COMMIT
  WH-->>RZP: 200
```

**Caption.** The phone's checkout result is never trusted; only a signature-verified webhook moves the settlement forward, and the webhook's dedupe insert shares a transaction with the ledger write, so a replayed webhook is a no-op. The Razorpay API call happens outside the database transaction on purpose (you cannot roll back an external call), so a crash after creating the settlement but before storing the order id leaves a harmless `created` row for a reaper to expire. Narrate it as "client is a hint, webhook is the truth, and recording is one atomic transaction".

Manual flow: debtor creates a `manual` settlement (`created -> pending`), the receiver confirms (`pending -> paid -> recorded` in one transaction); same ledger write, no Razorpay.

### 2f. Reading the activity feed

```mermaid
sequenceDiagram
  autonumber
  participant App
  participant API
  participant PG as PostgreSQL
  participant MG as MongoDB

  App->>API: GET /groups/:id/feed?cursor=...&limit=20
  API->>API: authenticate (JWT)
  API->>PG: SELECT 1 FROM group_members WHERE group_id=$1 AND user_id=$2 AND left_at IS NULL
  alt not a member
    API-->>App: 404 (do not reveal the group exists)
  else member
    API->>MG: find({groupId, (createdAt,_id) < cursor}).sort({createdAt:-1,_id:-1}).limit(21)
    MG-->>API: up to 21 docs
    API->>PG: SELECT id, display_name FROM users WHERE id = ANY($actorIds)
    API-->>App: {items (20), nextCursor | null}
  end
```

**Caption.** Authorization is decided in PostgreSQL before MongoDB is touched, so the timeline store never decides who may read. The query fetches one extra row to learn whether another page exists, and the cursor is the last `(createdAt, _id)` pair, so paging is stable and never uses `skip`. Narrate it as "membership from the relational store, content from the document store, names joined at read time so renames apply".

---

## 3. Teach me: the 15 hardest questions

**1. Why two databases? Isn't that over-engineering?**
Honest answer: for this scale, PostgreSQL with JSONB could hold the feed, comments and audit logs too, and one database would be simpler and strictly safer. I chose polyglot deliberately as a bounded experiment: money and relations need transactions, constraints and row locks, which PostgreSQL gives; the feed, audit trail and comments are append-only, flexible-shape, high-fanout reads with TTL, which Mongo handles naturally. The cost is real: two stores to run, back up and monitor, and a consistency problem between them, which I solve with the outbox. The design makes the choice reversible: Mongo is never the source of truth, so collapsing it into PostgreSQL later is a projector change, not a data migration. At 10x I'd keep this split; at 0.1x (a tiny team) I'd use PostgreSQL alone.

**2. What if the relay crashes mid-publish?**
Either before enqueue (row still unpublished, picked up next loop) or after enqueue but before the commit that marks it published (the event is enqueued twice). Both are safe: delivery is at-least-once by design, `jobId = outbox.id` dedupes while the job exists, and every consumer is idempotent (unique `eventId` in Mongo, delivery record for push).

**3. How do you avoid dual writes?**
A request only ever writes PostgreSQL, including an outbox row in the same transaction. Mongo and FCM are updated later by workers reading the outbox. There is no moment where a crash leaves Postgres updated and Mongo not *without* the outbox row recording the pending work. Comments are the single Mongo-only write, and they never also write PostgreSQL.

**4. How does a client safely page a changes feed?**
A plain `bigserial` is unsafe: transaction A takes id 5, B takes id 6, B commits first, a client reads up to 6 and moves its cursor to 6, then A commits id 5, which the client never sees. I allocate `seq` from a per-group counter row with `UPDATE ... RETURNING`; that update holds a row lock until commit, so transaction B cannot even allocate 6 until A commits 5. Sequence order therefore equals commit order, and `seq > cursor` never skips.

**5. Why largest-remainder rounding?**
Dividing 100.00 three ways gives 33.33 x 3 = 99.99. Largest-remainder floors each share, then hands the leftover paise one at a time to the shares with the biggest fractional remainders (ties broken deterministically by user id). Shares always sum exactly to the total, no float is used, and the result is stable.

**6. Why an append-only ledger instead of updating balances?**
Updating balances in place loses history, makes bugs unrecoverable, and makes audits impossible. With an append-only ledger, balances are derivable and verifiable: edit = reversal + new entries, delete = reversal. The stored `balances` table is a rebuildable cache and a reconciliation test proves it matches the ledger.

**7. How do you prevent deadlocks under concurrent writes?**
Every write transaction takes locks in one fixed order: the idempotency insert (unique, never waits on a lock held by a different key), then the group's sequence row, then `balances` rows in ascending `user_id` order. Because the group row lock serializes writers per group anyway, deadlock between two writers on the same group cannot occur; the ordered balance locks protect any future path that doesn't take the group lock. A test fires many parallel writes at one group and asserts exact totals and no deadlock error.

**8. Why is the idempotency record in the same transaction as the business write?**
If they were separate, a crash between them either loses idempotency (duplicate on retry) or records a key whose effect never happened (retry returns a phantom success). In one transaction, the key exists if and only if the effect committed. Redis is just a fast path; the `(user_id, key)` unique constraint is the truth, and two concurrent identical requests serialize on it so exactly one executes.

**9. How does refresh-token reuse detection work, and what are its false positives?**
Each refresh token is single-use; its hash is kept with `used_at`. Presenting a used token revokes the whole family and writes an audit event. False positive: the server rotated but the client lost the response and retried with the old token; the user is logged out. Mitigations: single-flight refresh on the client and optionally a few-seconds grace window.

**10. How do you handle BIGINT in JavaScript?**
node-postgres returns BIGINT as a string because JS numbers lose integer precision past 2^53. Domain code uses `bigint`; the wire format is a decimal string; Drizzle columns use `mode: 'bigint'`; amounts are capped at 10^11 paise by a CHECK, and tests cover the boundary and values beyond 2^53. Floats never touch money.

**11. What if Mongo is wiped or down?**
Down: feed and comments return 503, money paths are unaffected, outbox and queues buffer, projector catches up. Wiped: balances and ledger are untouched; the feed/audit are rebuilt by replaying retained outbox rows. The honest limit: outbox retention is 7 days, so older feed history is lost unless retention is extended.

**12. Why not Kafka or CDC (Debezium) instead of a polling outbox relay?**
They reduce latency and polling load but add infrastructure (brokers, connectors, schema registry) that a team this size doesn't need. A polling relay on a partial index costs one tiny indexed query per tick, is trivially testable, and the interface (events keyed by outbox id) lets us swap the transport later without touching producers.

**13. What happens if a Razorpay webhook arrives before the client callback, or twice?**
The client callback is never trusted and changes no state. The first verified webhook drives the state machine; a duplicate hits the unique `(provider, event_id)` insert in the same transaction and becomes a no-op. A webhook for an amount or order that doesn't match the settlement is rejected and logged.

**14. How do you prove no IDOR?**
One central membership middleware loads the caller's membership from PostgreSQL for every `/groups/:id/**` route, returns 404 for non-members (no existence leak), and a parameterized test enumerates every group route with a non-member token. Mongo-backed routes use the same middleware first.

**15. What breaks first at 10x and 100x?**
At 10x: the per-group lock is irrelevant (groups are small); the global hotspots are the outbox relay (add instances, `SKIP LOCKED` already supports it) and `ledger_entries` growth (partition by `group_id` hash, archive old groups). At 100x: a single PostgreSQL primary needs read replicas for balance reads and eventually sharding by group; Mongo shards on `groupId`; the polling relay would be replaced by CDC. Detail: `design/overall-hld.md` section 10.
