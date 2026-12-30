# SplitLedger: overall HLD (living document)

Updated every phase. Current version: **Phase 1** (backend and mobile app). Companion documents: [`../architecture.md`](../architecture.md) (component diagram, all six flow sequence diagrams, 15 hardest questions), [`../schema.md`](../schema.md), [`../adr/`](../adr/), [`../api-surface.md`](../api-surface.md), [`overall-lld.md`](overall-lld.md).

## 1. Purpose and scope

SplitLedger lets friends track shared expenses and settle up. It is a mobile-first (Android primary) app with a Node API. In scope: auth, groups and roles, expenses with four split types and multiple payers, derived balances, debt simplification, settle-up payments (Razorpay test mode and manual), offline-first sync, an activity feed with comments and audit logs, and push notifications.

Explicitly out of scope: multiple currencies per group or FX conversion; recurring expenses; receipt OCR; non-registered "ghost" participants (everyone is a registered member); iOS builds (code stays cross-platform, but I can only build Android); web client; real-money production payments; per-group notification muting; comment push notifications and comment feed events (see the dual-write rule in `schema.md` 2.2).

## 2. Requirements

**Functional.** See the phase plan: auth with refresh rotation and reuse detection; group CRUD, invites and roles; expense create/edit/delete (revisions) with equal, exact, percentage and shares splits; derived balances and who-owes-whom; simplified settlements; Razorpay and manual settle-up through a state machine; offline queue with idempotent replay and a safe changes feed; feed, comments, audit; FCM push with preferences and reminders.

**Non-functional (targets and assumed numbers).**

| Quality | Target | Notes |
|---|---|---|
| Money correctness | zero tolerated drift | database-enforced invariants; reconciliation test |
| Write latency | p95 under 300 ms server-side | one short transaction, no external calls inside |
| Read latency | balances p95 under 100 ms; expense page p95 under 150 ms; feed p95 under 200 ms | indexed keyset queries |
| Pipeline lag (commit to feed/push) | p95 under 2 s | relay tick about 500 ms |
| Availability | 99.9% API (single region) | graceful degradation: Mongo/FCM/Razorpay down never blocks money reads |
| Durability | PostgreSQL PITR, RPO of minutes; money data never only in Redis or Mongo | |
| Consistency | strong in PostgreSQL; eventual (seconds) for feed/push | outbox |
| Security | OWASP top-10 baseline, no IDOR, secrets never logged | section 11 |
| Cost | one small Postgres + small Mongo + small Redis + one API container | demo-able on a free/low tier |

## 3. System context

```mermaid
flowchart TB
  user(("Group member"))
  app["SplitLedger mobile app"]
  sys["SplitLedger backend (API + workers)"]
  rzp["Razorpay"]
  fcm["Firebase Cloud Messaging"]
  gh["GitHub (source, CI)"]

  user --> app
  app <-->|"HTTPS JSON"| sys
  sys -->|"create order"| rzp
  rzp -->|"signed webhook"| sys
  sys -->|"push"| fcm
  fcm -->|"notification"| app
  gh -.->|"CI gates, releases"| sys
```

**Caption.** One user-facing app, one backend, and three outside parties: Razorpay for money in, FCM for push out, GitHub for quality gates. Narrate who initiates each arrow, and stress that Razorpay's webhook is an inbound call the backend must treat as untrusted until the signature verifies. This is the "level 0" picture you can draw in 30 seconds before diving into containers.

## 4. Containers and components

Full diagram, responsibilities table, and ownership: [`../architecture.md`](../architecture.md) sections 1 to 1.3. Summary: mobile app (React Native, TanStack Query, SQLite offline queue, Keychain), API (Express, Zod), four BullMQ workers (relay, projector, notifier, reminders; same codebase, separate processes), PostgreSQL 16, MongoDB 7, Redis 7.

## 5. Deployment view

**Now (Phase 0 onward): Docker Compose** with PostgreSQL, MongoDB and Redis, each with a health check. API and workers run on the host (`tsx`) during development and in service containers in CI.

**Production sketch (not built):**

