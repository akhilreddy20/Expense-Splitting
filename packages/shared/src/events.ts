import { z } from 'zod';

/**
 * The outbox event envelope. One row in PostgreSQL `outbox` == one envelope.
 * Per-type payload schemas are designed in the phase that emits the event (Phase 1 auth/member events,
 * Phase 2 expense events, Phase 6 settlement events); Phase 0 fixes only the envelope and the routing.
 */
export const EVENT_TYPES = [
  // Group / membership (Phase 1)
  'group.created',
  'group.archived',
  'member.joined',
  'member.left',
  'member.role_changed',
  'invite.created',
  'invite.revoked',
  // Expenses (Phase 2)
  'expense.created',
  'expense.edited',
  'expense.deleted',
  // Settlements (Phase 6)
  'settlement.requested',
  'settlement.paid',
  'settlement.recorded',
  'settlement.failed',
  // Security (Phase 1)
  'auth.registered',
  'auth.login',
  'auth.logout_all',
  'auth.refresh_reuse_detected',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** Which consumers react to which event type. This table is the routing contract (docs/schema.md §Mongo). */
export const EVENT_ROUTING: Record<
  EventType,
  { activityFeed: boolean; auditLog: boolean; push: boolean }
> = {
  'group.created': { activityFeed: true, auditLog: false, push: false },
  'group.archived': { activityFeed: true, auditLog: true, push: false },
  'member.joined': { activityFeed: true, auditLog: true, push: false },
  'member.left': { activityFeed: true, auditLog: true, push: false },
  'member.role_changed': { activityFeed: true, auditLog: true, push: false },
  'invite.created': { activityFeed: false, auditLog: true, push: false },
  'invite.revoked': { activityFeed: false, auditLog: true, push: false },
  'expense.created': { activityFeed: true, auditLog: false, push: true },
  'expense.edited': { activityFeed: true, auditLog: false, push: true },
  'expense.deleted': { activityFeed: true, auditLog: false, push: true },
  'settlement.requested': { activityFeed: true, auditLog: true, push: true },
  'settlement.paid': { activityFeed: true, auditLog: true, push: true },
  'settlement.recorded': { activityFeed: true, auditLog: true, push: true },
  'settlement.failed': { activityFeed: true, auditLog: true, push: false },
  'auth.registered': { activityFeed: false, auditLog: true, push: false },
  'auth.login': { activityFeed: false, auditLog: true, push: false },
  'auth.logout_all': { activityFeed: false, auditLog: true, push: false },
  'auth.refresh_reuse_detected': { activityFeed: false, auditLog: true, push: false },
};

export const eventEnvelopeSchema = z.object({
  /** outbox.id: BullMQ job id, Mongo eventId. The idempotency key of every consumer. */
  eventId: z.string().uuid(),
  type: z.enum(EVENT_TYPES),
  schemaVersion: z.number().int().positive(),
  groupId: z.string().uuid().nullable(),
  actorId: z.string().uuid().nullable(),
  aggregateType: z.string().min(1),
  aggregateId: z.string().uuid(),
  /** When the business change committed (outbox.created_at), not when the event was projected. */
  occurredAt: z.coerce.date(),
  payload: z.record(z.unknown()),
  /** Correlation data propagated from the request: requestId, ip, userAgent. */
  meta: z
    .object({
      requestId: z.string().optional(),
      ip: z.string().optional(),
      userAgent: z.string().optional(),
    })
    .default({}),
});
export type EventEnvelope = z.infer<typeof eventEnvelopeSchema>;
