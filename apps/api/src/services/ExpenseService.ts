import {
  checkExpenseInput,
  type CreateExpenseRequest,
  type EditExpenseRequest,
  type EventMeta,
  type ExpenseContent,
  type ExpenseWire,
} from '@splitledger/shared';
import type { Logger } from 'pino';
import type { Tx, TxRunner } from '../db/postgres/tx';
import type { Clock } from '../lib/clock';
import { AppError } from '../lib/errors';
import type { BalanceRepository } from '../repositories/BalanceRepository';
import type {
  ExpenseRepository,
  Revision,
  RevisionContent,
  RevisionKind,
  WriteView,
} from '../repositories/ExpenseRepository';
import type { GroupSequenceRepository } from '../repositories/GroupSequenceRepository';
import type { IdempotencyRef, IdempotencyRepository } from '../repositories/IdempotencyRepository';
import type { LedgerRepository } from '../repositories/LedgerRepository';
import type { OutboxRepository } from '../repositories/OutboxRepository';
import { toExpenseDto } from './dto';
import {
  changedParts,
  delta,
  effectOf,
  emptied,
  entriesOf,
  peopleOf,
  toRevisionContent,
} from './expenseMath';

const DAY_MS = 86_400_000;

export interface WriteContext {
  userId: string;
  idempotency: IdempotencyRef;
  meta: EventMeta;
}

export interface Outcome {
  status: number;
  body: ExpenseWire;
  /** The work was done by an earlier request with the same key. */
  replayed: boolean;
}

/** One write, before we know whether it is new or a repeat. */
interface Operation {
  kind: RevisionKind;
  groupId: string;
  expenseKey: string;
  status: number;
  /** Null for a delete. */
  content: RevisionContent | null;
  run: (tx: Tx, view: WriteView) => Promise<Revision>;
}

const nameMap = (view: WriteView) =>
  new Map([...view.people].map(([id, p]) => [id, p.displayName]));

/**
 * Create, edit and delete. The arithmetic is pure (expenseMath, split engine), the SQL lives in the repositories;
 * this class puts the steps in order inside one transaction (phase-2-lld.md section 7).
 * Lock order: idempotency key, group, balances (ADR-005).
 */
export class ExpenseService {
  constructor(
    private readonly runTx: TxRunner,
    private readonly clock: Clock,
    private readonly idempotency: IdempotencyRepository,
    private readonly expenses: ExpenseRepository,
    private readonly ledger: LedgerRepository,
    private readonly balances: BalanceRepository,
    private readonly seqs: GroupSequenceRepository,
    private readonly outbox: OutboxRepository,
    private readonly logger: Logger,
  ) {}

  async create(ctx: WriteContext, groupId: string, input: CreateExpenseRequest): Promise<Outcome> {
    const { expenseKey } = input;
    const content = this.calculate(expenseKey, input);
    return this.execute(ctx, {
      kind: 'create',
      groupId,
      expenseKey,
      status: 201,
      content,
      run: async (tx, view) => {
        this.requireActive(view, peopleOf(content));
        return this.append(tx, ctx, view, { kind: 'create', groupId, expenseKey, content }, null);
      },
    });
  }

  async edit(
    ctx: WriteContext,
    groupId: string,
    expenseKey: string,
    input: EditExpenseRequest,
  ): Promise<Outcome> {
    const content = this.calculate(expenseKey, input);
    return this.execute(ctx, {
      kind: 'edit',
      groupId,
      expenseKey,
      status: 200,
      content,
      run: async (tx, view) => {
        const current = await this.requireCurrent(tx, groupId, expenseKey, input.baseVersion);
        if (changedParts(current.content, content).length === 0) return current;
        const before = new Set(peopleOf(current.content));
        this.requireActive(
          view,
          peopleOf(content).filter((id) => !before.has(id)),
        );
        return this.append(tx, ctx, view, { kind: 'edit', groupId, expenseKey, content }, current);
      },
    });
  }

