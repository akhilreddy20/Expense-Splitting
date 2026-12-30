import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { IdempotencyRepository } from '../../src/repositories/IdempotencyRepository';
import { OutboxRepository } from '../../src/repositories/OutboxRepository';
import {
  editBody,
  expenseBody,
  expensesOf,
  rowCounts,
  stored,
  team,
  type Team,
} from '../helpers/expenses';
import { createGroup } from '../helpers/groups';
import { authed, createTestApp, type TestApp } from '../helpers/testApp';

let t: TestApp;
let g: Team;
beforeAll(async () => {
  t = await createTestApp();
});
beforeEach(async () => {
  g = await team(t);
});
afterAll(() => t.close());

const error = (r: { status: number; body: { error?: { code: string } } }) => [
  r.status,
  r.body.error?.code,
];
const REUSED = [422, 'IDEMPOTENCY_KEY_REUSED'];
const purge = (now: Date) => t.container.runTx((tx) => new IdempotencyRepository().purge(tx, now));
const forgetKeys = () =>
  t.pool.query('DELETE FROM idempotency_keys WHERE user_id = $1', [g.ann.id]);

describe('idempotency', () => {
  it('same key and body: same answer, one expense, replay header, for all three writes', async () => {
    const api = expensesOf(t, g.ann, g.groupId);
    const body = expenseBody([g.ann, g.bob]);
    const id = body.expenseKey as string;
    const edit = editBody(body, 1, { description: 'Lunch' });
    const [k1, k2, k3] = [randomUUID(), randomUUID(), randomUUID()];
    const writes = [
      () => api.add(body, { key: k1 }),
      () => api.edit(id, edit, { key: k2 }),
      () => api.del(id, 2, { key: k3 }),
    ];
    for (const [i, write] of writes.entries()) {
      const first = await write();
      const before = await rowCounts(t, g.groupId);
      const again = await write();
      expect([first.status, first.headers['idempotent-replay']]).toEqual([
        i ? 200 : 201,
        undefined,
      ]);
      expect([again.status, again.headers['idempotent-replay']]).toEqual([first.status, 'true']);
      expect(again.body).toEqual(first.body);
      expect(await rowCounts(t, g.groupId)).toEqual(before);
    }
    // the very first request arrives once more, long after the expense was deleted: still the original answer
    expect((await writes[0]!()).body).toMatchObject({ version: 1, deleted: false });
    expect((await rowCounts(t, g.groupId)).expenses).toBe(3);
  });

  it('10 parallel requests with one key: one expense, ten equal answers', async () => {
    const api = expensesOf(t, g.ann, g.groupId);
    const body = expenseBody([g.ann, g.bob]);
    const key = randomUUID();
    const all = await Promise.all(Array.from({ length: 10 }, () => api.add(body, { key })));
    expect(all.map((r) => r.status)).toEqual(Array(10).fill(201));
    for (const r of all) expect(r.body).toEqual(all[0]!.body);
    expect(all.filter((r) => r.headers['idempotent-replay'] === 'true')).toHaveLength(9);
    expect(await rowCounts(t, g.groupId)).toMatchObject({ expenses: 1, outbox: 1 });
    expect((await stored(t, g.groupId)).balances.get(g.bob.id)).toBe(-5000n);
  });

  it('after a rollback the retry does the work', async () => {
    let fail = true;
    class Flaky extends OutboxRepository {
      override async append(...args: Parameters<OutboxRepository['append']>): Promise<void> {
        if (fail) throw new Error('connection lost');
        return super.append(...args);
      }
    }
    const flaky = await createTestApp({ outbox: new Flaky() });
    try {
      const api = expensesOf(flaky, g.ann, g.groupId);
      const body = expenseBody([g.ann, g.bob]);
      const key = randomUUID();
      expect((await api.add(body, { key })).status).toBe(500);
      fail = false;
      const r = await api.add(body, { key });
      expect([r.status, r.headers['idempotent-replay']]).toEqual([201, undefined]);
      expect((await rowCounts(t, g.groupId)).expenses).toBe(1);
    } finally {
      await flaky.close();
    }
  });

  it('a waiting repeat takes over when the first request rolls back', async () => {
    const holder = await t.pool.connect();
    const key = randomUUID();
    try {
      await holder.query('BEGIN');
      await holder.query(
        `INSERT INTO idempotency_keys (user_id, key, request_hash, method, path, expires_at)
         VALUES ($1, $2, decode(repeat('aa', 32), 'hex'), 'POST', '/x', now())`,
        [g.ann.id, key],
      );
      let done = false;
      const pending = expensesOf(t, g.ann, g.groupId)
        .add(expenseBody([g.ann]), { key })
        .then((r) => {
          done = true;
          return r;
        });
      await new Promise((r) => setTimeout(r, 200));
      expect(done).toBe(false);
      await holder.query('ROLLBACK');
      expect((await pending).status).toBe(201);
    } finally {
      holder.release();
    }
  });

  it('same key, other body or path is 422 and writes nothing', async () => {
    const api = expensesOf(t, g.ann, g.groupId);
    const other = expensesOf(t, g.ann, await createGroup(t, g.ann));
    const body = expenseBody([g.ann]);
    const id = body.expenseKey as string;
    const key = randomUUID();
    await api.add(body, { key }).expect(201);
    const before = await rowCounts(t, g.groupId);
    for (const r of [
      await api.add({ ...body, description: 'Other' }, { key }),
      await api.edit(id, editBody(body, 1, { description: 'Other' }), { key }),
      await api.del(id, 1, { key }),
      await other.add(body, { key }),
    ])
      expect(error(r)).toEqual(REUSED);
    expect(await rowCounts(t, g.groupId)).toEqual(before);
    // baseVersion is part of the request, although it is in the query and not in the body
    const k2 = randomUUID();
    await api.del(id, 1, { key: k2 }).expect(200);
    expect(error(await api.del(id, 2, { key: k2 }))).toEqual(REUSED);
  });

  it('reordered JSON and capital letters in ids are the same request', async () => {
    const body = expenseBody([g.ann, g.bob]);
    const key = randomUUID();
    const first = await expensesOf(t, g.ann, g.groupId).add(body, { key });
    const reversed = Object.fromEntries(Object.entries(body).reverse());
    const r = await request(t.app)
      .post(`/v1/groups/${g.groupId.toUpperCase()}/expenses`)
      .set('Authorization', `Bearer ${g.ann.accessToken}`)
      .set('Idempotency-Key', key.toUpperCase())
      .send({ ...reversed, expenseKey: (body.expenseKey as string).toUpperCase() });
    expect([r.status, r.body, r.headers['idempotent-replay']]).toEqual([201, first.body, 'true']);
  });

  it('refusals are not remembered: 409, then corrected, then 200 with the same key', async () => {
    const api = expensesOf(t, g.ann, g.groupId);
    const body = expenseBody([g.ann]);
    const id = body.expenseKey as string;
    await api.add(body).expect(201);
    const key = randomUUID();
    const wrong = await api.edit(id, editBody(body, 7, { description: 'Lunch' }), { key });
    expect(error(wrong)).toEqual([409, 'EXPENSE_VERSION_CONFLICT']);
    const right = await api.edit(id, editBody(body, 1, { description: 'Lunch' }), { key });
    expect([right.status, right.body.version]).toEqual([200, 2]);
  });

  it('two users may use the same key, even in one group', async () => {
    const key = randomUUID();
    for (const u of [g.ann, g.bob]) {
      const r = await expensesOf(t, u, g.groupId).add(expenseBody([u]), { key });
      expect([r.status, r.headers['idempotent-replay']]).toEqual([201, undefined]);
    }
    expect((await rowCounts(t, g.groupId)).expenses).toBe(2);
  });

  it('after the purge, the operation id on the expense still prevents a second copy', async () => {
    const api = expensesOf(t, g.ann, g.groupId);
    const body = expenseBody([g.ann, g.bob]);
    const id = body.expenseKey as string;
    const [k1, k2, k3] = [randomUUID(), randomUUID(), randomUUID()];
    const edit = editBody(body, 1, { description: 'Lunch' });
    const created = await api.add(body, { key: k1 });
    const edited = await api.edit(id, edit, { key: k2 });
    await forgetKeys();
    const before = await rowCounts(t, g.groupId);
    for (const [r, original] of [
      [await api.add(body, { key: k1 }), created],
      [await api.edit(id, edit, { key: k2 }), edited],
    ] as const) {
      expect([r.status, r.headers['idempotent-replay']]).toEqual([original.status, 'true']);
      expect(r.body).toEqual(original.body);
    }
    expect(await rowCounts(t, g.groupId)).toEqual({ ...before, idempotency_keys: 2 });

    // the hash is gone too, so a different request is recognised by comparing it with what was saved
    await forgetKeys();
    for (const r of [
      await api.add(
        { ...body, totalMinor: '5', payers: [{ userId: g.ann.id, paidMinor: '5' }] },
        { key: k1 },
      ),
      await api.add(expenseBody([g.ann]), { key: k1 }),
      await api.del(id, 2, { key: k2 }),
      await expensesOf(t, g.ann, await createGroup(t, g.ann)).add(expenseBody([g.ann]), {
        key: k1,
      }),
    ])
      expect(error(r)).toEqual(REUSED);

    const deleted = await api.del(id, 2, { key: k3 });
    await forgetKeys();
    const again = await api.del(id, 2, { key: k3 });
    expect([again.status, again.body]).toEqual([200, deleted.body]);
  });

  it('a former member gets 404, not the stored answer', async () => {
    const api = expensesOf(t, g.bob, g.groupId);
    const body = expenseBody([g.bob]);
    const key = randomUUID();
    await api.add(body, { key }).expect(201);
    await authed(t, g.bob).del(`/v1/groups/${g.groupId}/members/${g.bob.id}`).expect(204);
    expect(error(await api.add(body, { key }))).toEqual([404, 'NOT_FOUND']);
  });

  it('the header is required on every write, and must be a UUID', async () => {
    const writes = t.routes.filter((r) => r.path.includes('/expenses') && r.method !== 'get');
    expect(writes.map((r) => r.idempotent)).toEqual([true, true, true]);
    const api = expensesOf(t, g.ann, g.groupId);
    const body = expenseBody([g.ann]);
    const id = body.expenseKey as string;
    for (const key of [null, 'abc', '12345678', `${randomUUID()}, ${randomUUID()}`]) {
      for (const r of [
        await api.add(body, { key }),
        await api.edit(id, editBody(body, 1), { key }),
        await api.del(id, 1, { key }),
      ]) {
        expect(error(r)).toEqual([400, 'VALIDATION_FAILED']);
        expect(r.body.error.details.fields).toHaveProperty('Idempotency-Key');
      }
    }
  });

  it('the purge removes only expired keys', async () => {
    const api = expensesOf(t, g.ann, g.groupId);
    await api.add(expenseBody([g.ann])).expect(201);
    const left = async () => (await rowCounts(t, g.groupId)).idempotency_keys;
    await purge(new Date(Date.now() + 6.9 * 86_400_000));
    expect(await left()).toBe(1);
    expect(await purge(new Date(Date.now() + 7.1 * 86_400_000))).toBeGreaterThanOrEqual(1);
    expect(await left()).toBe(0);
    expect((await rowCounts(t, g.groupId)).expenses).toBe(1);
  });
});