```mermaid
flowchart LR
  subgraph Edge
    LB["HTTPS load balancer / WAF\n(TLS, rate limit at edge)"]
  end
  subgraph Compute["Container platform (e.g. Render / ECS)"]
    API1["API x N (stateless)"]
    W1["Workers x M (relay, projector, notifier, reminders)"]
  end
  subgraph Data["Managed data services"]
    PGP[("PostgreSQL primary")]
    PGR[("PostgreSQL read replica")]
    MGD[("MongoDB replica set (e.g. Atlas)")]
    RDS[("Redis (managed)")]
  end
  SEC["Secrets manager"]
  OBS["Logs + metrics + alerts"]

  LB --> API1
  API1 --> PGP
  API1 -.->|"balance/feed reads (later)"| PGR
  API1 --> MGD
  API1 --> RDS
  W1 --> PGP
  W1 --> MGD
  W1 --> RDS
  SEC -.-> API1
  SEC -.-> W1
  API1 -.-> OBS
  W1 -.-> OBS
```

**Caption.** The API is stateless, so scale it horizontally behind the load balancer; workers scale independently because the relay uses `SKIP LOCKED` and consumers are idempotent. Data lives in managed services so backups, failover and patching are not my job. Narrate the trade-off: the only stateful, hard-to-scale piece is the PostgreSQL primary, which is why section 10 starts there.

## 6. Data ownership

| Store | Owns |
|---|---|
| PostgreSQL | users, refresh-token families and tokens, groups, members and roles, invites, expenses (immutable revisions), payers, splits, ledger entries, balances projection, settlements, webhook events, idempotency keys, devices, notification preferences and deliveries, **outbox**, per-group change sequence and changes feed |
| MongoDB | `activity_events`, `audit_logs`, `comments` |
| Redis | rate-limit counters, idempotency fast path, BullMQ queues |

MongoDB is never the source of truth for money; authorization is always decided from PostgreSQL membership.

## 7. Main data flows

Sequence diagrams with narratives and failure branches live in [`../architecture.md`](../architecture.md) section 2: (a) login and refresh rotation, (b) add expense online, (c) outbox relay, projector, notifier and replay, (d) add expense offline then sync and conflict, (e) simplify and settle with Razorpay, (f) read the feed.

Consistency model in one paragraph: everything that must be true together (idempotency record, expense, ledger, balances, change feed row, outbox row) commits in one PostgreSQL transaction, so money is strongly consistent. Everything derived from that (feed, audit, push) is eventually consistent via the outbox, usually under two seconds. Clients converge through the changes feed.

## 8. Capacity estimate (back of the envelope)

Assumptions (stated so they can be challenged): 100,000 registered users, 30,000 daily active, 100,000 expenses per day (about 3 per active user per day), reads to writes 20:1, peak is 10x average, an expense averages 1.3 payers and 3.5 splits, 10% of expenses are later edited.

| Quantity | Calculation | Result |
|---|---|---|
| Average write rate | 100,000 / 86,400 | about 1.2 writes/s |
| Peak write rate | 10 x average | about 12 writes/s |
| Peak read rate | 20 x peak writes | about 240 reads/s |
| New PostgreSQL rows per expense | 1 expense + 1.3 payers + 3.5 splits + 1 ledger txn + 4 entries + 1 change + 1 outbox + 1 idempotency | about 13 rows (plus about 3.5 balance upserts) |
| PostgreSQL rows per year | 36.5M expenses x 13 | about 475M rows |
| PostgreSQL size per year | about 150 B/row including indexes | about 70 GB/year (order of magnitude; the perf seed will measure the real figure) |
| Outbox live set | 100k/day retained 7 days | about 0.7M rows (published rows purged) |
| MongoDB documents per year | about 1.2 events/expense | about 44M docs, about 30 GB/year at about 700 B each |
| Audit logs | TTL 180 days | bounded: tens of thousands of docs/day |
| Push volume | 100k expenses x about 3 recipients | about 300k pushes/day, about 3.5/s average |
| Relay headroom | batch 100 per 500 ms tick | about 200 events/s vs 12/s peak need: 15x |
| Demo seed | 500k expenses | about 6.5M PostgreSQL rows (enough to make index choices visible in `EXPLAIN`) |

Conclusion: a single modest PostgreSQL primary comfortably serves the write load; the pressure is storage growth and read fan-out, not throughput.

## 9. Failure-mode matrix

