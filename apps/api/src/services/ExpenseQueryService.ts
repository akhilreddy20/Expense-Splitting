import type {
  BalancesWire,
  ExpenseDetailWire,
  ExpenseListItemWire,
  ExpenseListWire,
} from '@splitledger/shared';
import type { Tx } from '../db/postgres/tx';
import { decodeCursor, encodeCursor } from '../lib/cursor';
import { AppError } from '../lib/errors';
import type { BalanceRepository } from '../repositories/BalanceRepository';
import type { ExpenseRepository, ListRow } from '../repositories/ExpenseRepository';
import { toExpenseDto } from './dto';
import { changedParts } from './expenseMath';

const toItem = (r: ListRow): ExpenseListItemWire => ({
  expenseKey: r.expenseKey,
  version: r.version,
  description: r.description,
  category: r.category,
  expenseDate: r.expenseDate,
  totalMinor: r.totalMinor.toString(),
  payerNames: r.payerNames.slice(0, 2),
  payerCount: r.payerNames.length,
  yourPaidMinor: r.yourPaidMinor.toString(),
  yourOwedMinor: r.yourOwedMinor.toString(),
});

/** Reads. One or two statements each, on a pooled connection without BEGIN and COMMIT. */
export class ExpenseQueryService {
  constructor(
    private readonly db: Tx,
    private readonly expenses: ExpenseRepository,
    private readonly balanceRepo: BalanceRepository,
  ) {}

  async list(
    groupId: string,
    userId: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<ExpenseListWire> {
    const after = cursor === undefined ? null : decodeCursor(cursor);
    // One row more than asked for tells us whether there is a next page.
    const rows = await this.expenses.page(this.db, { groupId, userId, after, limit: limit + 1 });
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return {
      items: items.map(toItem),
      nextCursor: rows.length > limit && last ? encodeCursor(last) : null,
    };
  }

  async detail(groupId: string, expenseKey: string): Promise<ExpenseDetailWire> {
    const { revisions, names } = await this.expenses.history(this.db, groupId, expenseKey);
    const current = revisions.at(-1);
    if (!current) throw new AppError('NOT_FOUND', 'Expense not found.');
    return {
      expense: toExpenseDto(current, names),
      history: revisions.map((r, i) => ({
        version: r.version,
        kind: r.kind,
        by: { userId: r.authorId, displayName: names.get(r.authorId)! },
        at: r.at.toISOString(),
        description: r.content.description,
        totalMinor: r.content.totalMinor.toString(),
        changed: r.kind === 'edit' ? changedParts(revisions[i - 1]!.content, r.content) : [],
      })),
    };
  }

  async balances(groupId: string): Promise<BalancesWire> {
    const r = await this.balanceRepo.list(this.db, groupId);
    if (!r) throw new AppError('NOT_FOUND', 'Group not found.');
    return {
      currency: r.currency as BalancesWire['currency'],
      items: r.items.map((x) => ({ ...x, balanceMinor: x.balanceMinor.toString() })),
    };
  }
}
