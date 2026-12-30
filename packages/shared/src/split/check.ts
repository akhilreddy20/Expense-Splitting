import type { Payer, Split } from '../schemas/expenses';

/** 100% in basis points. */
export const FULL_PERCENTAGE = 10_000n;

export type AddsUp =
  { ok: true } | { ok: false; part: 'payers' | 'split'; expected: bigint; actual: bigint };

const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);

/**
 * Do payers and split add up? The same answer in the app ("0.50 left to assign") and on the server (422).
 * For a percentage split, expected and actual are basis points; otherwise they are minor units.
 */
export function checkExpenseInput(input: {
  totalMinor: bigint;
  payers: readonly Payer[];
  split: Split;
}): AddsUp {
  const paid = sum(input.payers.map((p) => p.paidMinor));
  if (paid !== input.totalMinor) {
    return { ok: false, part: 'payers', expected: input.totalMinor, actual: paid };
  }
  const { split } = input;
  if (split.type === 'exact') {
    const actual = sum(split.shares.map((s) => s.amountMinor));
    if (actual !== input.totalMinor) {
      return { ok: false, part: 'split', expected: input.totalMinor, actual };
    }
  }
  if (split.type === 'percentage') {
    const actual = sum(split.shares.map((s) => BigInt(s.basisPoints)));
    if (actual !== FULL_PERCENTAGE) {
      return { ok: false, part: 'split', expected: FULL_PERCENTAGE, actual };
    }
  }
  return { ok: true };
}

/** Everyone the split names, in input order. */
export function splitPeople(split: Split): string[] {
  return split.type === 'equal' ? [...split.participants] : split.shares.map((s) => s.userId);
}
