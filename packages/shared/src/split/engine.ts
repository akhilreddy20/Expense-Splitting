import type { Split } from '../schemas/expenses';
import { tieHash } from './hash';

export interface Weighted {
  userId: string;
  /** At least 1. Only the proportions matter. */
  weight: bigint;
}
export interface Share {
  userId: string;
  owedMinor: bigint;
}

/**
 * Largest remainder (docs/design/phase-2-lld.md 6.1): everybody gets their exact share rounded down, and the few units
 * left over go to the largest remainders, one each. The result always adds up to the total. Integers only.
 * Equal remainders are ordered by a hash of seed and user, so the odd paisa does not always hit the same person.
 */
export function allocate(
  totalMinor: bigint,
  people: readonly Weighted[],
  tieSeed: string,
): Share[] {
  const weights = people.reduce((sum, p) => sum + p.weight, 0n);
  const rows = people.map((p) => ({
    userId: p.userId,
    owedMinor: (totalMinor * p.weight) / weights,
    rest: (totalMinor * p.weight) % weights,
    tie: tieHash(`${tieSeed}:${p.userId}`),
  }));
  let left = totalMinor - rows.reduce((sum, r) => sum + r.owedMinor, 0n);
  const order = [...rows].sort((a, b) => {
    if (a.rest !== b.rest) return a.rest > b.rest ? -1 : 1;
    if (a.tie !== b.tie) return a.tie - b.tie;
    return a.userId < b.userId ? -1 : 1;
  });
  for (const row of order) {
    if (left === 0n) break;
    row.owedMinor += 1n;
    left -= 1n;
  }
  return rows.map(({ userId, owedMinor }) => ({ userId, owedMinor }));
}

/**
 * What everybody owes. The app calls it for the preview, the server for the decision. Expects input that adds up
 * (checkExpenseInput). The expense key is the seed, so preview, server and later edits agree.
 */
export function computeShares(expenseKey: string, totalMinor: bigint, split: Split): Share[] {
  switch (split.type) {
    case 'exact':
      return split.shares.map((s) => ({ userId: s.userId, owedMinor: s.amountMinor }));
    case 'equal':
      return allocate(
        totalMinor,
        split.participants.map((userId) => ({ userId, weight: 1n })),
        expenseKey,
      );
    case 'percentage':
      return allocate(
        totalMinor,
        split.shares.map((s) => ({ userId: s.userId, weight: BigInt(s.basisPoints) })),
        expenseKey,
      );
    case 'shares':
      return allocate(
        totalMinor,
        split.shares.map((s) => ({ userId: s.userId, weight: BigInt(s.count) })),
        expenseKey,
      );
  }
}