  async remove(
    ctx: WriteContext,
    groupId: string,
    expenseKey: string,
    baseVersion: number,
  ): Promise<Outcome> {
    return this.execute(ctx, {
      kind: 'delete',
      groupId,
      expenseKey,
      status: 200,
      content: null,
      run: async (tx, view) => {
        const current = await this.requireCurrent(tx, groupId, expenseKey, baseVersion);
        const content = emptied(current.content);
        return this.append(
          tx,
          ctx,
          view,
          { kind: 'delete', groupId, expenseKey, content },
          current,
        );
      },
    });
  }

  /** Everything that can be refused without the database. */
  private calculate(expenseKey: string, input: ExpenseContent): RevisionContent {
    // One day ahead, because it is already tomorrow for somebody in Auckland.
    const latest = new Date(this.clock.now().getTime() + DAY_MS).toISOString().slice(0, 10);
    if (input.expenseDate > latest) {
      throw new AppError('VALIDATION_FAILED', 'Some fields are invalid.', {
        fields: { expenseDate: 'The date is in the future.' },
      });
    }
    const sum = checkExpenseInput(input);
    if (!sum.ok) {
      throw new AppError('UNBALANCED_SPLIT', 'The amounts do not add up to the total.', {
        part: sum.part,
        expectedMinor: sum.expected.toString(),
        actualMinor: sum.actual.toString(),
      });
    }
    return toRevisionContent(expenseKey, input);
  }

  /** The frame around every write: claim the key, take the lock, look again, do the work, store the answer. */
  private async execute(ctx: WriteContext, op: Operation): Promise<Outcome> {
    const outcome = await this.runTx(async (tx): Promise<Outcome> => {
      const stored = await this.idempotency.claim(tx, ctx.userId, ctx.idempotency);
      if (stored) {
        if (!stored.sameRequest) throw this.keyReused();
        return { status: stored.status, body: stored.body as ExpenseWire, replayed: true };
      }

      await this.seqs.lock(tx, op.groupId);
      // Read under the lock: since the guard ran, the caller may have been removed or the group archived.
      const view = await this.expenses.writeView(tx, {
        groupId: op.groupId,
        userId: ctx.userId,
        opId: ctx.idempotency.key,
      });
      if (!view?.people.get(ctx.userId)?.active) {
        throw new AppError('NOT_FOUND', 'Group not found.');
      }

      let revision: Revision;
      if (view.doneRevisionId) {
        revision = await this.sameOperation(tx, view.doneRevisionId, op);
      } else {
        if (view.archived) throw new AppError('GROUP_ARCHIVED', 'This group is archived.');
        revision = await op.run(tx, view);
      }
      const body = toExpenseDto(revision, nameMap(view));
      await this.idempotency.answer(tx, ctx.userId, ctx.idempotency.key, op.status, body);
      return { status: op.status, body, replayed: view.doneRevisionId !== null };
    });
    this.logger.info(
      {
        groupId: op.groupId,
        expenseKey: op.expenseKey,
        operation: op.kind,
        version: outcome.body.version,
        replayed: outcome.replayed,
        people: outcome.body.split.shares.length,
      },
      'expense written',
    );
    return outcome;
  }

  /** The key was purged after 7 days, but the revision it created is still there: answer from it, never write twice. */
  private async sameOperation(tx: Tx, revisionId: string, op: Operation): Promise<Revision> {
    const done = await this.expenses.byId(tx, revisionId);
    const same =
      done.kind === op.kind &&
      done.groupId === op.groupId &&
      done.expenseKey === op.expenseKey &&
      (op.content === null || changedParts(done.content, op.content).length === 0);
    if (!same) throw this.keyReused();
    return done;
  }

  private async requireCurrent(
    tx: Tx,
    groupId: string,
    expenseKey: string,
    baseVersion: number,
  ): Promise<Revision> {
    const current = await this.expenses.current(tx, groupId, expenseKey);
    if (!current) throw new AppError('NOT_FOUND', 'Expense not found.');
    if (current.kind === 'delete')
      throw new AppError('EXPENSE_DELETED', 'This expense was deleted.');
    if (current.version !== baseVersion) {
      throw new AppError('EXPENSE_VERSION_CONFLICT', 'Somebody changed this expense.', {
        currentVersion: current.version,
      });
    }
    return current;
  }

