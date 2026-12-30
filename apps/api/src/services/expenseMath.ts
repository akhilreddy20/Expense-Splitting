import { computeShares, type ChangedPart, type ExpenseContent } from '@splitledger/shared';
import type { RevisionContent } from '../repositories/ExpenseRepository';
import type { LedgerEntry } from '../repositories/LedgerRepository';

/** Pure: everything about an expense that can be calculated without a database (phase-2-lld.md 6.3). */

/** Person to amount. Positive: the group owes them. */
export type Effect = ReadonlyMap<string, bigint>;

/** What the user entered, plus the shares the server calculates from it. */
export function toRevisionContent(expenseKey: string, input: ExpenseContent): RevisionContent {
  const typed = new Map<string, bigint>();
  if (input.split.type === 'percentage')
    for (const s of input.split.shares) typed.set(s.userId, BigInt(s.basisPoints));
  if (input.split.type === 'shares')
    for (const s of input.split.shares) typed.set(s.userId, BigInt(s.count));
  return {
    description: input.description,
    category: input.category,
    expenseDate: input.expenseDate,
    totalMinor: input.totalMinor,
    payers: input.payers,
    splitType: input.split.type,
    shares: computeShares(expenseKey, input.totalMinor, input.split).map((s) => ({
      ...s,
      input: typed.get(s.userId) ?? null,
    })),
  };
}

/** The content of a delete revision: it repeats what it deletes, without payers and shares. */
export function emptied(c: RevisionContent): RevisionContent {
  return { ...c, payers: [], shares: [] };
}

export function peopleOf(c: RevisionContent): string[] {
  return [...new Set([...c.payers.map((p) => p.userId), ...c.shares.map((s) => s.userId)])];
}

/** Paid is positive, owed is negative. Someone who paid and shares gets two entries, so the ledger stays readable. */
export function entriesOf(c: RevisionContent): LedgerEntry[] {
  return [
    ...c.payers.map((p) => ({ userId: p.userId, amountMinor: p.paidMinor })),
    ...c.shares
      .filter((s) => s.owedMinor > 0n)
      .map((s) => ({ userId: s.userId, amountMinor: -s.owedMinor })),
  ];
}

export function effectOf(c: RevisionContent): Effect {
  const sum = new Map<string, bigint>();
  for (const e of entriesOf(c)) sum.set(e.userId, (sum.get(e.userId) ?? 0n) + e.amountMinor);
  return sum;
}

/** What must be added to the balances to get from one revision to the next. People who are not affected are left out. */
export function delta(before: Effect, after: Effect): Effect {
  const out = new Map<string, bigint>();
  for (const userId of new Set([...before.keys(), ...after.keys()])) {
    const change = (after.get(userId) ?? 0n) - (before.get(userId) ?? 0n);
    if (change !== 0n) out.set(userId, change);
  }
  return out;
}

const sameMap = (a: Map<string, string>, b: Map<string, string>) =>
  a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);

/** A single payer always pays the total, so a new total alone does not count as "payers changed". */
const payerMap = (c: RevisionContent) =>
  new Map(c.payers.map((p) => [p.userId, c.payers.length === 1 ? 'all' : p.paidMinor.toString()]));
/** What was typed, not what was calculated: with the same people, a new total alone does not change an equal split. */
const splitMap = (c: RevisionContent) =>
  new Map(
    c.shares.map((s) => {
      if (c.splitType === 'exact') return [s.userId, s.owedMinor.toString()];
      return [s.userId, s.input?.toString() ?? ''];
    }),
  );

/** Empty means: nothing to save. */
export function changedParts(a: RevisionContent, b: RevisionContent): ChangedPart[] {
  const changed: ChangedPart[] = [];
  if (a.description !== b.description) changed.push('description');
  if (a.category !== b.category) changed.push('category');
  if (a.expenseDate !== b.expenseDate) changed.push('date');
  if (a.totalMinor !== b.totalMinor) changed.push('amount');
  if (!sameMap(payerMap(a), payerMap(b))) changed.push('payers');
  if (a.splitType !== b.splitType || !sameMap(splitMap(a), splitMap(b))) changed.push('split');
  return changed;
}
