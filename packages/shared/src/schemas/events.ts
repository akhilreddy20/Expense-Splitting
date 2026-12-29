import { z } from 'zod';
import { MEMBER_ROLES } from '../enums';

/**
 * Payload schemas for the Phase 1 event types (docs/design/phase-1-lld.md section 2.3).
 * Payloads never contain tokens, invite codes, hashes or passwords.
 */
const Uuid = z.string().uuid();
const Role = z.enum(MEMBER_ROLES);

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
    expiresAt: z.string().datetime(),
    maxUses: z.number().int().nullable(),
  }),
  'invite.revoked': z.object({ groupId: Uuid, inviteId: Uuid }),
} as const;

export type Phase1EventType = keyof typeof eventPayloadSchemas;
export type EventPayload<T extends Phase1EventType> = z.infer<(typeof eventPayloadSchemas)[T]>;

/** Request metadata stamped on every outbox payload for the audit projector. */
export const eventMetaSchema = z.object({
  requestId: z.string(),
  ip: z.string().nullable(),
  userAgent: z.string().nullable(),
});
export type EventMeta = z.infer<typeof eventMetaSchema>;
