import {
  computeShares,
  expenseDtoSchema,
  splitSchema,
  type CreateExpenseWire,
} from '@splitledger/shared';
import { GOLDEN_SPLITS } from '../../../packages/shared/src/split/golden';
import { dayText, fromDay, momentText, toDay } from '../src/expenses/days';
import { draftFrom, evaluate, newDraft, type Draft } from '../src/expenses/draft';
import { mergePages } from '../src/expenses/mergePages';
import { balanceText, leftText, list, myPart, paidText } from '../src/expenses/words';
import { newId } from '../src/ids';
import { USER, USER_B } from './fakes';
import { E, expense, item } from './server';

const CY = 'c0000000-0000-4000-8000-00000000000c';
const PEOPLE = [USER.id, USER_B.id, CY];
const [ann, bob] = [USER.id, USER_B.id];
const draft = (over: Partial<Draft> = {}): Draft => ({
  ...newDraft(ann, PEOPLE, '2026-12-31'),
  description: 'Dinner',
  total: '100',
  ...over,
});
const run = (over: Partial<Draft> = {}, people = PEOPLE) => evaluate(draft(over), people, E);

describe('split preview', () => {
  it.each(GOLDEN_SPLITS.map((g) => [g.name, g] as const))(
    'golden table, same code and same result as the server: %s',
    (_name, g) => {
      const shares = computeShares(g.expenseKey, BigInt(g.totalMinor), splitSchema.parse(g.split));
      expect(Object.fromEntries(shares.map((s) => [s.userId, s.owedMinor.toString()]))).toEqual(
        g.owed,
      );
    },
  );
});

describe('evaluate', () => {
  it('a new form: equal split between everybody, paid by me', () => {
    const r = run();
    expect(r.errors).toEqual({});
    expect(r.content).toEqual({
      description: 'Dinner',
      category: null,
      expenseDate: '2026-12-31',
      totalMinor: '10000',
      payers: [{ userId: ann, paidMinor: '10000' }],
      split: { type: 'equal', participants: PEOPLE },
    } satisfies Omit<CreateExpenseWire, 'expenseKey'>);
    expect(r.preview!.map((s) => s.owedMinor).reduce((a, b) => a + b)).toBe(10000n);
  });

  it('an empty form says what is missing, and has nothing to send', () => {
    const r = run({ description: ' ', total: '' });
    expect(Object.keys(r.errors).sort()).toEqual(['description', 'total']);
    expect([r.content, r.preview]).toEqual([null, null]);
  });

  it.each(['abc', '1.234', '-5', '0', '0.00', '1000000000.01', '1e3'])(
    'a total of "%s" is refused',
    (total) => {
      const r = run({ total });
      expect(r.errors.total).toEqual(expect.any(String));
      expect(r.content).toBeNull();
    },
  );

  it('exact amounts: tells what is left, in either direction, and is only complete at zero', () => {
    const left = (a: string, b: string) => {
      const r = run({ splitType: 'exact', exact: { [ann]: a, [bob]: b } });
      return [r.splitLeft, leftText(r.splitLeft, 'INR'), r.content !== null];
    };
    expect(left('60', '39.50')).toEqual([50n, '₹0.50 left to assign', false]);
    expect(left('60', '40,50')).toEqual([-50n, '₹0.50 too much', false]);
    expect(left('60', '40')).toEqual([0n, 'Everything is assigned.', true]);
  });

  it('percentages are basis points: 33.33 + 66.67', () => {
    const r = run({ splitType: 'percentage', percentage: { [ann]: '33.33', [bob]: '66.67' } });
    expect(r.content?.split).toEqual({
      type: 'percentage',
      shares: [
        { userId: ann, basisPoints: 3333 },
        { userId: bob, basisPoints: 6667 },
      ],
    });
    const short = run({ splitType: 'percentage', percentage: { [ann]: '33.33', [bob]: '66.6' } });
    expect(leftText(short.splitLeft, '%')).toBe('0.07% left to assign');
    const over = run({ splitType: 'percentage', percentage: { [ann]: '100.01' } });
    expect(over.unreadableShare).toEqual([ann]);
  });

  it('shares: whole numbers only; empty and 0 mean "not part of it"', () => {
    const r = run({ splitType: 'shares', shares: { [ann]: '2', [bob]: '1', [CY]: '0' } });
    expect(r.content?.split).toEqual({
      type: 'shares',
      shares: [
        { userId: ann, count: 2 },
        { userId: bob, count: 1 },
      ],
    });
    for (const bad of ['1.5', '1001', '-1', 'x'])
      expect(run({ splitType: 'shares', shares: { [ann]: bad } }).unreadableShare).toEqual([ann]);
  });

  it('several payers must add up to the total', () => {
    const r = run({ severalPayers: true, paid: { [ann]: '70', [bob]: '20' } });
    expect([r.payersLeft, r.content]).toEqual([1000n, null]);
    const done = run({ severalPayers: true, paid: { [ann]: '70', [bob]: '30' } });
    expect(done.content?.payers).toEqual([
      { userId: ann, paidMinor: '7000' },
      { userId: bob, paidMinor: '3000' },
    ]);
  });

  it('someone who leaves the group while the form is open disappears from it', () => {
    const r = run({}, [ann, bob]);
    expect(r.content?.split).toEqual({ type: 'equal', participants: [ann, bob] });
    expect(run({ payer: CY }, [ann, bob]).errors.payers).toBe('Choose who paid.');
  });

  it('nobody selected is an error, not a division by zero', () => {
    expect(run({ equal: [] })).toMatchObject({ content: null, preview: null });
    expect(run({ splitType: 'shares', shares: {} }).errors.split).toEqual(expect.any(String));
  });
});

