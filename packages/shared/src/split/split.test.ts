import fc from 'fast-check';
import { MAX_AMOUNT_MINOR } from '../money';
import { splitSchema, type Split } from '../schemas/expenses';
import { checkExpenseInput, splitPeople } from './check';
import { allocate, computeShares, type Weighted } from './engine';
import { GOLDEN_SPLITS } from './golden';
import { tieHash } from './hash';

const total = fc.bigInt({ min: 1n, max: MAX_AMOUNT_MINOR });
const smallTotal = fc.bigInt({ min: 1n, max: 500n });
const seed = fc.uuid();
const people: fc.Arbitrary<Weighted[]> = fc
  .uniqueArray(fc.uuid(), { minLength: 1, maxLength: 30 })
  .chain((ids) =>
    fc.tuple(
      ...ids.map((userId) =>
        fc.bigInt({ min: 1n, max: 10_000n }).map((weight) => ({ userId, weight })),
      ),
    ),
  );
const sum = (xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);

describe('allocate', () => {
  it('property: shares sum to the total', () => {
    fc.assert(
      fc.property(fc.oneof(total, smallTotal), people, seed, (t, p, s) => {
        expect(sum(allocate(t, p, s).map((x) => x.owedMinor))).toBe(t);
      }),
      { numRuns: 2000 },
    );
  });

  it('property: each share is within one unit of the exact value, and exact if nothing is left over', () => {
    fc.assert(
      fc.property(fc.oneof(total, smallTotal), people, seed, (t, p, s) => {
        const w = sum(p.map((x) => x.weight));
        allocate(t, p, s).forEach((share, i) => {
          const diff = share.owedMinor * w - t * p[i]!.weight; // scaled by w, so no fractions
          expect(diff > -w && diff < w).toBe(true);
          if ((t * p[i]!.weight) % w === 0n) expect(diff).toBe(0n);
        });
      }),
      { numRuns: 2000 },
    );
  });

  it('property: the order of the input changes nothing', () => {
    fc.assert(
      fc.property(
        smallTotal,
        people.chain((p) =>
          fc.tuple(fc.constant(p), fc.shuffledSubarray(p, { minLength: p.length })),
        ),
        seed,
        (t, [p, shuffled], s) => {
          const byUser = (xs: Weighted[]) =>
            Object.fromEntries(allocate(t, xs, s).map((x) => [x.userId, x.owedMinor]));
          expect(byUser(shuffled)).toEqual(byUser(p));
        },
      ),
      { numRuns: 1000 },
    );
  });

  it('property: equal weights differ by at most one unit', () => {
    fc.assert(
      fc.property(total, people, seed, (t, p, s) => {
        const owed = allocate(
          t,
          p.map((x) => ({ ...x, weight: 1n })),
          s,
        ).map((x) => x.owedMinor);
        const min = owed.reduce((a, b) => (a < b ? a : b));
        const max = owed.reduce((a, b) => (a > b ? a : b));
        expect(max - min <= 1n).toBe(true);
      }),
    );
  });

  it('spreads the odd paisa: over 3,000 bills nobody of three gets more than 40% of them', () => {
    const three = ['a', 'b', 'c'].map((userId) => ({ userId, weight: 1n }));
    const hits = [0, 0, 0];
    for (let i = 0; i < 3000; i++) {
      allocate(10_000n, three, `bill-${i}`).forEach((s, k) => {
        if (s.owedMinor === 3334n) hits[k]!++;
      });
    }
    expect(hits.reduce((a, b) => a + b)).toBe(3000);
    expect(Math.max(...hits)).toBeLessThan(1200);
  });

  it('equal hashes fall back to the user id, so the result is always defined', () => {
    // a real collision, found by search
    const [first, second] = ['821c92ce-6727', 'e288d40c-4d10'] as const;
    expect(tieHash(`s:${first}`)).toBe(tieHash(`s:${second}`));
    for (const ids of [
      [first, second],
      [second, first],
    ]) {
      const owed = allocate(
        1n,
        ids.map((userId) => ({ userId, weight: 1n })),
        's',
      );
      expect(owed.find((o) => o.owedMinor === 1n)?.userId).toBe(first);
    }
  });
});

describe('computeShares', () => {
  it.each(GOLDEN_SPLITS)('golden: $name', ({ expenseKey, totalMinor, split, owed }) => {
    const shares = computeShares(expenseKey, BigInt(totalMinor), splitSchema.parse(split));
    expect(Object.fromEntries(shares.map((s) => [s.userId, s.owedMinor.toString()]))).toEqual(owed);
  });

  it('100 people and the largest amount', () => {
    const participants = Array.from(
      { length: 100 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    );
    const shares = computeShares(
      'k',
      MAX_AMOUNT_MINOR - 1n,
      splitSchema.parse({ type: 'equal', participants }),
    );
    expect(sum(shares.map((s) => s.owedMinor))).toBe(MAX_AMOUNT_MINOR - 1n);
  });
});

describe('checkExpenseInput', () => {
  const A = 'a0000000-0000-4000-8000-00000000000a';
  const B = 'b0000000-0000-4000-8000-00000000000b';
  const paid = (...m: bigint[]) => m.map((paidMinor, i) => ({ userId: [A, B][i]!, paidMinor }));
  const equal: Split = { type: 'equal', participants: [A, B] };
  const exact = (a: bigint, b: bigint): Split => ({
    type: 'exact',
    shares: [
      { userId: A, amountMinor: a },
      { userId: B, amountMinor: b },
    ],
  });
  const percent = (a: number, b: number): Split => ({
    type: 'percentage',
    shares: [
      { userId: A, basisPoints: a },
      { userId: B, basisPoints: b },
    ],
  });

  it.each<[string, bigint[], Split]>([
    ['one payer, equal', [100n], equal],
    ['two payers, exact', [60n, 40n], exact(99n, 1n)],
    ['percentage', [100n], percent(3333, 6667)],
    ['shares', [100n], { type: 'shares', shares: [{ userId: A, count: 7 }] }],
  ])('accepts %s', (_n, p, split) => {
    expect(checkExpenseInput({ totalMinor: 100n, payers: paid(...p), split })).toEqual({
      ok: true,
    });
  });

  it('reports the part and the difference', () => {
    const check = (p: bigint[], split: Split) =>
      checkExpenseInput({ totalMinor: 100n, payers: paid(...p), split });
    expect(check([60n, 39n], equal)).toEqual({
      ok: false,
      part: 'payers',
      expected: 100n,
      actual: 99n,
    });
    expect(check([100n], exact(50n, 51n))).toEqual({
      ok: false,
      part: 'split',
      expected: 100n,
      actual: 101n,
    });
    expect(check([100n], percent(5000, 4999))).toEqual({
      ok: false,
      part: 'split',
      expected: 10_000n,
      actual: 9_999n,
    });
  });

  it('splitPeople names everyone', () => {
    expect(splitPeople(equal)).toEqual([A, B]);
    expect(splitPeople(exact(1n, 2n))).toEqual([A, B]);
  });
});
