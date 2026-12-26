# ADR-008: Local persistence for the offline queue (SQLite via op-sqlite)

## Context
The offline queue must survive app kill, preserve order, support status updates (pending, in-flight, failed), and let us delete an operation and insert its follow-up atomically.

## Options
1. **MMKV** (key-value). Very fast and simple, but writes are per key: "delete op N and enqueue op N+1" is not atomic, so a kill between them can duplicate or lose an operation. Ordering needs a hand-maintained index key.
2. **SQLite** via `@op-engineering/op-sqlite` (chosen). Real transactions, `ORDER BY seq`, queryable by status, one table.
3. WatermelonDB/Realm. Powerful but far more than a queue needs.

## Decision
SQLite for the operation queue (`ops(seq INTEGER PRIMARY KEY AUTOINCREMENT, client_op_id TEXT UNIQUE, group_id, type, payload, status, attempts, next_attempt_at, created_at)`). `react-native-keychain` stores tokens (never SQLite or MMKV). TanStack Query's cache persistence, if used, uses an async storage adapter and is a convenience, not a source of truth.

## Consequences
- Good: crash-safe, ordered, inspectable queue; `client_op_id UNIQUE` locally mirrors server idempotency.
- Cost: a native module (needs a dev build, not Expo Go; already true for Keychain/FCM/Razorpay); slightly more code than MMKV.
- Status: **Proposed.** This is a mobile-only choice with no Phase 1-4 impact; I would like your confirmation at the Phase 0 gate.