describe('draftFrom', () => {
  const people = [ann, bob];
  const who = { userId: ann, displayName: 'Ann' };
  const other = { userId: bob, displayName: 'Bob' };
  const two = (
    type: 'exact' | 'percentage' | 'shares',
    a: [string, string | null],
    b: typeof a,
  ) => ({
    type,
    shares: [
      { ...who, owedMinor: a[0], input: a[1] },
      { ...other, owedMinor: b[0], input: b[1] },
    ],
  });

  it.each([
    ['equal', expense(), { type: 'equal', participants: people }],
    [
      'exact',
      expense({ split: two('exact', ['1', null], ['9999', null]) }),
      {
        type: 'exact',
        shares: [
          { userId: ann, amountMinor: '1' },
          { userId: bob, amountMinor: '9999' },
        ],
      },
    ],
    [
      'percentage',
      expense({ split: two('percentage', ['5', '5'], ['9995', '9995']) }),
      {
        type: 'percentage',
        shares: [
          { userId: ann, basisPoints: 5 },
          { userId: bob, basisPoints: 9995 },
        ],
      },
    ],
    [
      'shares',
      expense({ split: two('shares', ['2500', '1'], ['7500', '3']) }),
      {
        type: 'shares',
        shares: [
          { userId: ann, count: 1 },
          { userId: bob, count: 3 },
        ],
      },
    ],
  ])('opening %s and saving without a change sends the same content', (_type, wire, split) => {
    const e = expenseDtoSchema.parse(wire);
    const r = evaluate(draftFrom(e), people, e.expenseKey);
    expect(r.content).toEqual({
      description: 'Dinner',
      category: 'food',
      expenseDate: '2026-12-31',
      totalMinor: '10000',
      payers: [{ userId: ann, paidMinor: '10000' }],
      split,
    });
    expect(r.preview!.map((s) => s.owedMinor.toString())).toEqual(
      e.split.shares.map((s) => s.owedMinor.toString()),
    );
  });

  it('several payers come back as typed amounts', () => {
    const e = expenseDtoSchema.parse(
      expense({
        payers: [
          { ...who, paidMinor: '2550' },
          { ...other, paidMinor: '7450' },
        ],
      }),
    );
    expect(draftFrom(e)).toMatchObject({
      severalPayers: true,
      paid: { [ann]: '25.50', [bob]: '74.50' },
    });
  });
});