| What fails | User-visible behavior | Data safety | Recovery |
|---|---|---|---|
| API process crashes mid-request | request fails, client retries with the same `Idempotency-Key` | transaction rolled back or committed as a whole; retry replays | automatic restart; replay returns stored response |
| PostgreSQL primary down | writes and reads fail (`503`) | nothing lost; committed data durable | failover to replica / restore PITR |
| Redis down | rate limiting degrades to in-memory per instance (fail-open with alert); idempotency falls back to PostgreSQL; queues pause | outbox rows remain in PostgreSQL; nothing lost | restart Redis; relay resumes; consumers idempotent |
| MongoDB down | feed/comments `503`; money unaffected | outbox accumulates | projector retries then DLQ; replay |
| Relay crashes | feed/push lag grows | at worst one event enqueued twice | restart; duplicates are no-ops |
| Duplicate request / double tap | same result returned | exactly one effect | by design (idempotency) |
| Slow or lost network (mobile) | optimistic UI, queued op, sync badge | op persisted locally with `clientOpId` | backoff with jitter; replay in order |
| Poison outbox event | one feed entry missing, others fine | event preserved in DLQ | fix, then replay via CLI |
| FCM down or token invalid | push delayed or missing | token pruned if `UNREGISTERED`; delivery record prevents double-send | retry; user opens app and syncs |
| Razorpay down at order creation | settle-up shows retry; settlement stays `created` | no ledger effect | reaper expires stale `created`; user retries |
| Webhook delivered twice or before callback | no change after the first | `(provider, event_id)` unique in same transaction | none needed |
| Payment succeeded but recording failed | settlement visible as `paid` | ledger write in one transaction; retried by job | recording retry job; alert |
| Clock skew on device | none for correctness | ordering uses server `group_seq`, never device time | n/a |
| App killed mid-sync | resumes next launch | queue is in SQLite with atomic updates | resume with same `clientOpId`s |

## 10. Scaling roadmap

| Scale | What breaks first | What I would change |
|---|---|---|
| 10x (1M users, 120 writes/s peak) | PostgreSQL connection count and the largest tables; relay becomes busier | PgBouncer; run several relay instances (already safe via `SKIP LOCKED`); partition `ledger_entries` and `expenses` by hash of `group_id`; read replica for balance/history reads; archive inactive groups |
| 100x (10M users) | single primary write and storage ceiling; Mongo feed fan-out; polling relay latency | shard PostgreSQL by `group_id` (groups are the natural shard key: all rows of a group are co-located and a group never spans shards); shard Mongo on `groupId`; replace polling with CDC (logical decoding) into a broker; move the idempotency table to per-shard |
| Small team / low scale | complexity of two datastores | drop Mongo: write the feed/audit projections into PostgreSQL tables (ADR-001) |

## 11. Security model overview

| Boundary | Trusted? | Controls |
|---|---|---|
| Mobile app and everything it sends | **No** | Zod on every route; server recomputes splits and totals; authorization on every group route; client payment callback ignored |
| Access JWT (15 min) | Until expiry | short life, signed, claims minimal (user id); authorization still checked against PostgreSQL membership |
| Refresh token | Single-use | opaque random, stored as sha256, rotation, family revocation on reuse |
| Razorpay webhook | **Only after HMAC verification** over the raw body | constant-time compare, event-id dedupe, amount/order cross-check |
| PostgreSQL | Yes (authoritative) | parameterized queries only, least-privilege DB user (app cannot DDL), constraints as a second line of defense |
| MongoDB, Redis | Yes, but not authoritative | network-isolated; Mongo documents never decide authorization |
| Device (Keychain/Keystore) | Partially | tokens only in Keychain/Keystore, never AsyncStorage or SQLite |

Threat to control, at system level: credential stuffing and brute force (argon2id, rate limits, per-email limiter), token theft (short access life, rotation, reuse detection), IDOR (central membership middleware, 404 for non-members, a test enumerating every group route), injection (Zod plus parameterized SQL), replayed payments (webhook dedupe), ledger tampering (append-only triggers, no UPDATE/DELETE), secrets leakage (never logged, `.env` never committed, CI secrets), oversized or malicious payloads (body size limits, helmet, strict CORS). Detailed per-phase threat models are in each phase HLD.

## 12. Key decisions

See [`../adr/README.md`](../adr/README.md). The three riskiest are listed in the Phase 0 report: polyglot persistence, deferred constraint triggers as the ledger guard, and the per-group lock serializing writers.

## 13. Interview narrative (system level)

### 13.1 Two-minute version

