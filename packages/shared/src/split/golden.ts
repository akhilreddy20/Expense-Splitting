/**
 * Worked examples with the expected shares. Run by the tests of packages/shared and of the app: if both agree with this
 * table, the preview on the phone equals the server's result. Generated once, then reviewed by hand; never regenerate
 * it to make a test pass.
 */
export interface GoldenCase {
  name: string;
  expenseKey: string;
  totalMinor: string;
  split: unknown;
  owed: Record<string, string>;
}

const A = 'a0000000-0000-4000-8000-00000000000a';
const B = 'b0000000-0000-4000-8000-00000000000b';
const C = 'c0000000-0000-4000-8000-00000000000c';
const D = 'd0000000-0000-4000-8000-00000000000d';
const K1 = '11111111-1111-4111-8111-111111111111';
const K2 = '22222222-2222-4222-8222-222222222222';

export const GOLDEN_SPLITS: GoldenCase[] = [
  {
    name: '100.00 between three',
    expenseKey: K1,
    totalMinor: '10000',
    split: { type: 'equal', participants: [A, B, C] },
    owed: { [A]: '3334', [B]: '3333', [C]: '3333' },
  },
  {
    name: 'the same bill as another expense',
    expenseKey: K2,
    totalMinor: '10000',
    split: { type: 'equal', participants: [A, B, C] },
    owed: { [A]: '3333', [B]: '3333', [C]: '3334' },
  },
  {
    name: 'nothing left over',
    expenseKey: K1,
    totalMinor: '9000',
    split: { type: 'equal', participants: [A, B, C] },
    owed: { [A]: '3000', [B]: '3000', [C]: '3000' },
  },
  {
    name: 'one paisa for three',
    expenseKey: K1,
    totalMinor: '1',
    split: { type: 'equal', participants: [A, B, C] },
    owed: { [A]: '1', [B]: '0', [C]: '0' },
  },
  {
    name: 'two paise for three',
    expenseKey: K1,
    totalMinor: '2',
    split: { type: 'equal', participants: [A, B, C] },
    owed: { [A]: '1', [B]: '1', [C]: '0' },
  },
  {
    name: 'one person pays for themselves',
    expenseKey: K1,
    totalMinor: '12345',
    split: { type: 'equal', participants: [A] },
    owed: { [A]: '12345' },
  },
  {
    name: 'four people, three left over',
    expenseKey: K1,
    totalMinor: '10003',
    split: { type: 'equal', participants: [A, B, C, D] },
    owed: { [A]: '2501', [B]: '2501', [C]: '2500', [D]: '2501' },
  },
  {
    name: 'input order does not matter',
    expenseKey: K1,
    totalMinor: '10000',
    split: { type: 'equal', participants: [C, B, A] },
    owed: { [C]: '3333', [B]: '3333', [A]: '3334' },
  },
  {
    name: 'exact amounts stay as typed',
    expenseKey: K1,
    totalMinor: '10000',
    split: {
      type: 'exact',
      shares: [
        { userId: A, amountMinor: '9999' },
        { userId: B, amountMinor: '1' },
      ],
    },
    owed: { [A]: '9999', [B]: '1' },
  },
  {
    name: '50 / 30 / 20 percent',
    expenseKey: K1,
    totalMinor: '10000',
    split: {
      type: 'percentage',
      shares: [
        { userId: A, basisPoints: 5000 },
        { userId: B, basisPoints: 3000 },
        { userId: C, basisPoints: 2000 },
      ],
    },
    owed: { [A]: '5000', [B]: '3000', [C]: '2000' },
  },
  {
    name: '33.33 / 33.33 / 33.34 percent',
    expenseKey: K1,
    totalMinor: '10000',
    split: {
      type: 'percentage',
      shares: [
        { userId: A, basisPoints: 3333 },
        { userId: B, basisPoints: 3333 },
        { userId: C, basisPoints: 3334 },
      ],
    },
    owed: { [A]: '3333', [B]: '3333', [C]: '3334' },
  },
  {
    name: '33.33 / 33.33 / 33.34 percent of 1.00',
    expenseKey: K1,
    totalMinor: '100',
    split: {
      type: 'percentage',
      shares: [
        { userId: A, basisPoints: 3333 },
        { userId: B, basisPoints: 3333 },
        { userId: C, basisPoints: 3334 },
      ],
    },
    owed: { [A]: '33', [B]: '33', [C]: '34' },
  },
  {
    name: '0.01 percent of a small bill',
    expenseKey: K1,
    totalMinor: '500',
    split: {
      type: 'percentage',
      shares: [
        { userId: A, basisPoints: 9999 },
        { userId: B, basisPoints: 1 },
      ],
    },
    owed: { [A]: '500', [B]: '0' },
  },
  {
    name: 'shares 2 : 1',
    expenseKey: K1,
    totalMinor: '10000',
    split: {
      type: 'shares',
      shares: [
        { userId: A, count: 2 },
        { userId: B, count: 1 },
      ],
    },
    owed: { [A]: '6667', [B]: '3333' },
  },
  {
    name: 'shares 1 : 2 : 4',
    expenseKey: K1,
    totalMinor: '10000',
    split: {
      type: 'shares',
      shares: [
        { userId: A, count: 1 },
        { userId: B, count: 2 },
        { userId: C, count: 4 },
      ],
    },
    owed: { [A]: '1429', [B]: '2857', [C]: '5714' },
  },
  {
    name: 'shares 1000 : 1',
    expenseKey: K2,
    totalMinor: '777',
    split: {
      type: 'shares',
      shares: [
        { userId: A, count: 1000 },
        { userId: B, count: 1 },
      ],
    },
    owed: { [A]: '776', [B]: '1' },
  },
  {
    name: 'the largest amount',
    expenseKey: K1,
    totalMinor: '100000000000',
    split: { type: 'equal', participants: [A, B, C] },
    owed: { [A]: '33333333334', [B]: '33333333333', [C]: '33333333333' },
  },
  {
    name: 'the largest amount in shares',
    expenseKey: K2,
    totalMinor: '100000000000',
    split: {
      type: 'shares',
      shares: [
        { userId: A, count: 3 },
        { userId: B, count: 7 },
        { userId: C, count: 9 },
        { userId: D, count: 13 },
      ],
    },
    owed: { [A]: '9375000000', [B]: '21875000000', [C]: '28125000000', [D]: '40625000000' },
  },
];