describe('words', () => {
  const wire = (over: Parameters<typeof item>[0]) => {
    const i = item(over);
    return {
      ...i,
      totalMinor: BigInt(i.totalMinor),
      yourPaidMinor: BigInt(i.yourPaidMinor),
      yourOwedMinor: BigInt(i.yourOwedMinor),
    };
  };
  it('says what an expense means for me', () => {
    const part = (paid: string, owed: string) =>
      myPart(wire({ yourPaidMinor: paid, yourOwedMinor: owed }), 'INR').text;
    expect(part('12345678', '0')).toBe('you lent ₹1,23,456.78');
    expect(part('0', '50')).toBe('you owe ₹0.50');
    expect(part('50', '50')).toBe('you are even');
    expect(part('0', '0')).toBe('not involved');
  });
  it('says who paid', () => {
    const paid = (over: Parameters<typeof item>[0]) =>
      paidText(wire({ totalMinor: '300', yourPaidMinor: '0', ...over }), 'EUR');
    expect(paid({ payerNames: ['Ann'], yourPaidMinor: '300' })).toBe('You paid €3.00');
    expect(paid({ payerNames: ['Bob'] })).toBe('Bob paid €3.00');
    expect(paid({ payerNames: ['Ann', 'Bob'], payerCount: 2 })).toBe('Ann and Bob paid €3.00');
    expect(paid({ payerNames: ['Ann', 'Bob'], payerCount: 5 })).toBe(
      'Ann, Bob and 3 more paid €3.00',
    );
  });
  it('balances and lists', () => {
    expect(balanceText(-5n, 'INR', 'you')).toBe('You owe ₹0.05');
    expect(balanceText(5n, 'INR', 'other')).toBe('gets back ₹0.05');
    expect(balanceText(0n, 'INR', 'other')).toBe('settled up');
    expect([list([]), list(['a']), list(['a', 'b', 'c'])]).toEqual(['', 'a', 'a, b and c']);
    expect(leftText(null, 'INR')).toBe('Enter the total first.');
  });
});

describe('days', () => {
  // Other time zones: apps/api/test/integration/timeZones.test.ts, which can start a process per zone.
  it('a day stays the same day, to the picker and back', () => {
    for (const day of ['2026-01-01', '2026-02-28', '2028-02-29', '2026-12-31'])
      expect(toDay(fromDay(day))).toBe(day);
  });

  it('days and moments in words', () => {
    // late in the evening is still today, whatever time it is in London
    expect(toDay(new Date(2026, 11, 31, 23, 59))).toBe('2026-12-31');
    expect(toDay(new Date(2026, 11, 31, 0, 1))).toBe('2026-12-31');
    expect(dayText('2026-12-31')).toBe('31 Dec 2026');
    expect(momentText(new Date(2026, 0, 5, 9, 7).toISOString())).toBe('5 Jan 2026, 09:07');
  });
});

describe('mergePages', () => {
  it('shows an expense once, in its newest version, if it moved between two pages', () => {
    const a = item({ expenseKey: E, version: 1, description: 'old' });
    const b = item({ expenseKey: G2, description: 'other' });
    const moved = item({ expenseKey: E, version: 2, description: 'new' });
    const pages = [{ items: [a, b] }, { items: [moved] }] as never;
    expect(mergePages(pages).map((i) => i.description)).toEqual(['new', 'other']);
  });
  const G2 = '8b3e3d2a-2f4b-4c75-9c2a-7d2b8a2d9e33';
});

describe('newId', () => {
  it('makes valid random version 4 UUIDs', () => {
    const ids = Array.from({ length: 1000 }, newId);
    for (const id of ids)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(new Set(ids).size).toBe(1000);
  });
});
