import type { CreateInviteResponse, EventMeta, GroupDto } from '@splitledger/shared';
import type { Tx, TxRunner } from '../db/postgres/tx';
import { AppError } from '../lib/errors';
import type { Clock } from '../lib/clock';
import {
  formatInviteCode,
  generateInviteCode,
  inviteCodeHash,
  normalizeInviteCode,
} from '../lib/inviteCode';
import type { GroupRepository } from '../repositories/GroupRepository';
import type { GroupSequenceRepository } from '../repositories/GroupSequenceRepository';
import type { InviteRepository, InviteSummary } from '../repositories/InviteRepository';
import type { MemberRepository } from '../repositories/MemberRepository';
import type { OutboxRepository } from '../repositories/OutboxRepository';
import { toGroupDto } from './dto';

const DAY_MS = 86_400_000;

export class InviteService {
  constructor(
    private readonly runTx: TxRunner,
    /** For single reads: one round trip instead of three (no BEGIN and COMMIT). */
    private readonly db: Tx,
    private readonly pepper: string,
    private readonly clock: Clock,
    private readonly invites: InviteRepository,
    private readonly groups: GroupRepository,
    private readonly members: MemberRepository,
    private readonly seqs: GroupSequenceRepository,
    private readonly outbox: OutboxRepository,
  ) {}

  /** The plaintext code exists only in this return value; the table holds an HMAC. */
  async create(
    groupId: string,
    userId: string,
    input: { expiresInDays: number; maxUses: number },
    meta: EventMeta,
  ): Promise<CreateInviteResponse> {
    const code = generateInviteCode();
    const expiresAt = new Date(this.clock.now().getTime() + input.expiresInDays * DAY_MS);
    const { id } = await this.runTx(async (tx) => {
      const inv = await this.invites.insert(tx, {
        groupId,
        codeHash: inviteCodeHash(code, this.pepper),
        createdBy: userId,
        expiresAt,
        maxUses: input.maxUses,
      });
      await this.outbox.append(tx, {
        type: 'invite.created',
        aggregateType: 'invite',
        aggregateId: inv.id,
        groupId,
        actorId: userId,
        payload: {
          groupId,
          inviteId: inv.id,
          expiresAt: expiresAt.toISOString(),
          maxUses: input.maxUses,
        },
        meta,
      });
      return inv;
    });
    return {
      id,
      code: formatInviteCode(code),
      expiresAt: expiresAt.toISOString(),
      maxUses: input.maxUses,
    };
  }

  list(groupId: string): Promise<InviteSummary[]> {
    return this.invites.listActive(this.db, groupId);
  }

  /** Idempotent. Holds only the leaf lock (level F). */
  async revoke(groupId: string, inviteId: string, userId: string, meta: EventMeta): Promise<void> {
    await this.runTx(async (tx) => {
      const revoked = await this.invites.revoke(tx, groupId, inviteId);
      if (revoked === null) throw new AppError('NOT_FOUND', 'Invite not found.');
      if (revoked) {
        await this.outbox.append(tx, {
          type: 'invite.revoked',
          aggregateType: 'invite',
          aggregateId: inviteId,
          groupId,
          actorId: userId,
          payload: { groupId, inviteId },
          meta,
        });
      }
    });
  }

  /** docs/design/phase-1-lld.md 4.3: find the group, take the group lock, then spend a use. */
  async accept(userId: string, rawCode: string, meta: EventMeta): Promise<GroupDto> {
    const invalid = () => new AppError('INVITE_INVALID', 'This invite is not valid.');
    const code = normalizeInviteCode(rawCode);
    if (!code) throw invalid();
    const hash = inviteCodeHash(code, this.pepper);

    return this.runTx(async (tx) => {
      const inv = await this.invites.findByHash(tx, hash);
      if (!inv) throw invalid();

      await this.seqs.lock(tx, inv.groupId); // level C
      if (await this.groups.isArchived(tx, inv.groupId)) throw invalid();
      const existing = await this.members.findActive(tx, inv.groupId, userId);
      if (existing) throw new AppError('ALREADY_MEMBER', 'You are already a member of this group.');

      if (!(await this.invites.consume(tx, inv.id))) throw invalid(); // level F

      await this.members.upsertActiveMember(tx, inv.groupId, userId);
      const seq = await this.seqs.allocate(tx, inv.groupId);
      await this.seqs.addChange(tx, {
        groupId: inv.groupId,
        seq,
        entityType: 'member',
        entityId: userId,
        op: 'create',
      });
      await this.outbox.append(tx, {
        type: 'member.joined',
        aggregateType: 'group',
        aggregateId: inv.groupId,
        groupId: inv.groupId,
        actorId: userId,
        payload: { groupId: inv.groupId, userId, via: 'invite', inviteId: inv.id },
        meta,
      });
      const row = await this.groups.getForMember(tx, inv.groupId, userId);
      return toGroupDto(row!);
    });
  }
}
