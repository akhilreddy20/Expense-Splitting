import type { EventMeta, MemberDto, MemberRole } from '@splitledger/shared';
import type { Tx, TxRunner } from '../db/postgres/tx';
import { AppError } from '../lib/errors';
import type { BalanceRepository } from '../repositories/BalanceRepository';
import type { GroupRepository } from '../repositories/GroupRepository';
import type { GroupSequenceRepository } from '../repositories/GroupSequenceRepository';
import type { MemberRepository } from '../repositories/MemberRepository';
import type { OutboxRepository } from '../repositories/OutboxRepository';
import { toMemberDto } from './dto';

export class MembershipService {
  constructor(
    private readonly runTx: TxRunner,
    /** For single reads: one round trip instead of three (no BEGIN and COMMIT). */
    private readonly db: Tx,
    private readonly groups: GroupRepository,
    private readonly members: MemberRepository,
    private readonly seqs: GroupSequenceRepository,
    private readonly balances: BalanceRepository,
    private readonly outbox: OutboxRepository,
  ) {}

  async list(groupId: string): Promise<MemberDto[]> {
    const rows = await this.members.listActive(this.db, groupId);
    return rows.map(toMemberDto);
  }

  /** Lock order: C (group sequence) then D (members, ascending user_id). docs/design/phase-1-lld.md 6.4. */
  private async lockGroup(tx: Tx, groupId: string) {
    await this.seqs.lock(tx, groupId);
    return this.members.lockActive(tx, groupId);
  }

  async changeRole(
    groupId: string,
    actorId: string,
    targetId: string,
    newRole: MemberRole,
    meta: EventMeta,
  ): Promise<MemberDto> {
    return this.runTx(async (tx) => {
      const locked = await this.lockGroup(tx, groupId);
      const actor = locked.find((m) => m.userId === actorId);
      if (!actor) throw new AppError('NOT_FOUND', 'Group not found.');
      if (actor.role !== 'owner')
        throw new AppError('FORBIDDEN_ROLE', 'Only an owner can do this.');
      if (await this.groups.isArchived(tx, groupId))
        throw new AppError('GROUP_ARCHIVED', 'This group is archived.');

      const target = locked.find((m) => m.userId === targetId);
      if (!target) throw new AppError('NOT_FOUND', 'Member not found.');

      if (target.role !== newRole) {
        const owners = locked.filter((m) => m.role === 'owner');
        if (newRole === 'member' && owners.length === 1) {
          throw new AppError('LAST_OWNER', 'A group must keep at least one owner.');
        }
        await this.members.setRole(tx, groupId, targetId, newRole);
        const seq = await this.seqs.allocate(tx, groupId);
        await this.seqs.addChange(tx, {
          groupId,
          seq,
          entityType: 'member',
          entityId: targetId,
          op: 'update',
        });
        await this.outbox.append(tx, {
          type: 'member.role_changed',
          aggregateType: 'group',
          aggregateId: groupId,
          groupId,
          actorId,
          payload: { groupId, userId: targetId, from: target.role, to: newRole },
          meta,
        });
      }
      const row = await this.members.getActive(tx, groupId, targetId);
      return toMemberDto(row!);
    });
  }

  /** Owner removes anyone, a member removes only self (leave). Self-leave works in archived groups. */
  async remove(groupId: string, actorId: string, targetId: string, meta: EventMeta): Promise<void> {
    await this.runTx(async (tx) => {
      const locked = await this.lockGroup(tx, groupId);
      const actor = locked.find((m) => m.userId === actorId);
      if (!actor) throw new AppError('NOT_FOUND', 'Group not found.');
      const selfLeave = actorId === targetId;
      if (!selfLeave && actor.role !== 'owner')
        throw new AppError('FORBIDDEN_ROLE', 'Only an owner can remove members.');
      if (!selfLeave && (await this.groups.isArchived(tx, groupId))) {
        throw new AppError('GROUP_ARCHIVED', 'This group is archived.');
      }

      const target = locked.find((m) => m.userId === targetId);
      if (!target) throw new AppError('NOT_FOUND', 'Member not found.');
      if (target.role === 'owner' && locked.filter((m) => m.role === 'owner').length === 1) {
        throw new AppError('LAST_OWNER', 'A group must keep at least one owner.');
      }
      if ((await this.balances.get(tx, groupId, targetId)) !== 0n) {
        throw new AppError(
          'MEMBER_HAS_BALANCE',
          'Settle up before leaving: this member has an outstanding balance.',
        );
      }

      await this.members.markLeft(tx, groupId, targetId);
      const seq = await this.seqs.allocate(tx, groupId);
      await this.seqs.addChange(tx, {
        groupId,
        seq,
        entityType: 'member',
        entityId: targetId,
        op: 'delete',
      });
      await this.outbox.append(tx, {
        type: 'member.left',
        aggregateType: 'group',
        aggregateId: groupId,
        groupId,
        actorId,
        payload: { groupId, userId: targetId, removedBy: selfLeave ? null : actorId },
        meta,
      });
    });
  }
}
