import { z } from 'zod';
import { MEMBER_ROLES } from '../enums';
import { DisplayName, Uuid } from './auth';
import { singleLineText } from './text';

/** All have two minor-unit digits, so the Phase 0 money rules apply unchanged (decision D7). */
export const SUPPORTED_CURRENCIES = [
  'INR',
  'USD',
  'EUR',
  'GBP',
  'AED',
  'SGD',
  'AUD',
  'CAD',
] as const;
export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

export const GroupName = singleLineText(100);
export const Currency = z.enum(SUPPORTED_CURRENCIES);
export const RoleSchema = z.enum(MEMBER_ROLES);
const IsoDateTime = z.string().datetime();

export const createGroupRequestSchema = z.object({ name: GroupName, currency: Currency }).strict();
export type CreateGroupRequest = z.infer<typeof createGroupRequestSchema>;

/** Currency is immutable and deliberately not accepted here. */
export const updateGroupRequestSchema = z.object({ name: GroupName }).strict();
export type UpdateGroupRequest = z.infer<typeof updateGroupRequestSchema>;

export const groupDtoSchema = z.object({
  id: Uuid,
  name: GroupName,
  currency: Currency,
  createdAt: IsoDateTime,
  archivedAt: IsoDateTime.nullable(),
  myRole: RoleSchema,
  memberCount: z.number().int().nonnegative(),
});
export type GroupDto = z.infer<typeof groupDtoSchema>;

export const groupListResponseSchema = z.object({ items: z.array(groupDtoSchema) });

/** Never contains an email address. */
export const memberDtoSchema = z.object({
  userId: Uuid,
  displayName: DisplayName,
  role: RoleSchema,
  joinedAt: IsoDateTime,
});
export type MemberDto = z.infer<typeof memberDtoSchema>;
export const memberListResponseSchema = z.object({ items: z.array(memberDtoSchema) });

export const changeRoleRequestSchema = z.object({ role: RoleSchema }).strict();
export type ChangeRoleRequest = z.infer<typeof changeRoleRequestSchema>;

export const createInviteRequestSchema = z
  .object({
    expiresInDays: z.number().int().min(1).max(30).default(7),
    maxUses: z.number().int().min(1).max(100).default(20),
  })
  .strict();
export type CreateInviteRequest = z.infer<typeof createInviteRequestSchema>;

export const createInviteResponseSchema = z.object({
  id: Uuid,
  code: z.string(),
  expiresAt: IsoDateTime,
  maxUses: z.number().int(),
});
export type CreateInviteResponse = z.infer<typeof createInviteResponseSchema>;

export const inviteSummarySchema = z.object({
  id: Uuid,
  createdAt: IsoDateTime,
  expiresAt: IsoDateTime,
  maxUses: z.number().int().nullable(),
  useCount: z.number().int(),
});
export const inviteListResponseSchema = z.object({ items: z.array(inviteSummarySchema) });

export const acceptInviteRequestSchema = z.object({ code: z.string().min(1).max(40) }).strict();
export type AcceptInviteRequest = z.infer<typeof acceptInviteRequestSchema>;
export const acceptInviteResponseSchema = z.object({ group: groupDtoSchema });

export const groupIdParamsSchema = z.object({ groupId: Uuid });
export const memberParamsSchema = z.object({ groupId: Uuid, userId: Uuid });
export const inviteParamsSchema = z.object({ groupId: Uuid, inviteId: Uuid });
