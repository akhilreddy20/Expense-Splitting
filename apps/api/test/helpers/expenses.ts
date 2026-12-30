import { randomUUID } from 'node:crypto';
import type { CreateExpenseWire, ExpenseWire } from '@splitledger/shared';
import request from 'supertest';
import { createGroup, joinGroup } from './groups';
import { registerUser, type TestApp, type TestUser } from './testApp';

export const TODAY = new Date().toISOString().slice(0, 10);

type Body = Record<string, unknown>;

/** 100.00 paid by the first person, shared equally by all of them. */
export function expenseBody(people: TestUser[], over: Partial<CreateExpenseWire> = {}): Body {
  return {
    expenseKey: randomUUID(),
    description: 'Dinner',
    category: 'food',
    expenseDate: TODAY,
    totalMinor: '10000',
    payers: [{ userId: people[0]!.id, paidMinor: over.totalMinor ?? '10000' }],
    split: { type: 'equal', participants: people.map((p) => p.id) },
    ...over,
  };
}

/** The same content as an edit request. */
export function editBody(create: Body, baseVersion: number, over: Body = {}): Body {
  const body: Body = { ...create, baseVersion, ...over };
  delete body.expenseKey;
  return body;
}

export interface WriteOptions {
  /** Default: a new key per call. Null sends no header. */
  key?: string | null;
}

/** HTTP calls to the expense routes as one user. */
export function expensesOf(t: TestApp, u: TestUser, groupId: string) {
  const base = `/v1/groups/${groupId}/expenses`;
  const auth = (r: request.Test) =>
    r.set('Authorization', `Bearer ${u.accessToken}`).set('X-Forwarded-For', u.ip);
  const keyed = (r: request.Test, o: WriteOptions) =>
    o.key === null ? auth(r) : auth(r).set('Idempotency-Key', o.key ?? randomUUID());
  return {
    add: (body: Body, o: WriteOptions = {}) => keyed(request(t.app).post(base), o).send(body),
    edit: (key: string, body: Body, o: WriteOptions = {}) =>
      keyed(request(t.app).put(`${base}/${key}`), o).send(body),
    del: (key: string, baseVersion: number | string, o: WriteOptions = {}) =>
      keyed(request(t.app).delete(`${base}/${key}?baseVersion=${baseVersion}`), o),
    list: (query = '') => auth(request(t.app).get(`${base}${query}`)),
    detail: (key: string) => auth(request(t.app).get(`${base}/${key}`)),
    balances: () => auth(request(t.app).get(`/v1/groups/${groupId}/balances`)),
  };
}

export interface Team {
  groupId: string;
  ann: TestUser;
  bob: TestUser;
  cy: TestUser;
}

/** A group of three. Fresh users each time, so rate limits never couple tests. */
export async function team(t: TestApp): Promise<Team> {
  const ann = await registerUser(t, { displayName: 'Ann' });
  const groupId = await createGroup(t, ann);
  const bob = await joinGroup(t, ann, groupId, 'Bob');
  const cy = await joinGroup(t, ann, groupId, 'Cy');
  return { groupId, ann, bob, cy };
}

const TABLES = {
  expenses: 'group_id = $1',
  expense_payers: 'expense_id IN (SELECT id FROM expenses WHERE group_id = $1)',
  expense_splits: 'expense_id IN (SELECT id FROM expenses WHERE group_id = $1)',
  ledger_transactions: 'group_id = $1',
  ledger_entries: 'group_id = $1',
  group_changes: `group_id = $1 AND entity_type = 'expense'`,
  outbox: `group_id = $1 AND event_type LIKE 'expense.%'`,
  idempotency_keys: `path LIKE '/v1/groups/' || $1 || '/%'`,
};
export type Counts = Record<keyof typeof TABLES, number>;

/** Rows per table that belong to the expenses of a group. */
export async function rowCounts(t: TestApp, groupId: string): Promise<Counts> {
  const out: Partial<Counts> = {};
  for (const [table, where] of Object.entries(TABLES)) {
    const param = table === 'idempotency_keys' ? '$1::text' : '$1::uuid';
    const r = await t.pool.query(
      `SELECT count(*)::int AS n FROM ${table} WHERE ${where.replaceAll('$1', param)}`,
      [groupId],
    );
    out[table as keyof Counts] = r.rows[0].n;
  }
  return out as Counts;
}

/** Balances by user id, zeros left out: once from the projection, once added up from the ledger. */
export async function stored(t: TestApp, groupId: string) {
  const q = async (text: string) =>
    new Map<string, bigint>(
      (await t.pool.query(text, [groupId])).rows.map((r) => [r.user_id, BigInt(r.amount)]),
    );
  return {
    balances: await q(
      `SELECT user_id, balance_minor AS amount FROM balances WHERE group_id = $1 AND balance_minor <> 0`,
    ),
    ledger: await q(
      `SELECT user_id, SUM(amount_minor)::bigint AS amount FROM ledger_entries WHERE group_id = $1
       GROUP BY user_id HAVING SUM(amount_minor) <> 0`,
    ),
  };
}

export const owed = (e: ExpenseWire, u: TestUser) =>
  e.split.shares.find((s) => s.userId === u.id)?.owedMinor;