  private requireActive(view: WriteView, userIds: string[]): void {
    const missing = userIds.filter((id) => !view.people.get(id)?.active);
    if (missing.length > 0) {
      throw new AppError('PARTICIPANT_NOT_MEMBER', 'Someone is not in this group.', {
        userIds: missing,
      });
    }
  }

  /** The one place that writes money: revision, ledger, balances, change row and event, all with one sequence number. */
  private async append(
    tx: Tx,
    ctx: WriteContext,
    view: WriteView,
    next: Pick<Revision, 'kind' | 'groupId' | 'expenseKey' | 'content'>,
    previous: Revision | null,
  ): Promise<Revision> {
    const { groupId, expenseKey, kind, content } = next;
    const { currency } = view;
    const change = delta(
      previous ? effectOf(previous.content) : new Map<string, bigint>(),
      effectOf(content),
    );
    // People who left did so with a balance of zero. A change must not give them a debt they cannot see (D4).
    const left = [...change.keys()].filter((id) => !view.people.get(id)?.active);
    if (left.length > 0) {
      throw new AppError('MEMBER_LEFT', 'This would change the balance of someone who left.', {
        names: left.map((id) => view.people.get(id)?.displayName),
      });
    }

    const seq = await this.seqs.allocate(tx, groupId);
    const version = (previous?.version ?? 0) + 1;
    const firstSeq = previous?.firstSeq ?? seq;
    const { id, at } = await this.expenses.insertRevision(tx, {
      groupId,
      expenseKey,
      version,
      kind,
      supersedesId: previous?.id ?? null,
      currency,
      content,
      authorId: ctx.userId,
      opId: ctx.idempotency.key,
      seq,
      firstSeq,
    });
    if (previous) {
      await this.expenses.pointToSuccessor(tx, previous.id, id);
      await this.ledger.reverse(tx, { groupId, expenseId: previous.id, seq });
    }
    if (kind !== 'delete') {
      const entries = entriesOf(content);
      await this.ledger.post(tx, { groupId, expenseId: id, currency, seq, entries });
    }
    await this.balances.apply(tx, { groupId, currency, seq, deltas: change });
    await this.seqs.addChange(tx, {
      groupId,
      seq,
      entityType: 'expense',
      entityId: expenseKey,
      op: kind === 'edit' ? 'update' : kind,
    });
    const revision: Revision = {
      ...next,
      id,
      version,
      currency,
      authorId: ctx.userId,
      at,
      firstSeq,
      firstAuthorId: previous?.firstAuthorId ?? ctx.userId,
      firstAt: previous?.firstAt ?? at,
    };
    await this.publish(tx, ctx, revision, previous);
    return revision;
  }

  private async publish(
    tx: Tx,
    ctx: WriteContext,
    revision: Revision,
    previous: Revision | null,
  ): Promise<void> {
    const { groupId, expenseKey, version, currency, content } = revision;
    const about = {
      aggregateType: 'expense',
      aggregateId: expenseKey,
      groupId,
      actorId: ctx.userId,
      meta: ctx.meta,
    } as const;
    const facts = {
      groupId,
      expenseKey,
      version,
      currency,
      description: content.description,
      totalMinor: content.totalMinor.toString(),
      // After an edit or delete, people who are no longer part of the expense want to know as well.
      people: [...new Set([...peopleOf(content), ...(previous ? peopleOf(previous.content) : [])])],
    };
    const details = { ...facts, category: content.category, expenseDate: content.expenseDate };
    if (!previous) {
      await this.outbox.append(tx, { ...about, type: 'expense.created', payload: details });
    } else if (revision.kind === 'edit') {
      await this.outbox.append(tx, {
        ...about,
        type: 'expense.edited',
        payload: {
          ...details,
          previousTotalMinor: previous.content.totalMinor.toString(),
          changed: changedParts(previous.content, content),
        },
      });
    } else {
      await this.outbox.append(tx, { ...about, type: 'expense.deleted', payload: facts });
    }
  }

  private keyReused(): AppError {
    return new AppError(
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was already used for a different request.',
    );
  }
}
