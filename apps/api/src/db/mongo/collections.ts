import type { Collection, Db, ObjectId } from 'mongodb';
import type { ActivityEventDoc, AuditLogDoc, CommentDoc } from './schemas';

export const COLLECTIONS = {
  activityEvents: 'activity_events',
  comments: 'comments',
  auditLogs: 'audit_logs',
} as const;

/**
 * Audit retention: 180 days. Security investigations (token reuse, suspicious membership changes) are
 * almost always done within weeks, and money history is permanent in PostgreSQL anyway (the ledger), so
 * the audit collection is a convenience trail, not the legal record. Revisit if compliance requires more.
 */
export const AUDIT_TTL_SECONDS = 180 * 24 * 60 * 60;

type WithId<T> = T & { _id: ObjectId };

export function collections(db: Db): {
  activityEvents: Collection<WithId<ActivityEventDoc>>;
  comments: Collection<WithId<CommentDoc>>;
  auditLogs: Collection<WithId<AuditLogDoc>>;
} {
  return {
    activityEvents: db.collection(COLLECTIONS.activityEvents),
    comments: db.collection(COLLECTIONS.comments),
    auditLogs: db.collection(COLLECTIONS.auditLogs),
  };
}

/**
 * Idempotent. Called at worker/API boot and by the smoke script.
 * Each index lists the query it serves (full rationale: docs/schema.md).
 */
export async function ensureMongoIndexes(db: Db): Promise<void> {
  const c = collections(db);

  await c.activityEvents.createIndexes([
    // Projection idempotency: updateOne({eventId}, {$setOnInsert}, {upsert:true}).
    { key: { eventId: 1 }, name: 'uq_eventId', unique: true },
    // Feed: find({groupId, (createdAt,_id) < cursor}).sort({createdAt:-1,_id:-1}).limit(n)
    // Equality field first, then the sort keys in sort order => no in-memory sort, bounded scan.
    { key: { groupId: 1, createdAt: -1, _id: -1 }, name: 'feed_by_group' },
  ]);

  await c.comments.createIndexes([
    // Thread: find({groupId, expenseKey}).sort({createdAt:1,_id:1}) with keyset pagination.
    { key: { groupId: 1, expenseKey: 1, createdAt: 1, _id: 1 }, name: 'thread_by_expense' },
  ]);

  await c.auditLogs.createIndexes([
    { key: { eventId: 1 }, name: 'uq_eventId', unique: true },
    // TTL: documents are removed ~AUDIT_TTL_SECONDS after createdAt (the monitor runs every 60 s).
    { key: { createdAt: 1 }, name: 'ttl_createdAt', expireAfterSeconds: AUDIT_TTL_SECONDS },
    // "What did this actor do recently?" (security investigations).
    { key: { actorId: 1, createdAt: -1 }, name: 'by_actor' },
    // "Audit trail of this group" (only documents that belong to a group).
    {
      key: { groupId: 1, createdAt: -1 },
      name: 'by_group',
      partialFilterExpression: { groupId: { $type: 'string' } },
    },
  ]);
}
