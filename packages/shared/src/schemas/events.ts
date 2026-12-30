import { z } from 'zod';
import { MEMBER_ROLES } from '../enums';
import { minorTextSchema } from '../money';
import { CATEGORIES, CHANGED_PARTS } from './expenses';

/**
 * Payload schemas for every event type that is emitted today (phase-1-lld.md 2.3, phase-2-lld.md 3).
 * Payloads never contain tokens, invite codes, hashes, passwords or email addresses. Amounts are decimal strings.
 */
const Uuid = z.uuid();
const Role = z.enum(MEMBER_ROLES);

const expenseFacts = {
  groupId: Uuid,
  expenseKey: Uuid,
  version: z.int().min(1),
  description: z.string(),
  currency: z.string().length(3),
  totalMinor: minorTextSchema,
  /** Everyone who paid or shares: the people a notification is about. */
  people: z.array(Uuid),
};
const expenseContent = {
  ...expenseFacts,
  category: z.enum(CATEGORIES).nullable(),
  expenseDate: z.iso.date(),
};

export const eventPayloadSchemas = {
  'auth.registered': z.object({ userId: Uuid }),
  'auth.login': z.object({ userId: Uuid, familyId: Uuid, deviceLabel: z.string().nullable() }),
  'auth.logout_all': z.object({ userId: Uuid, revokedFamilies: z.number().int().nonnegative() }),
  'auth.refresh_reuse_detected': z.object({
    userId: Uuid,
    familyId: Uuid,
    presentedTokenId: Uuid,
  }),
  'group.created': z.object({ groupId: Uuid, name: z.string(), currency: z.string().length(3) }),
  'group.archived': z.object({ groupId: Uuid }),
  'member.joined': z.object({
    groupId: Uuid,
    userId: Uuid,
    via: z.enum(['creator', 'invite']),
    inviteId: Uuid.optional(),
  }),
  'member.left': z.object({ groupId: Uuid, userId: Uuid, removedBy: Uuid.nullable() }),
  'member.role_changed': z.object({ groupId: Uuid, userId: Uuid, from: Role, to: Role }),
  'invite.created': z.object({
    groupId: Uuid,
    inviteId: Uuid,
    expiresAt: z.iso.datetime(),
    maxUses: z.number().int().nullable(),
  }),
  'invite.revoked': z.object({ groupId: Uuid, inviteId: Uuid }),
  'expense.created': z.object(expenseContent),
  'expense.edited': z.object({
    ...expenseContent,
    previousTotalMinor: minorTextSchema,
    changed: z.array(z.enum(CHANGED_PARTS)),
  }),
  'expense.deleted': z.object(expenseFacts),
} as const;

export type EmittedEventType = keyof typeof eventPayloadSchemas;
export type EventPayload<T extends EmittedEventType> = z.infer<(typeof eventPayloadSchemas)[T]>;

/** Request metadata stamped on every outbox payload for the audit projector. */
export const eventMetaSchema = z.object({
  requestId: z.string(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
});
export type EventMeta = z.infer<typeof eventMetaSchema>;
