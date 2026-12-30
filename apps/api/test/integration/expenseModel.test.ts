import { randomUUID } from 'node:crypto';
import {
  createExpenseRequestSchema,
  editExpenseRequestSchema,
  type ExpenseWire,
} from '@splitledger/shared';
import type { WriteContext } from '../../src/services/ExpenseService';
import { stored, TODAY } from '../helpers/expenses';
import { createGroup, joinGroup } from '../helpers/groups';
import { createTestApp, registerUser, type TestApp, type TestUser } from '../helpers/testApp';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => {
  expect(t.logs.join('')).not.toContain('transaction retried'); // two code paths that lock in different orders
  return t.close();
});

const writeContext = (u: { id: string }): WriteContext => ({
  userId: u.id,
  idempotency: {
    key: randomUUID(),
    method: 'TEST',
    path: '/test',
    requestHash: Buffer.alloc(32, 1),
  },
  meta: { requestId: 'model', ip: null, userAgent: null },
});

const int = (max: number) => Math.floor(Math.random() * max);
const shuffled = <T>(list: T[]) =>
  list
    .map((x) => [Math.random(), x] as const)
    .sort((a, b) => a[0] - b[0])
    .map((x) => x[1]);
const some = <T>(list: T[]) => shuffled(list).slice(0, 1 + int(list.length));

/** A random valid expense: 1 or 2 payers, any split type, people in random order. */
function randomContent(people: TestUser[]) {
  const total = 2 + int(1_000_000);
  const payers = shuffled(people).slice(0, 1 + int(2));
  const first = payers.length === 1 ? total : 1 + int(total - 1);
  const sharers = some(people);
  const cut = (sum: number) => {
    // `sum` in as many positive parts as there are sharers
    const parts = sharers.map(() => 1);
    let rest = sum - parts.length;
    parts.forEach((_, i) => {
      const add = i === parts.length - 1 ? rest : int(rest + 1);
      parts[i]! += add;
      rest -= add;
    });
    return parts;
  };
  const type = total < 10 ? 0 : int(4);
  const split = [
    { type: 'equal', participants: sharers.map((s) => s.id) },
    {
      type: 'exact',
      shares: cut(total).map((n, i) => ({ userId: sharers[i]!.id, amountMinor: String(n) })),
    },
    {
      type: 'percentage',
      shares: cut(10_000).map((n, i) => ({ userId: sharers[i]!.id, basisPoints: n })),
    },
    { type: 'shares', shares: sharers.map((s) => ({ userId: s.id, count: 1 + int(9) })) },
  ][type];
  return {
    description: `e${int(1e9)}`,
    expenseDate: TODAY,
    totalMinor: String(total),
    payers: payers.map((p, i) => ({
      userId: p.id,
      paidMinor: String(i === 0 ? first : total - first),
    })),
    split,
  };
}

async function fivePeople() {
  const owner = await registerUser(t);
  const groupId = await createGroup(t, owner);
  const people = [owner];
  for (let i = 0; i < 4; i++) people.push(await joinGroup(t, owner, groupId));
  return { groupId, people };
}

/** The simplest possible calculator: go through the answers the API gave and add up. */
function calculate(expenses: Iterable<ExpenseWire>): Map<string, bigint> {
  const sum = new Map<string, bigint>();
  const add = (id: string, n: bigint) => sum.set(id, (sum.get(id) ?? 0n) + n);
  for (const e of expenses) {
    for (const p of e.payers) add(p.userId, BigInt(p.paidMinor));
    for (const s of e.split.shares) add(s.userId, -BigInt(s.owedMinor));
  }
  return new Map([...sum].filter(([, n]) => n !== 0n));
}

async function expectConsistent(groupId: string, expenses: Iterable<ExpenseWire>) {
  const s = await stored(t, groupId);
  expect(s.balances).toEqual(calculate(expenses));
  expect(s.ledger).toEqual(s.balances);
}

const svc = () => t.container.expenses;

describe('model', () => {
  it('300 random creates, edits and deletes by 5 people: balances equal a simple calculator, ledger equals balances', async () => {
    const { groupId, people } = await fivePeople();
    const live = new Map<string, ExpenseWire>();
    for (let i = 0; i < 300; i++) {
      const ctx = writeContext(people[int(5)]!);
      const roll = Math.random();
      const victim = [...live.values()][int(live.size)];
      if (!victim || roll < 0.5) {
        const input = createExpenseRequestSchema.parse({
          expenseKey: randomUUID(),
          ...randomContent(people),
        });
        const r = await svc().create(ctx, groupId, input);
        live.set(r.body.expenseKey, r.body);
      } else if (roll < 0.8) {
        const input = editExpenseRequestSchema.parse({
          baseVersion: victim.version,
          ...randomContent(people),
        });
        const r = await svc().edit(ctx, groupId, victim.expenseKey, input);
        live.set(r.body.expenseKey, r.body);
      } else {
        await svc().remove(ctx, groupId, victim.expenseKey, victim.version);
        live.delete(victim.expenseKey);
      }
      if (i % 50 === 49) await expectConsistent(groupId, live.values());
    }
    // the list shows exactly the expenses that are alive
    const keys: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await t.container.expenseQueries.list(groupId, people[0]!.id, cursor, 50);
      keys.push(...page.items.map((x) => x.expenseKey));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(keys.sort()).toEqual([...live.keys()].sort());
  });
});

