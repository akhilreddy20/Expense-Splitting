/**
 * Zod schemas for the three MongoDB collections (the shapes the app reads and writes).
 * MongoDB is never the source of truth for money; every document carries ids that refer to PostgreSQL rows.
 * Field-by-field documentation: docs/schema.md section "MongoDB".
 */
import { z } from 'zod';
import { EVENT_TYPES } from '@splitledger/shared';

const uuid = z.uuid();

/** Written ONLY by the activity projector (outbox consumer), never from a request path. */
export const activityEventDocSchema = z.object({
  /** outbox.id. UNIQUE index => redelivery upserts the same document (idempotent projection). */
  eventId: uuid,
  groupId: uuid,
  actorId: uuid.nullable(),
  type: z.enum(EVENT_TYPES),
  /** Snapshot of what the user saw when it happened (flexible per type; validated per type in Phase 4). */
  payload: z.record(z.string(), z.unknown()),
  schemaVersion: z.number().int().positive(),
  /** Business time = outbox.created_at. The feed sorts by this. */
  createdAt: z.date(),
  /** When the projector wrote it (diagnostics: projection lag = projectedAt - createdAt). */
  projectedAt: z.date(),
});
export type ActivityEventDoc = z.infer<typeof activityEventDocSchema>;

/** Written by the comments endpoints (request path; Mongo-only write, no Postgres write in the same request). */
export const commentDocSchema = z.object({
  groupId: uuid,
  /** The LOGICAL expense id (expenses.expense_key), stable across edit revisions. */
  expenseKey: uuid,
  /** Reply target for threading; null for top-level comments. */
  parentId: z.string().nullable(),
  authorId: uuid,
  body: z.string().min(1).max(2000),
  createdAt: z.date(),
  editedAt: z.date().nullable(),
  /** Soft delete: body is blanked at read time, thread structure survives. */
  deletedAt: z.date().nullable(),
});
export type CommentDoc = z.infer<typeof commentDocSchema>;

/** Written ONLY by the audit projector. Expires via TTL index on createdAt. */
export const auditLogDocSchema = z.object({
  eventId: uuid,
  action: z.enum(EVENT_TYPES),
  actorId: uuid.nullable(),
  groupId: uuid.nullable(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
  requestId: z.string().nullable(),
  /** Redacted before/after summary. NEVER contains passwords, tokens or token hashes. */
  summary: z.object({
    before: z.record(z.string(), z.unknown()).optional(),
    after: z.record(z.string(), z.unknown()).optional(),
  }),
  /** BSON Date (required for TTL). */
  createdAt: z.date(),
});
export type AuditLogDoc = z.infer<typeof auditLogDocSchema>;