"SplitLedger is an expense-sharing app like Splitwise. The hard part isn't the UI, it's making money correct and keeping it correct on flaky phones. All money is integer paise in PostgreSQL, in an append-only ledger where every transaction must sum to zero; the database itself enforces that with deferred constraint triggers, so a bug in my code can't commit unbalanced money. Balances are a rebuildable projection of the ledger, and I have a reconciliation test that proves it.

Writes are idempotent: the mobile app queues operations offline with a client-generated id, and the server records that id in the same transaction as the business write, so retries never duplicate. Phones sync through a changes feed whose cursor comes from a per-group sequence allocated under a row lock, because a plain serial column can let a client skip a row that commits late.

The activity feed, comments and audit logs live in MongoDB. To keep the two databases consistent without dual writes, every business transaction also writes an outbox row; a relay moves outbox rows to BullMQ, and idempotent consumers write Mongo and send push notifications. Payments go through Razorpay, but I never trust the client callback: only a signature-verified, deduplicated webhook moves a settlement forward."

### 13.2 Five-minute version

Add to the two-minute version, in this order: (1) the data ownership rule and the counter-argument ("PostgreSQL with JSONB could do all of it; I chose two stores deliberately and the design keeps Mongo non-authoritative so I can drop it"); (2) the lock hierarchy (idempotency insert, group sequence row, balance rows in ascending user id) and why that's deadlock-free; (3) the failure matrix walk: relay crash gives a duplicate (harmless), Mongo down gives retries then a dead-letter queue and replay, notifier crash gives at most one duplicate push collapsed by tag; (4) refresh-token rotation with reuse detection and its one false positive; (5) the performance work: keyset pagination with a composite partial index, a partial index on unpublished outbox rows, Mongo compound index matching the feed sort, each backed by `EXPLAIN` before and after; (6) what I'd do at 10x and 100x (partition by group, shard by group, CDC).

### 13.3 Whiteboard version (redraw in under 5 minutes)

```mermaid
flowchart LR
  P["Phone\n(queue + cache)"] --> A["API"]
  A -->|"1 tx: business + OUTBOX"| PG[("Postgres\nmoney, ledger,\noutbox")]
  R["Relay"] -->|"poll"| PG
  R --> Q["Redis queue"]
  Q --> J["Projector"] --> M[("Mongo\nfeed, audit,\ncomments")]
  Q --> N["Notifier"] --> F["FCM"]
  Z["Razorpay"] -->|"signed webhook"| A
```

**Caption.** Draw the phone, API and Postgres first, and say "one transaction writes the business change and an outbox row". Then add the relay, queue and the two consumers, saying "at-least-once delivery, idempotent consumers". Finish with Razorpay's webhook arrow into the API and say "client is a hint, webhook is the truth".

## 14. Phase 1 additions

- **Security model (section 11) sharpened:** access token is an HS256 JWT with `sub` and `sid` verified without a database read; the refresh token is opaque, single-use, rotating, stored as SHA-256, with reuse detection and a 10 s grace window (ADR-011). Group authorization is one PostgreSQL membership lookup per request with 404 for non-members and an always-an-owner database trigger (ADR-012).
- **Rate limiting:** two stacked limiters (per-instance in-memory ceiling, then Redis). With Redis down the in-memory one still bounds abuse; failed-login counters fail open.
- **Capacity:** about 180k refreshes per day (about 20/s peak) and about 1.4M `refresh_tokens` rows with 7-day retention of used tokens.
- **Known limitations stated up front:** no email verification or password reset; register reveals whether an email exists; a revoked session's access token works for up to 15 minutes.
- Details: `phase-1-hld.md`.

## 15. Phase 2 additions (design proposed)

- **Writing money:** one transaction per expense holds the revision, payers, splits, ledger, balances, change row, outbox row and idempotency record. One lock per group, taken first.
- **Two layers of proof:** a pure split engine tested with random input, and commit-time checks in the database, now including "the ledger matches its expense" (ADR-006, amended).
- **Retry safety moves forward** from Phase 5 to Phase 2 (ADR-016). Section 9's rule stays: Redis may speed up a repeat, PostgreSQL decides.
- **Trust boundary sharpened:** the phone sends what the user typed, never calculated shares.
- Details: [`phase-2-hld.md`](phase-2-hld.md), [`phase-2-lld.md`](phase-2-lld.md).
