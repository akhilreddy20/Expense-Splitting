/**
 * Drizzle mirror of migrations/0000_init.sql (typed query building only).
 * The SQL migration is authoritative: it also holds triggers, CHECKs, partial/INCLUDE indexes and
 * constraint triggers that Drizzle cannot express. Keep the two in sync; Phase 1 adds a drift test.
 *
 * Money columns use `bigint` mode 'bigint' so values are exact JS bigints (node-postgres returns
 * BIGINT as a string; Drizzle converts). Never use mode 'number' for money (ADR-007).
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  char,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

const ts = (name: string) => timestamp(name, { withTimezone: true });
const money = (name: string) => bigint(name, { mode: 'bigint' });

// ---------------------------------------------------------------- identity and sessions

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  displayName: text('display_name').notNull(),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  disabledAt: ts('disabled_at'),
});

export const refreshTokenFamilies = pgTable(
  'refresh_token_families',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    deviceLabel: text('device_label'),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastUsedAt: ts('last_used_at').notNull().defaultNow(),
    revokedAt: ts('revoked_at'),
    revokedReason: text('revoked_reason', {
      enum: ['logout', 'logout_all', 'reuse_detected', 'expired', 'password_changed'],
    }),
  },
  (t) => [
    index('rtf_user_live_idx')
      .on(t.userId)
      .where(sql`${t.revokedAt} IS NULL`),
  ],
);

export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    familyId: uuid('family_id')
      .notNull()
      .references(() => refreshTokenFamilies.id, { onDelete: 'cascade' }),
    tokenHash: bytea('token_hash').notNull().unique(),
    parentId: uuid('parent_id'),
    issuedAt: ts('issued_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
    usedAt: ts('used_at'),
  },
  (t) => [
    foreignKey({ columns: [t.parentId], foreignColumns: [t.id] }).onDelete('set null'),
    uniqueIndex('refresh_tokens_one_live_per_family')
      .on(t.familyId)
      .where(sql`${t.usedAt} IS NULL`),
    index('refresh_tokens_expires_idx').on(t.expiresAt),
    uniqueIndex('refresh_tokens_parent_unique')
      .on(t.parentId)
      .where(sql`${t.parentId} IS NOT NULL`),
    index('refresh_tokens_used_idx')
      .on(t.usedAt)
      .where(sql`${t.usedAt} IS NOT NULL`),
  ],
);

// ---------------------------------------------------------------- groups

export const groups = pgTable('groups', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  currency: char('currency', { length: 3 }).notNull(),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: ts('created_at').notNull().defaultNow(),
  archivedAt: ts('archived_at'),
});

export const groupMembers = pgTable(
  'group_members',
  {
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    role: text('role', { enum: ['owner', 'member'] }).notNull(),
    joinedAt: ts('joined_at').notNull().defaultNow(),
    leftAt: ts('left_at'),
  },
  (t) => [
    primaryKey({ columns: [t.groupId, t.userId] }),
    index('group_members_user_active_idx')
      .on(t.userId)
      .where(sql`${t.leftAt} IS NULL`),
  ],
);

export const groupInvites = pgTable(
  'group_invites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id),
    codeHash: bytea('code_hash').notNull().unique(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    expiresAt: ts('expires_at').notNull(),
    maxUses: integer('max_uses'),
    useCount: integer('use_count').notNull().default(0),
    revokedAt: ts('revoked_at'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('group_invites_group_idx').on(t.groupId)],
);

export const groupSequences = pgTable('group_sequences', {
  groupId: uuid('group_id')
    .primaryKey()
    .references(() => groups.id),
  lastSeq: bigint('last_seq', { mode: 'bigint' })
    .notNull()
    .default(sql`0`),
});

export const groupChanges = pgTable(
  'group_changes',
  {
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id),
    seq: bigint('seq', { mode: 'bigint' }).notNull(),
    entityType: text('entity_type', { enum: ['expense', 'settlement', 'member'] }).notNull(),
    entityId: uuid('entity_id').notNull(),
    op: text('op', { enum: ['create', 'update', 'delete'] }).notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.seq] })],
);

// ---------------------------------------------------------------- expenses

export const expenses = pgTable(
  'expenses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id),
    expenseKey: uuid('expense_key').notNull(),
    version: integer('version').notNull(),
    supersedesId: uuid('supersedes_id'),
    supersededById: uuid('superseded_by_id'),
    revisionKind: text('revision_kind', { enum: ['create', 'edit', 'delete'] }).notNull(),
    description: text('description').notNull(),
    category: text('category'),
    currency: char('currency', { length: 3 }).notNull(),
    totalMinor: money('total_minor').notNull(),
    splitType: text('split_type', { enum: ['equal', 'exact', 'percentage', 'shares'] }).notNull(),
    expenseDate: date('expense_date').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    clientOpId: uuid('client_op_id'),
    groupSeq: bigint('group_seq', { mode: 'bigint' }).notNull(),
    firstSeq: bigint('first_seq', { mode: 'bigint' }).notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.supersedesId], foreignColumns: [t.id] }),
    foreignKey({ columns: [t.supersededById], foreignColumns: [t.id] }),
    uniqueIndex('expenses_key_version_unique').on(t.expenseKey, t.version),
    uniqueIndex('expenses_supersedes_unique')
      .on(t.supersedesId)
      .where(sql`${t.supersedesId} IS NOT NULL`),
    uniqueIndex('expenses_client_op_unique')
      .on(t.createdBy, t.clientOpId)
      .where(sql`${t.clientOpId} IS NOT NULL`),
    index('expenses_history_keyset_idx')
      .on(t.groupId, t.expenseDate.desc(), t.firstSeq.desc())
      .where(sql`${t.supersededById} IS NULL AND ${t.revisionKind} <> 'delete'`),
  ],
);

export const expensePayers = pgTable(
  'expense_payers',
  {
    expenseId: uuid('expense_id')
      .notNull()
      .references(() => expenses.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    paidMinor: money('paid_minor').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.expenseId, t.userId] }),
    index('expense_payers_user_idx').on(t.userId),
  ],
);

export const expenseSplits = pgTable(
  'expense_splits',
  {
    expenseId: uuid('expense_id')
      .notNull()
      .references(() => expenses.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    owedMinor: money('owed_minor').notNull(),
    inputValue: bigint('input_value', { mode: 'bigint' }),
  },
  (t) => [
    primaryKey({ columns: [t.expenseId, t.userId] }),
    index('expense_splits_user_idx').on(t.userId),
  ],
);

// ---------------------------------------------------------------- settlements

export const settlements = pgTable(
  'settlements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    groupId: uuid('group_id').notNull(),
    fromUserId: uuid('from_user_id').notNull(),
    toUserId: uuid('to_user_id').notNull(),
    amountMinor: money('amount_minor').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    method: text('method', { enum: ['razorpay', 'manual'] }).notNull(),
    status: text('status', { enum: ['created', 'pending', 'paid', 'recorded', 'failed'] })
      .notNull()
      .default('created'),
    failureReason: text('failure_reason'),
    razorpayOrderId: text('razorpay_order_id').unique(),
    razorpayPaymentId: text('razorpay_payment_id').unique(),
    requestedBy: uuid('requested_by')
      .notNull()
      .references(() => users.id),
    clientOpId: uuid('client_op_id'),
    groupSeq: bigint('group_seq', { mode: 'bigint' }).notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    paidAt: ts('paid_at'),
    recordedAt: ts('recorded_at'),
  },
  (t) => [
    foreignKey({
      columns: [t.groupId, t.fromUserId],
      foreignColumns: [groupMembers.groupId, groupMembers.userId],
    }),
    foreignKey({
      columns: [t.groupId, t.toUserId],
      foreignColumns: [groupMembers.groupId, groupMembers.userId],
    }),
    uniqueIndex('settlements_client_op_unique')
      .on(t.groupId, t.clientOpId)
      .where(sql`${t.clientOpId} IS NOT NULL`),
    index('settlements_group_status_idx').on(t.groupId, t.status, t.createdAt.desc()),
    index('settlements_receiver_pending_idx')
      .on(t.toUserId, t.createdAt.desc())
      .where(sql`${t.status} = 'pending'`),
  ],
);

// ---------------------------------------------------------------- ledger

export const ledgerTransactions = pgTable(
  'ledger_transactions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    groupId: uuid('group_id')
      .notNull()
      .references(() => groups.id),
    kind: text('kind', { enum: ['expense', 'expense_reversal', 'settlement'] }).notNull(),
    expenseId: uuid('expense_id').references(() => expenses.id),
    settlementId: uuid('settlement_id').references(() => settlements.id),
    reversesTxnId: uuid('reverses_txn_id'),
    groupSeq: bigint('group_seq', { mode: 'bigint' }).notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.reversesTxnId], foreignColumns: [t.id] }),
    uniqueIndex('ledger_txn_id_group_unique').on(t.id, t.groupId),
    uniqueIndex('ledger_txn_reversed_once').on(t.reversesTxnId),
    uniqueIndex('ledger_txn_expense_kind_unique').on(t.expenseId, t.kind),
    uniqueIndex('ledger_txn_settlement_unique').on(t.settlementId),
  ],
);

export const ledgerEntries = pgTable(
  'ledger_entries',
  {
    id: bigserial('id', { mode: 'bigint' }).primaryKey(),
    ledgerTxnId: uuid('ledger_txn_id').notNull(),
    groupId: uuid('group_id').notNull(),
    userId: uuid('user_id').notNull(),
    /** Signed minor units: > 0 the group owes the user; < 0 the user owes the group. Never 0. */
    amountMinor: money('amount_minor').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.ledgerTxnId, t.groupId],
      foreignColumns: [ledgerTransactions.id, ledgerTransactions.groupId],
    }),
    foreignKey({
      columns: [t.groupId, t.userId],
      foreignColumns: [groupMembers.groupId, groupMembers.userId],
    }),
    // The SQL migration adds INCLUDE (amount_minor) for index-only scans; Drizzle cannot express INCLUDE.
    index('ledger_entries_group_user_idx').on(t.groupId, t.userId),
    index('ledger_entries_txn_idx').on(t.ledgerTxnId),
  ],
);

