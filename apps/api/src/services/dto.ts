import type { GroupDto, MemberDto } from '@splitledger/shared';
import type { GroupRow } from '../repositories/GroupRepository';
import type { MemberRow } from '../repositories/MemberRepository';

export const toGroupDto = (g: GroupRow): GroupDto => ({
  id: g.id,
  name: g.name,
  currency: g.currency as GroupDto['currency'],
  createdAt: g.createdAt.toISOString(),
  archivedAt: g.archivedAt ? g.archivedAt.toISOString() : null,
  myRole: g.myRole,
  memberCount: g.memberCount,
});

export const toMemberDto = (m: MemberRow): MemberDto => ({
  userId: m.userId,
  displayName: m.displayName,
  role: m.role,
  joinedAt: m.joinedAt.toISOString(),
});
