import type {
  BalancesWire,
  ExpenseDetailWire,
  ExpenseListItemWire,
  ExpenseWire,
  GroupDto,
  MemberDto,
} from '@splitledger/shared';
import { USER, USER_B, type Call, type Reply } from './fakes';

/** Answers for a group of two, Ann (me) and Bob. Tests replace single routes. */
export const G = '6f1c1b0e-0d2f-4a53-9a0e-5b0f6e0b7c11';
export const E = '7a2d2c1f-1e3a-4b64-8b1f-6c1a7f1c8d22';
export const ann = { userId: USER.id, displayName: 'Ann' };
export const bob = { userId: USER_B.id, displayName: 'Bob' };

export const group = (over: Partial<GroupDto> = {}): GroupDto => ({
  id: G,
  name: 'Goa trip',
  currency: 'INR',
  createdAt: '2026-12-01T10:00:00.000Z',
  archivedAt: null,
  myRole: 'owner',
  memberCount: 2,
  ...over,
});
export const people: MemberDto[] = [
  { ...ann, role: 'owner', joinedAt: '2026-12-01T10:00:00.000Z' },
  { ...bob, role: 'member', joinedAt: '2026-12-02T10:00:00.000Z' },
];
export const balances = (mine = '0', his = '0'): BalancesWire => ({
  currency: 'INR',
  items: [
    { ...ann, active: true, balanceMinor: mine },
    { ...bob, active: true, balanceMinor: his },
  ],
});
export const item = (over: Partial<ExpenseListItemWire> = {}): ExpenseListItemWire => ({
  expenseKey: E,
  version: 1,
  description: 'Dinner',
  category: 'food',
  expenseDate: '2026-12-31',
  totalMinor: '12345678',
  payerNames: ['Ann'],
  payerCount: 1,
  yourPaidMinor: '12345678',
  yourOwedMinor: '6172839',
  ...over,
});
export const expense = (over: Partial<ExpenseWire> = {}): ExpenseWire => ({
  expenseKey: E,
  version: 1,
  deleted: false,
  currency: 'INR',
  description: 'Dinner',
  category: 'food',
  expenseDate: '2026-12-31',
  totalMinor: '10000',
  payers: [{ ...ann, paidMinor: '10000' }],
  split: {
    type: 'equal',
    shares: [
      { ...ann, owedMinor: '5000', input: null },
      { ...bob, owedMinor: '5000', input: null },
    ],
  },
  createdBy: ann,
  createdAt: '2026-12-31T10:00:00.000Z',
  editedBy: null,
  editedAt: null,
  ...over,
});
export const detail = (over: Partial<ExpenseWire> = {}): ExpenseDetailWire => {
  const e = expense(over);
  return {
    expense: e,
    history: [
      {
        version: 1,
        kind: 'create',
        by: e.createdBy,
        at: e.createdAt,
        description: 'Dinner',
        totalMinor: '10000',
        changed: [],
      },
    ],
  };
};

export const ok = (body: unknown, status = 200): Reply => ({ status, body });

export type Routes = Record<string, (c: Call) => Reply | Promise<Reply>>;
export function server(over: Routes = {}) {
  return (c: Call): Reply | Promise<Reply> => {
    const key = `${c.method} ${c.path}`;
    const answer = over[key] ?? over[key.split('?')[0]!];
    if (answer) return answer(c);
    if (key === 'GET /groups') return ok({ items: [group()] });
    if (key === `GET /groups/${G}`) return ok(group());
    if (key === `GET /groups/${G}/members`) return ok({ items: people });
    if (key === `GET /groups/${G}/invites`) return ok({ items: [] });
    if (key === `GET /groups/${G}/balances`) return ok(balances());
    if (key.startsWith(`GET /groups/${G}/expenses?`)) return ok({ items: [], nextCursor: null });
    if (key === `GET /groups/${G}/expenses/${E}`) return ok(detail());
    throw new Error(`unexpected call: ${key}`);
  };
}
