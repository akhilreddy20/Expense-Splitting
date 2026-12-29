import type { MemberRole } from '@splitledger/shared';

export interface AuthContext {
  userId: string;
  sid: string;
}
export interface Membership {
  groupId: string;
  userId: string;
  role: MemberRole;
  archived: boolean;
}