export const balances = pgTable(
  'balances',
  {
    groupId: uuid('group_id').notNull(),
    userId: uuid('user_id').notNull(),
    currency: char('currency', { length: 3 }).notNull(),
    balanceMinor: money('balance_minor')
      .notNull()
      .default(sql`0`),
    updatedSeq: bigint('updated_seq', { mode: 'bigint' })
      .notNull()
      .default(sql`0`),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.groupId, t.userId] }),
    foreignKey({
      columns: [t.groupId, t.userId],
      foreignColumns: [groupMembers.groupId, groupMembers.userId],
    }),
  ],
);

// ---------------------------------------------------------------- reliability

export const webhookEvents = pgTable(
  'webhook_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    provider: text('provider', { enum: ['razorpay'] }).notNull(),
    eventId: text('event_id').notNull(),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').notNull(),
    settlementId: uuid('settlement_id').references(() => settlements.id),
    receivedAt: ts('received_at').notNull().defaultNow(),
    processedAt: ts('processed_at'),
  },
  (t) => [uniqueIndex('webhook_events_dedupe').on(t.provider, t.eventId)],
);

export const idempotencyKeys = pgTable(
  'idempotency_keys',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    key: text('key').notNull(),
    requestHash: bytea('request_hash').notNull(),
    method: text('method').notNull(),
    path: text('path').notNull(),
    responseStatus: smallint('response_status'),
    responseBody: jsonb('response_body'),
    createdAt: ts('created_at').notNull().defaultNow(),
    expiresAt: ts('expires_at').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.key] }),
    index('idempotency_expires_idx').on(t.expiresAt),
  ],
);

