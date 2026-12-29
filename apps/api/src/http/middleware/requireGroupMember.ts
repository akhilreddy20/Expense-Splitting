import type { MemberRole } from '@splitledger/shared';
import type { RequestHandler } from 'express';
import type { Pool } from 'pg';
import { poolTx } from '../../db/postgres/tx';
import { AppError } from '../../lib/errors';
import type { MemberRepository } from '../../repositories/MemberRepository';

export interface GroupGuardOptions {
  roles?: MemberRole[];
  allowArchived?: boolean;
}

/**
 * The single authorization point for every /groups/:groupId route (ADR-012): one query, 404 for non-members
 * and former members (never reveals the group exists), 403 for the wrong role, 409 for writes to archived groups.
 */
export function requireGroupMember(
  pool: Pool,
  members: MemberRepository,
  opts: GroupGuardOptions = {},
): RequestHandler {
  return async (req, _res, next) => {
    try {
      const groupId = req.params.groupId as string;
      const m = await members.findActive(poolTx(pool), groupId, req.auth!.userId);
      if (!m) throw new AppError('NOT_FOUND', 'Group not found.');
      if (opts.roles && !opts.roles.includes(m.role))
        throw new AppError('FORBIDDEN_ROLE', 'You do not have permission to do this.');
      if (m.archived && !opts.allowArchived)
        throw new AppError('GROUP_ARCHIVED', 'This group is archived.');
      req.membership = m;
      next();
    } catch (err) {
      next(err);
    }
  };
}
