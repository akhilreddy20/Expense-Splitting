# ADR-002: Transactional outbox and delivery semantics

## Context
A committed expense must eventually produce a feed entry (Mongo), an audit entry, and a push notification (FCM). The naive approach (write PostgreSQL, then write Mongo/FCM in the same request) is a **dual write**: a crash or error between the two leaves them inconsistent, and there is no way to detect it.

## Options
1. Dual write in the request path. Rejected: inconsistent on any partial failure.
2. Two-phase commit across PostgreSQL and MongoDB. Rejected: operationally heavy, not supported as a sane default.
3. **Transactional outbox + relay** (chosen).
4. CDC (Debezium/logical decoding) into a broker. Valid but heavier infrastructure than this project warrants; the outbox interface keeps this open.

## Decision
- The business change and an `outbox` row commit in **one PostgreSQL transaction**.
- A relay polls unpublished rows with `SELECT ... FOR UPDATE SKIP LOCKED`, enqueues to BullMQ with `jobId = outbox.id`, and marks the row published.
- Delivery is **at-least-once**. Consumers are **idempotent**, giving exactly-once *effects* from the business point of view: the projector upserts by unique `eventId`; the notifier inserts a `notification_deliveries` row first; reminders are keyed by schedule.
- Poison events retry with exponential backoff, then move to a dead-letter set; a CLI replays them. Published outbox rows are retained 7 days (feed rebuild window).

## Consequences
- Good: no dual write; crash at any point is recoverable; relay scales horizontally via `SKIP LOCKED`.
- Cost: feed/push lag (target p95 under 2 s); extra table and worker; duplicates must be tolerated everywhere; ordering across events is best-effort (consumers must not depend on strict order).
- Honest caveat: BullMQ `jobId` dedupe only holds while the job still exists in Redis, so idempotent consumers, not the jobId, are the real guarantee.
- Notifier edge: claim-then-send means a crash after FCM send but before the `sent` update causes one duplicate push on retry; we accept it (at-least-once for push) and send with a collapse key = outbox id so the device shows one notification.
