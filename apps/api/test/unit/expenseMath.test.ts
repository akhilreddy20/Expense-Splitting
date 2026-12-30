import { randomUUID } from 'node:crypto';
import type { ExpenseContent, Split } from '@splitledger/shared';
import fc from 'fast-check';
import {
  changedParts,
  delta,
  effectOf,
  emptied,
  entriesOf,
  peopleOf,
  toRevisionContent,
} from '../../src/services/expenseMath';

const KEY = 'd2c1a1de-0000-4000-8000-000000000001';
const PEOPLE = Array.from({ length: 6 }, () => randomUUID());

/** Any valid expense between up to six people. */
const expense = fc
  .record({
    payers: fc.uniqueArray(
      fc.record({ userId: fc.constantFrom(...PEOPLE), paidMinor: fc.bigInt(1n, 10n ** 10n) }),
      { minLength: 1, maxLength: 4, selector: (p) => p.userId },
    ),
    shares: fc.uniqueArray(
      fc.record({ userId: fc.constantFrom(...PEOPLE), count: fc.integer({ min: 1, max: 1000 }) }),
      { minLength: 1, maxLength: 6, selector: (s) => s.userId },
    ),
    equal: fc.boolean(),
  })
  .map(({ payers, shares, equal }): ExpenseContent => {
    const split: Split = equal
      ? { type: 'equal', participants: shares.map((s) => s.userId) }
      : { type: 'shares', shares };
    return {
      description: 'x',
      category: null,
      expenseDate: '2026-12-31',
      totalMinor: payers.reduce((sum, p) => sum + p.paidMinor, 0n),
      payers,
      split,
    };
  });
const total = (values: Iterable<bigint>) => [...values].reduce((a, b) => a + b, 0n);

describe('expenseMath', () => {
  it('property: entries sum to 0 and equal paid minus owed for every person', () => {
    fc.assert(
      fc.property(expense, (input) => {
        const c = toRevisionContent(KEY, input);
        const entries = entriesOf(c);
        expect(total(entries.map((e) => e.amountMinor))).toBe(0n);
        expect(entries.every((e) => e.amountMinor !== 0n)).toBe(true);
        for (const id of PEOPLE) {
          const paid = c.payers.find((p) => p.userId === id)?.paidMinor ?? 0n;
          const owes = c.shares.find((s) => s.userId === id)?.owedMinor ?? 0n;
          expect(effectOf(c).get(id) ?? 0n).toBe(paid - owes);
        }
      }),
    );
  });

  it('property: old + delta = new, and delta itself sums to 0 and has no zeros', () => {
    fc.assert(
      fc.property(expense, expense, (a, b) => {
        const before = effectOf(toRevisionContent(KEY, a));
        const after = effectOf(toRevisionContent(KEY, b));
        const d = delta(before, after);
        for (const id of PEOPLE)
          expect((before.get(id) ?? 0n) + (d.get(id) ?? 0n)).toBe(after.get(id) ?? 0n);
        expect(total(d.values())).toBe(0n);
        expect([...d.values()]).not.toContain(0n);
        expect(delta(after, after).size).toBe(0);
      }),
    );
  });

  it('property: deleting takes back exactly what the expense did', () => {
    fc.assert(
      fc.property(expense, (input) => {
        const c = toRevisionContent(KEY, input);
        const undo = delta(effectOf(c), effectOf(emptied(c)));
        for (const id of PEOPLE)
          expect((effectOf(c).get(id) ?? 0n) + (undo.get(id) ?? 0n)).toBe(0n);
      }),
    );
  });

  it('a share of zero (1 paisa for 3 people) makes no ledger entry but stays a participant', () => {
    const c = toRevisionContent(KEY, {
      description: 'x',
      category: null,
      expenseDate: '2026-12-31',
      totalMinor: 1n,
      payers: [{ userId: PEOPLE[0]!, paidMinor: 1n }],
      split: { type: 'equal', participants: PEOPLE.slice(0, 3) },
    });
    expect(entriesOf(c)).toHaveLength(2);
    expect(peopleOf(c).sort()).toEqual(PEOPLE.slice(0, 3).sort());
  });

  describe('changedParts', () => {
    const [ann, bob, cy] = PEOPLE as [string, string, string];
    const base: ExpenseContent = {
      description: 'Dinner',
      category: 'food',
      expenseDate: '2026-12-31',
      totalMinor: 300n,
      payers: [{ userId: ann, paidMinor: 300n }],
      split: { type: 'equal', participants: [ann, bob, cy] },
    };
    const twoPayers = [
      { userId: ann, paidMinor: 100n },
      { userId: bob, paidMinor: 200n },
    ];
    const exact = (a: bigint, b: bigint): Split => ({
      type: 'exact',
      shares: [
        { userId: ann, amountMinor: a },
        { userId: bob, amountMinor: b },
      ],
    });
    const weights = (a: number, b: number): Split => ({
      type: 'shares',
      shares: [
        { userId: ann, count: a },
        { userId: bob, count: b },
      ],
    });
    const compare = (a: Partial<ExpenseContent>, b: Partial<ExpenseContent>) =>
      changedParts(
        toRevisionContent(KEY, { ...base, ...a }),
        toRevisionContent(KEY, { ...base, ...b }),
      );

    it.each<[string, Partial<ExpenseContent>, Partial<ExpenseContent>, string[]]>([
      ['nothing', {}, {}, []],
      [
        'another order of people',
        {},
        { split: { type: 'equal', participants: [cy, ann, bob] } },
        [],
      ],
      ['another order of payers', { payers: twoPayers }, { payers: [...twoPayers].reverse() }, []],
      [
        'text and category',
        {},
        { description: 'Lunch', category: null },
        ['description', 'category'],
      ],
      ['date', {}, { expenseDate: '2026-12-30' }, ['date']],
      [
        'total with one payer',
        {},
        { totalMinor: 600n, payers: [{ userId: ann, paidMinor: 600n }] },
        ['amount'],
      ],
      ['who paid', {}, { payers: [{ userId: bob, paidMinor: 300n }] }, ['payers']],
      [
        'who paid how much',
        { payers: twoPayers },
        {
          payers: [
            { userId: ann, paidMinor: 200n },
            { userId: bob, paidMinor: 100n },
          ],
        },
        ['payers'],
      ],
      ['one more payer', {}, { payers: twoPayers }, ['payers']],
      ['who shares', {}, { split: { type: 'equal', participants: [ann, bob] } }, ['split']],
      [
        'split type, same result',
        { split: exact(150n, 150n) },
        { split: weights(1, 1) },
        ['split'],
      ],
      ['exact amounts', { split: exact(100n, 200n) }, { split: exact(200n, 100n) }, ['split']],
      ['weights', { split: weights(1, 2) }, { split: weights(2, 1) }, ['split']],
    ])('%s', (_name, a, b, changed) => {
      expect(compare(a, b)).toEqual(changed);
    });
  });
});
