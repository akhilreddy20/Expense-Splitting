import type { CreateGroupRequest, EventMeta, GroupDto } from '@splitledger/shared';
import type { Tx, TxRunner } from '../db/postgres/tx';
import { AppError } from '../lib/errors';
import type { BalanceRepository } from '../repositories/BalanceRepository';
import type { GroupRepository } from '../repositories/GroupRepository';
import type { GroupSequenceRepository } from '../repositories/GroupSequenceRepository';
import type { MemberRepository } from '../repositories/MemberRepository';
import type { OutboxRepository } from '../repositories/OutboxRepository';
import { toGroupDto } from './dto';

export class GroupService {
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

  /** Create group, owner member, sequence row (trigger), seq 1 change row and two outbox events, atomically. */
  async create(userId: string, input: CreateGroupRequest, meta: EventMeta): Promise<GroupDto> {
    return this.runTx(async (tx) => {
      const g = await this.groups.insert(tx, {
        name: input.name,
        currency: input.currency,
        createdBy: userId,
      });
      await this.members.insertOwner(tx, g.id, userId);
      const seq = await this.seqs.allocate(tx, g.id);
      await this.seqs.addChange(tx, {
        groupId: g.id,
        seq,
        entityType: 'member',
        entityId: userId,
        op: 'create',
      });
      await this.outbox.append(tx, {
        type: 'group.created',
        aggregateType: 'group',
        aggregateId: g.id,
        groupId: g.id,
        actorId: userId,
        payload: { groupId: g.id, name: input.name, currency: input.currency },
        meta,
      });
      await this.outbox.append(tx, {
        type: 'member.joined',
        aggregateType: 'group',
        aggregateId: g.id,
        groupId: g.id,
        actorId: userId,
        payload: { groupId: g.id, userId, via: 'creator' },
        meta,
      });
      const row = await this.groups.getForMember(tx, g.id, userId);
      return toGroupDto(row!);
    });
  }

  async list(userId: string): Promise<GroupDto[]> {
    const rows = await this.groups.listForUser(this.db, userId);
    return rows.map(toGroupDto);
  }

  async get(groupId: string, userId: string): Promise<GroupDto> {
    const row = await this.groups.getForMember(this.db, groupId, userId);
    if (!row) throw new AppError('NOT_FOUND', 'Group not found.');
    return toGroupDto(row);
  }

  async rename(groupId: string, userId: string, name: string): Promise<GroupDto> {
    return this.runTx(async (tx) => {
      // One guarded statement is atomic: zero rows means the group was archived.
      if (!(await this.groups.rename(tx, groupId, name)))
        throw new AppError('GROUP_ARCHIVED', 'This group is archived.');
      const row = await this.groups.getForMember(tx, groupId, userId);
      if (!row) throw new AppError('NOT_FOUND', 'Group not found.');
      return toGroupDto(row);
    });
  }

  /**
   * Takes the group lock first, so archive waits for any in-flight group writer. Idempotent.
   * Refused while anyone owes anything: an archived group accepts no writes, so nobody could settle or leave (D6).
   */
  async archive(groupId: string, userId: string, meta: EventMeta): Promise<void> {
    await this.runTx(async (tx) => {
      await this.seqs.lock(tx, groupId);
      if (await this.balances.anyOpen(tx, groupId)) {
        throw new AppError(
          'GROUP_HAS_BALANCES',
          'Settle all balances before archiving this group.',
        );
      }
      if (await this.groups.archive(tx, groupId)) {
        await this.outbox.append(tx, {
          type: 'group.archived',
          aggregateType: 'group',
          aggregateId: groupId,
          groupId,
          actorId: userId,
          payload: { groupId },
          meta,
        });
      }
    });
  }
}