export const outbox = pgTable(
  'outbox',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    groupId: uuid('group_id'),
    actorId: uuid('actor_id'),
    aggregateType: text('aggregate_type').notNull(),
    aggregateId: uuid('aggregate_id').notNull(),
    eventType: text('event_type').notNull(),
    schemaVersion: smallint('schema_version').notNull().default(1),
    payload: jsonb('payload').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    publishedAt: ts('published_at'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
  },
  (t) => [
    index('outbox_unpublished_idx')
      .on(t.createdAt, t.id)
      .where(sql`${t.publishedAt} IS NULL`),
    index('outbox_published_idx')
      .on(t.publishedAt)
      .where(sql`${t.publishedAt} IS NOT NULL`),
  ],
);

// ---------------------------------------------------------------- notifications

export const devices = pgTable(
  'devices',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    fcmToken: text('fcm_token').notNull().unique(),
    platform: text('platform', { enum: ['android', 'ios'] }).notNull(),
    appVersion: text('app_version'),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastSeenAt: ts('last_seen_at').notNull().defaultNow(),
  },
  (t) => [index('devices_user_idx').on(t.userId)],
);

export const notificationPreferences = pgTable(
  'notification_preferences',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    category: text('category', { enum: ['expense', 'settlement', 'reminder'] }).notNull(),
    pushEnabled: boolean('push_enabled').notNull().default(true),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.category] })],
);

export const notificationDeliveries = pgTable(
  'notification_deliveries',
  {
    outboxId: uuid('outbox_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    status: text('status', {
      enum: ['claimed', 'sent', 'skipped_preference', 'no_device', 'failed'],
    }).notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
    sentAt: ts('sent_at'),
  },
  (t) => [
    primaryKey({ columns: [t.outboxId, t.userId] }),
    index('notification_deliveries_created_idx').on(t.createdAt),
  ],
);