describe('many people at once', () => {
  it('200 mixed writes in one group: exact totals, no deadlock, sequence without gaps', async () => {
    const { groupId, people } = await fivePeople();
    const existing: ExpenseWire[] = [];
    const add = (u: TestUser) =>
      svc().create(
        writeContext(u),
        groupId,
        createExpenseRequestSchema.parse({ expenseKey: randomUUID(), ...randomContent(people) }),
      );
    for (let i = 0; i < 40; i++) existing.push((await add(people[int(5)]!)).body);
    const live = new Map(existing.map((e) => [e.expenseKey, e]));

    await Promise.all(
      Array.from({ length: 200 }, async (_, i) => {
        const u = people[int(5)]!;
        const target = existing[i];
        if (target && i % 2 === 0) {
          const input = editExpenseRequestSchema.parse({
            baseVersion: 1,
            ...randomContent(people),
          });
          const r = await svc().edit(writeContext(u), groupId, target.expenseKey, input);
          live.set(target.expenseKey, r.body);
        } else if (target) {
          await svc().remove(writeContext(u), groupId, target.expenseKey, 1);
          live.delete(target.expenseKey);
        } else {
          const r = await add(u);
          live.set(r.body.expenseKey, r.body);
        }
      }),
    );
    await expectConsistent(groupId, live.values());
    const seq = await t.pool.query(
      `SELECT count(*)::int AS n, min(seq)::int AS first, max(seq)::int AS last,
              (SELECT last_seq::int FROM group_sequences WHERE group_id = $1) AS counter
       FROM group_changes WHERE group_id = $1`,
      [groupId],
    );
    const { n, first, last, counter } = seq.rows[0];
    expect({ first, last, counter }).toEqual({ first: 1, last: n, counter: n });
  });

  it('10 edits of one version: one wins, nine conflicts', async () => {
    const { groupId, people } = await fivePeople();
    const content = randomContent(people);
    const create = createExpenseRequestSchema.parse({ expenseKey: randomUUID(), ...content });
    await svc().create(writeContext(people[0]!), groupId, create);
    const out = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        svc().edit(
          writeContext(people[i % 5]!),
          groupId,
          create.expenseKey,
          editExpenseRequestSchema.parse({ baseVersion: 1, ...content, description: `by ${i}` }),
        ),
      ),
    );
    expect(out.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of out)
      if (r.status === 'rejected') expect(r.reason.code).toBe('EXPENSE_VERSION_CONFLICT');
    expect(
      (await t.container.expenseQueries.detail(groupId, create.expenseKey)).history,
    ).toHaveLength(2);
  });

  const META = { requestId: 'race', ip: null, userAgent: null };
  const code = (r: PromiseSettledResult<unknown>) =>
    r.status === 'fulfilled' ? 'ok' : (r.reason as { code: string }).code;
  const dinner = (payer: TestUser, sharer: TestUser) =>
    createExpenseRequestSchema.parse({
      expenseKey: randomUUID(),
      description: 'Dinner',
      expenseDate: TODAY,
      totalMinor: '1000',
      payers: [{ userId: payer.id, paidMinor: '1000' }],
      split: { type: 'equal', participants: [sharer.id] },
    });

  /** Lets `first` queue for the group lock before `second`, then opens it. PostgreSQL serves waiters in order. */
  async function inOrder(groupId: string, first: Write, second: Write) {
    const holder = await t.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM group_sequences WHERE group_id = $1 FOR UPDATE', [groupId]);
      const pid = (await holder.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      // only connections stuck behind this holder: other test files use the same server at the same time
      const waiting = async (n: number) => {
        const q = `SELECT count(*)::int AS n FROM pg_stat_activity a
                   WHERE $1 = ANY(pg_blocking_pids(a.pid)) OR EXISTS (
                     SELECT 1 FROM unnest(pg_blocking_pids(a.pid)) b WHERE $1 = ANY(pg_blocking_pids(b)))`;
        while ((await t.pool.query(q, [pid])).rows[0].n < n)
          await new Promise((r) => setTimeout(r, 5));
      };
      const a = first();
      await waiting(1);
      const b = second();
      await waiting(2);
      await holder.query('COMMIT');
      return (await Promise.allSettled([a, b])).map(code);
    } finally {
      holder.release();
    }
  }
  type Write = () => Promise<unknown>;

  const freshPair = async () => {
    const owner = await registerUser(t);
    const groupId = await createGroup(t, owner);
    return { owner, groupId, member: await joinGroup(t, owner, groupId) };
  };

  it('leaving against adding: either 422 or MEMBER_HAS_BALANCE, never a debt for someone who left', async () => {
    const debts = async (groupId: string) =>
      (
        await t.pool.query(
          `SELECT 1 FROM balances b JOIN group_members gm USING (group_id, user_id)
           WHERE b.group_id = $1 AND gm.left_at IS NOT NULL AND b.balance_minor <> 0`,
          [groupId],
        )
      ).rowCount;
    const race = async () => {
      const { owner, groupId, member } = await freshPair();
      const add = () => svc().create(writeContext(owner), groupId, dinner(owner, member));
      const leave = () => t.container.members.remove(groupId, member.id, member.id, META);
      return { groupId, add, leave };
    };
    const one = await race();
    expect(await inOrder(one.groupId, one.add, one.leave)).toEqual(['ok', 'MEMBER_HAS_BALANCE']);
    const two = await race();
    expect(await inOrder(two.groupId, two.leave, two.add)).toEqual([
      'ok',
      'PARTICIPANT_NOT_MEMBER',
    ]);
    for (let i = 0; i < 20; i++) {
      const r = await race();
      const out = (await Promise.allSettled([r.add(), r.leave()])).map(code);
      expect([
        ['ok', 'MEMBER_HAS_BALANCE'],
        ['PARTICIPANT_NOT_MEMBER', 'ok'],
      ]).toContainEqual(out);
      expect(await debts(r.groupId)).toBe(0);
    }
    expect([await debts(one.groupId), await debts(two.groupId)]).toEqual([0, 0]);
  });

  it('archiving against adding: never an expense in an archived group', async () => {
    const race = async () => {
      const { owner, groupId, member } = await freshPair();
      const add = () => svc().create(writeContext(owner), groupId, dinner(owner, member));
      const archive = () => t.container.groups.archive(groupId, owner.id, META);
      return { groupId, add, archive };
    };
    const one = await race();
    expect(await inOrder(one.groupId, one.add, one.archive)).toEqual(['ok', 'GROUP_HAS_BALANCES']);
    const two = await race();
    expect(await inOrder(two.groupId, two.archive, two.add)).toEqual(['ok', 'GROUP_ARCHIVED']);
    for (let i = 0; i < 20; i++) {
      const r = await race();
      const out = (await Promise.allSettled([r.add(), r.archive()])).map(code);
      expect([
        ['ok', 'GROUP_HAS_BALANCES'],
        ['GROUP_ARCHIVED', 'ok'],
      ]).toContainEqual(out);
    }
  });

  it('someone removed while their own write was waiting gets 404', async () => {
    const { owner, groupId, member } = await freshPair();
    const kick = () => t.container.members.remove(groupId, owner.id, member.id, META);
    const add = () => svc().create(writeContext(member), groupId, dinner(owner, owner));
    expect(await inOrder(groupId, kick, add)).toEqual(['ok', 'NOT_FOUND']);
  });

  it('every expense write waits for the group lock before it reads or writes anything of the group', async () => {
    const { groupId, people } = await fivePeople();
    const [a, b] = people as [TestUser, TestUser];
    const one = dinner(a, b);
    const two = dinner(a, b);
    await svc().create(writeContext(a), groupId, one);
    await svc().create(writeContext(a), groupId, two);
    const edit = editExpenseRequestSchema.parse({
      baseVersion: 1,
      description: 'Lunch',
      expenseDate: TODAY,
      totalMinor: '500',
      payers: [{ userId: a.id, paidMinor: '500' }],
      split: { type: 'equal', participants: [b.id] },
    });
    const writers: [string, () => Promise<unknown>][] = [
      ['create', () => svc().create(writeContext(a), groupId, dinner(a, b))],
      ['edit', () => svc().edit(writeContext(a), groupId, one.expenseKey, edit)],
      ['delete', () => svc().remove(writeContext(a), groupId, two.expenseKey, 1)],
    ];
    for (const [name, write] of writers) {
      const holder = await t.pool.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT 1 FROM group_sequences WHERE group_id = $1 FOR UPDATE', [
          groupId,
        ]);
        const pending = write();
        let settled = false;
        void pending.finally(() => (settled = true)).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 150));
        expect([name, settled]).toEqual([name, false]);
        // nothing of the group is locked yet, so whoever holds the group lock can still change all of it
        await holder.query(`SET LOCAL lock_timeout = '100ms'`);
        for (const table of ['group_members', 'balances', 'expenses'])
          await holder.query(`SELECT 1 FROM ${table} WHERE group_id = $1 FOR UPDATE`, [groupId]);
        await holder.query('COMMIT');
        await pending;
      } finally {
        holder.release();
      }
    }
  });
});
