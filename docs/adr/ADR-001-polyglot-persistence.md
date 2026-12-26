# ADR-001: Polyglot persistence (PostgreSQL + MongoDB)

## Context
SplitLedger has two kinds of data. Money and relations (users, groups, expenses, ledger, balances, settlements) need joins, constraints, transactions and row locks. The timeline data (activity feed, comments, audit trail) is append-only, flexible in shape per event type, read in newest-first pages, and benefits from TTL expiry. The target role also asks for MongoDB with query performance work.

## Options
1. **PostgreSQL only**, timeline data in tables/JSONB.
2. **MongoDB only.** Rejected immediately: no multi-row ACID guarantees we would want for a ledger, no deferred constraints, weak relational integrity.
3. **PostgreSQL for money + MongoDB for timeline** (chosen).

## Decision
Option 3, with one rule: **MongoDB is never the source of truth for money.** Authorization is always decided from PostgreSQL. Data crosses stores only through the transactional outbox (ADR-002), never by dual write.

## Consequences
- Good: each store does what it is best at; Mongo can be wiped without touching a single balance; TTL on audit logs is one index; feed reads never load the money database.
- Cost (honest): two systems to run, back up, monitor and secure; an eventual-consistency gap between a committed expense and its feed entry; more moving parts in tests and CI; more to explain.
- **The honest counter-argument:** PostgreSQL with JSONB, a partial index and a `created_at` index could serve the feed, comments and audit logs, and `pg_partman` or a cron could implement retention. At this scale one database is simpler, cheaper, and strictly more consistent (feed entry commits atomically with the expense, no outbox needed for it).
- **When I would change it:** at small scale or with a tiny team, use PostgreSQL only (the projector writes to a table instead of Mongo; no data migration because Mongo is not authoritative). At large scale, keep the split and shard Mongo on `groupId`, since feed fan-out is the workload that grows fastest.
