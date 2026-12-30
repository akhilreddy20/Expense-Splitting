import { randomUUID } from 'node:crypto';
import {
  balancesResponseSchema,
  eventPayloadSchemas,
  expenseDetailResponseSchema,
  expenseDtoSchema,
  expenseListResponseSchema,
  type EmittedEventType,
} from '@splitledger/shared';
import { Client } from 'pg';
import { OutboxRepository } from '../../src/repositories/OutboxRepository';
import {
  editBody,
  expenseBody,
  expensesOf,
  owed,
  rowCounts,
  stored,
  team,
  type Team,
} from '../helpers/expenses';
import { FakeClock } from '../helpers/fakeClock';
import { createGroup, joinGroup } from '../helpers/groups';
import { authed, createTestApp, registerUser, type TestApp } from '../helpers/testApp';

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
const balanceMap = (entries: [string, bigint][]) => new Map(entries);

describe('POST expenses', () => {
  it('writes one revision, payers, splits, ledger, balances, change, outbox and key', async () => {
    const body = expenseBody([g.ann, g.bob, g.cy]);
    const r = await expensesOf(t, g.ann, g.groupId).add(body);
    expect(r.status).toBe(201);
    expect(r.headers['idempotent-replay']).toBeUndefined();
    const e = expenseDtoSchema.strict().parse(r.body);
    expect(e).toMatchObject({
      expenseKey: body.expenseKey,
      version: 1,
      deleted: false,
      currency: 'INR',
      totalMinor: 10000n,
      createdBy: { userId: g.ann.id, displayName: 'Ann' },
      editedBy: null,
    });
    expect(e.split.shares.map((s) => s.owedMinor).sort()).toEqual([3333n, 3333n, 3334n]);
    expect(await rowCounts(t, g.groupId)).toEqual({
      expenses: 1,
      expense_payers: 1,
      expense_splits: 3,
      ledger_transactions: 1,
      ledger_entries: 4, // Ann paid, and three shares
      group_changes: 1,
      outbox: 1,
      idempotency_keys: 1,
    });
    const s = await stored(t, g.groupId);
    const share = (u: { id: string }) => e.split.shares.find((x) => x.userId === u.id)!.owedMinor;
    expect(s.balances).toEqual(
      balanceMap([
        [g.ann.id, 10000n - share(g.ann)],
        [g.bob.id, -share(g.bob)],
        [g.cy.id, -share(g.cy)],
      ]),
    );
    expect(s.ledger).toEqual(s.balances);
  });

  it('a failing outbox leaves no row in any table and no key', async () => {
    class Broken extends OutboxRepository {
      override async append(): Promise<void> {
        throw new Error('outbox down');
      }
    }
    const broken = await createTestApp({ outbox: new Broken() });
    try {
      // the same database and signing key, so Ann's token works in both apps
      const r = await expensesOf(broken, g.ann, g.groupId).add(expenseBody([g.ann, g.bob]));
      expect(error(r)).toEqual([500, 'INTERNAL']);
    } finally {
      await broken.close();
    }
    expect(Object.values(await rowCounts(t, g.groupId)).every((n) => n === 0)).toBe(true);
    expect((await stored(t, g.groupId)).balances.size).toBe(0);
  });

  it('supports all four split types', async () => {
    const { ann, bob } = g;
    const cases = [
      {
        split: {
          type: 'exact',
          shares: [ann, bob].map((u, i) => ({ userId: u.id, amountMinor: i ? '9999' : '1' })),
        },
        shares: ['1', '9999'],
        inputs: [null, null],
      },
      {
        split: {
          type: 'percentage',
          shares: [ann, bob].map((u, i) => ({ userId: u.id, basisPoints: i ? 6667 : 3333 })),
        },
        shares: ['3333', '6667'],
        inputs: ['3333', '6667'],
      },
      {
        split: {
          type: 'shares',
          shares: [ann, bob].map((u, i) => ({ userId: u.id, count: i ? 3 : 1 })),
        },
        shares: ['2500', '7500'],
        inputs: ['1', '3'],
      },
      {
        split: { type: 'equal', participants: [ann.id, bob.id] },
        shares: ['5000', '5000'],
        inputs: [null, null],
      },
    ];
    for (const c of cases) {
      const r = await expensesOf(t, ann, g.groupId).add({ ...expenseBody([ann]), split: c.split });
      expect([c.split.type, r.status, r.body.split?.type]).toEqual([
        c.split.type,
        201,
        c.split.type,
      ]);
      expect([owed(r.body, ann), owed(r.body, bob)]).toEqual(c.shares);
      expect(r.body.split.shares.map((s: { input: string | null }) => s.input)).toEqual(c.inputs);
    }
    const s = await stored(t, g.groupId);
    expect(s.ledger).toEqual(s.balances);
  });

  it('two payers, one of them not in the split', async () => {
    const r = await expensesOf(t, g.ann, g.groupId).add(
      expenseBody([g.ann, g.bob], {
        payers: [
          { userId: g.ann.id, paidMinor: '4000' },
          { userId: g.cy.id, paidMinor: '6000' },
        ],
      }),
    );
    expect(r.status).toBe(201);
    expect((await stored(t, g.groupId)).balances).toEqual(
      balanceMap([
        [g.ann.id, -1000n],
        [g.bob.id, -5000n],
        [g.cy.id, 6000n],
      ]),
    );
  });

  it('an expense only for yourself is allowed and moves nothing', async () => {
    const r = await expensesOf(t, g.ann, g.groupId).add(expenseBody([g.ann]));
    expect(r.status).toBe(201);
    expect((await stored(t, g.groupId)).balances.size).toBe(0);
  });

  it('refuses calculated shares, a currency and an author from the client', async () => {
    const { add } = expensesOf(t, g.ann, g.groupId);
    const body = expenseBody([g.ann, g.bob]);
    for (const extra of [
      { currency: 'USD' },
      { createdBy: g.bob.id },
      { version: 1 },
      {
        split: {
          type: 'equal',
          participants: [g.ann.id],
          shares: [{ userId: g.ann.id, owedMinor: '1' }],
        },
      },
    ])
      expect(error(await add({ ...body, ...extra }))).toEqual([400, 'VALIDATION_FAILED']);
  });

  it('422 with part and difference when the numbers do not add up', async () => {
    const { add } = expensesOf(t, g.ann, g.groupId);
    const two = [g.ann, g.bob];
    const cases: [object, object][] = [
      [
        { payers: [{ userId: g.ann.id, paidMinor: '9999' }] },
        { part: 'payers', expectedMinor: '10000', actualMinor: '9999' },
      ],
      [
        {
          split: { type: 'exact', shares: two.map((u) => ({ userId: u.id, amountMinor: '5001' })) },
        },
        { part: 'split', expectedMinor: '10000', actualMinor: '10002' },
      ],
      [
        {
          split: {
            type: 'percentage',
            shares: two.map((u) => ({ userId: u.id, basisPoints: 4999 })),
          },
        },
        { part: 'split', expectedMinor: '10000', actualMinor: '9998' },
      ],
    ];
    for (const [over, details] of cases) {
      const r = await add({ ...expenseBody(two), ...over });
      expect(error(r)).toEqual([422, 'UNBALANCED_SPLIT']);
      expect(r.body.error.details).toEqual(details);
    }
    expect((await rowCounts(t, g.groupId)).idempotency_keys).toBe(0);
  });

  it('an outsider and a departed member are 422, as payer and as participant', async () => {
    const outsider = await registerUser(t);
    const gone = await joinGroup(t, g.ann, g.groupId);
    await authed(t, gone).del(`/v1/groups/${g.groupId}/members/${gone.id}`).expect(204);
    const { add } = expensesOf(t, g.ann, g.groupId);
    for (const u of [outsider, gone]) {
      for (const body of [
        expenseBody([g.ann, u]),
        expenseBody([g.ann], { payers: [{ userId: u.id, paidMinor: '10000' }] }),
      ]) {
        const r = await add(body);
        expect(error(r)).toEqual([422, 'PARTICIPANT_NOT_MEMBER']);
        expect(r.body.error.details).toEqual({ userIds: [u.id] });
      }
    }
  });

  it('nobody twice, not even with the id written in capital letters', async () => {
    const { add } = expensesOf(t, g.ann, g.groupId);
    for (const twice of [g.ann.id, g.ann.id.toUpperCase()]) {
      const split = { type: 'equal' as const, participants: [g.ann.id, twice] };
      expect(error(await add(expenseBody([g.ann], { split })))).toEqual([400, 'VALIDATION_FAILED']);
      const payers = [g.ann.id, twice].map((userId) => ({ userId, paidMinor: '5000' }));
      expect(error(await add(expenseBody([g.ann], { payers })))).toEqual([
        400,
        'VALIDATION_FAILED',
      ]);
    }
  });

  it('the same expense key twice is EXPENSE_EXISTS, in this and in any other group', async () => {
    const body = expenseBody([g.ann]);
    await expensesOf(t, g.ann, g.groupId).add(body).expect(201);
    expect(error(await expensesOf(t, g.ann, g.groupId).add(body))).toEqual([409, 'EXPENSE_EXISTS']);
    const other = await createGroup(t, g.ann);
    expect(error(await expensesOf(t, g.ann, other).add(body))).toEqual([409, 'EXPENSE_EXISTS']);
    expect((await rowCounts(t, g.groupId)).expenses).toBe(1);
  });

  it('100 people and the largest amount', async () => {
    const [u] = [g.ann];
    const ids = (
      await t.pool.query(
        `INSERT INTO users (email, password_hash, display_name)
         SELECT gen_random_uuid() || '@example.com', 'h', 'P' || i FROM generate_series(1, 99) i RETURNING id`,
      )
    ).rows.map((r) => r.id as string);
    await t.pool.query(
      `INSERT INTO group_members (group_id, user_id, role) SELECT $1, unnest($2::uuid[]), 'member'`,
      [g.groupId, ids],
    );
    const r = await expensesOf(t, u!, g.groupId).add(
      expenseBody([g.ann], {
        totalMinor: '100000000000',
        split: { type: 'equal', participants: [g.ann.id, ...ids] },
      }),
    );
    expect(r.status).toBe(201);
    expect(r.body.split.shares).toHaveLength(100);
    const over = expenseBody([g.ann], { totalMinor: '100000000001' });
    expect(error(await expensesOf(t, u!, g.groupId).add(over))).toEqual([400, 'VALIDATION_FAILED']);
  });
});

describe('dates', () => {
  it('tomorrow UTC is accepted, the day after and 30 February are refused', async () => {
    const clock = new FakeClock(new Date('2026-12-31T20:00:00Z'));
    const app = await createTestApp({ clock });
    try {
      const u = await registerUser(app);
      const id = await createGroup(app, u);
      const { add } = expensesOf(app, u, id);
      const on = (expenseDate: string) => add(expenseBody([u], { expenseDate }));
      expect((await on('2027-01-01')).status).toBe(201);
      for (const bad of ['2027-01-02', '2026-02-30', '1999-12-31', '31.12.2026']) {
        const r = await on(bad);
        expect([bad, ...error(r)]).toEqual([bad, 400, 'VALIDATION_FAILED']);
        expect(r.body.error.details.fields).toHaveProperty('expenseDate');
      }
    } finally {
      await app.close();
    }
  });

  it('a date is the same day in every time zone', async () => {
    const day = '2026-12-31';
    const body = expenseBody([g.ann], { expenseDate: day });
    const before = process.env.TZ;
    try {
      for (const tz of ['Asia/Kolkata', 'America/New_York', 'Pacific/Auckland']) {
        process.env.TZ = tz;
        expect(new Date(2026, 0, 1).getTimezoneOffset()).not.toBe(0); // the zone really is in effect
        const key = randomUUID();
        const api = expensesOf(t, g.ann, g.groupId);
        const r = await api.add({ ...body, expenseKey: key });
        expect([tz, r.body.expenseDate]).toEqual([tz, day]);
        expect((await api.detail(key)).body.expense.expenseDate).toBe(day);
        expect((await api.list('?limit=1')).body.items[0].expenseDate).toBe(day);
      }
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });
});

describe('PUT expense', () => {
  it('adds revision 2, a reversal and new entries, and moves the balances by the difference', async () => {
    const body = expenseBody([g.ann, g.bob]);
    const key = body.expenseKey as string;
    await expensesOf(t, g.ann, g.groupId).add(body).expect(201);
    // Bob edits Ann's expense (D2), and takes himself out in favour of Cy
    const r = await expensesOf(t, g.bob, g.groupId).edit(
      key,
      editBody(body, 1, {
        totalMinor: '12000',
        payers: [{ userId: g.ann.id, paidMinor: '12000' }],
        split: { type: 'equal', participants: [g.ann.id, g.cy.id] },
      }),
    );
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      version: 2,
      totalMinor: '12000',
      createdBy: { displayName: 'Ann' },
      editedBy: { displayName: 'Bob' },
    });
    const s = await stored(t, g.groupId);
    expect(s.balances).toEqual(
      balanceMap([
        [g.ann.id, 6000n],
        [g.cy.id, -6000n],
      ]),
    );
    expect(s.ledger).toEqual(s.balances);
    const txns = await t.pool.query(
      `SELECT t.kind, e.version FROM ledger_transactions t JOIN expenses e ON e.id = t.expense_id
       WHERE t.group_id = $1 ORDER BY t.group_seq, t.kind DESC`,
      [g.groupId],
    );
    expect(txns.rows).toEqual([
      { kind: 'expense', version: 1 },
      { kind: 'expense_reversal', version: 1 },
      { kind: 'expense', version: 2 },
    ]);
  });

  it('the same content is a no-op: same version, no sequence, no event', async () => {
    const body = expenseBody([g.ann, g.bob, g.cy]);
    const api = expensesOf(t, g.ann, g.groupId);
    const first = await api.add(body);
    const before = await rowCounts(t, g.groupId);
    const seq = async () =>
      (await t.pool.query('SELECT last_seq FROM group_sequences WHERE group_id = $1', [g.groupId]))
        .rows[0].last_seq;
    const seqBefore = await seq();
    const reordered = { type: 'equal', participants: [g.cy.id, g.ann.id, g.bob.id] };
    const r = await api.edit(body.expenseKey as string, editBody(body, 1, { split: reordered }));
    expect([r.status, r.body]).toEqual([200, first.body]);
    expect(await seq()).toBe(seqBefore);
    expect(await rowCounts(t, g.groupId)).toEqual({ ...before, idempotency_keys: 2 });
  });

  it('a stale baseVersion is 409 with the current version, and changes nothing', async () => {
    const body = expenseBody([g.ann, g.bob]);
    const key = body.expenseKey as string;
    const api = expensesOf(t, g.ann, g.groupId);
    await api.add(body).expect(201);
    await api.edit(key, editBody(body, 1, { description: 'Lunch' })).expect(200);
    const before = await rowCounts(t, g.groupId);
    for (const stale of [1, 3]) {
      const r = await api.edit(key, editBody(body, stale, { description: 'Brunch' }));
      expect(error(r)).toEqual([409, 'EXPENSE_VERSION_CONFLICT']);
      expect(r.body.error.details).toEqual({ currentVersion: 2 });
    }
    expect(error(await api.del(key, 1))).toEqual([409, 'EXPENSE_VERSION_CONFLICT']);
    expect(await rowCounts(t, g.groupId)).toEqual(before);
  });

  it('the odd paisa stays with the same person when an edit does not touch the split', async () => {
    const body = expenseBody([g.ann, g.bob, g.cy]);
    const api = expensesOf(t, g.ann, g.groupId);
    const first = await api.add(body);
    const r = await api.edit(
      body.expenseKey as string,
      editBody(body, 1, { description: 'Dinner at the beach', category: null }),
    );
    expect([r.body.version, r.body.category]).toEqual([2, null]);
    expect(r.body.split).toEqual(first.body.split);
  });

  it('someone who left is protected: 409 if their balance would move, 200 if it would not', async () => {
    const leaver = await joinGroup(t, g.ann, g.groupId, 'Lee');
    const api = expensesOf(t, g.ann, g.groupId);
    const old = expenseBody([g.ann, leaver]);
    const key = old.expenseKey as string;
    await api.add(old).expect(201);
    // Lee pays the debt back with a second expense and leaves with zero
    await api
      .add(
        expenseBody([leaver], {
          totalMinor: '5000',
          split: { type: 'equal', participants: [g.ann.id] },
        }),
      )
      .expect(201);
    await authed(t, leaver).del(`/v1/groups/${g.groupId}/members/${leaver.id}`).expect(204);

    const bigger = editBody(old, 1, {
      totalMinor: '20000',
      payers: [{ userId: g.ann.id, paidMinor: '20000' }],
    });
    for (const r of [await api.edit(key, bigger), await api.del(key, 1)]) {
      expect(error(r)).toEqual([409, 'MEMBER_LEFT']);
      expect(r.body.error.details).toEqual({ names: ['Lee'] });
    }
    const text = await api.edit(key, editBody(old, 1, { description: 'Old dinner' }));
    expect([text.status, text.body.version]).toEqual([200, 2]);
    // more money, but Lee's share stays the same
    const sameShare = editBody(old, 2, {
      totalMinor: '15000',
      payers: [{ userId: g.ann.id, paidMinor: '15000' }],
      split: {
        type: 'exact',
        shares: [
          { userId: g.bob.id, amountMinor: '10000' },
          { userId: leaver.id, amountMinor: '5000' },
        ],
      },
    });
    expect((await api.edit(key, sameShare)).status).toBe(200);
    // and Lee cannot be added to another expense
    const other = expenseBody([g.ann, g.bob]);
    await api.add(other).expect(201);
    const adding = editBody(other, 1, {
      split: { type: 'equal', participants: [g.ann.id, leaver.id] },
    });
    expect(error(await api.edit(other.expenseKey as string, adding))).toEqual([
      422,
      'PARTICIPANT_NOT_MEMBER',
    ]);
    const s = await stored(t, g.groupId);
    expect([s.balances.get(leaver.id), s.ledger.get(leaver.id)]).toEqual([undefined, undefined]);
  });
});

describe('DELETE expense', () => {
  it('leaves a tombstone, reverses the ledger and brings the balances back', async () => {
    const body = expenseBody([g.ann, g.bob, g.cy]);
    const key = body.expenseKey as string;
    const api = expensesOf(t, g.cy, g.groupId);
    await api.add(body).expect(201);
    const r = await api.del(key, 1);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      deleted: true,
      version: 2,
      description: 'Dinner',
      totalMinor: '10000',
      payers: [],
      split: { shares: [] },
    });
    const s = await stored(t, g.groupId);
    expect([s.balances.size, s.ledger.size]).toEqual([0, 0]);
    expect((await api.list()).body.items).toEqual([]);
  });

  it('deleted is final, whatever the version says', async () => {
    const body = expenseBody([g.ann, g.bob]);
    const key = body.expenseKey as string;
    const api = expensesOf(t, g.ann, g.groupId);
    await api.add(body).expect(201);
    await api.del(key, 1).expect(200);
    for (const v of [1, 2]) {
      expect(error(await api.edit(key, editBody(body, v)))).toEqual([409, 'EXPENSE_DELETED']);
      expect(error(await api.del(key, v))).toEqual([409, 'EXPENSE_DELETED']);
    }
    expect(error(await api.add(body))).toEqual([409, 'EXPENSE_EXISTS']);
  });
});

describe('expenses and groups', () => {
  it('a key from another group is 404 on every route', async () => {
    const body = expenseBody([g.ann, g.bob]);
    const key = body.expenseKey as string;
    await expensesOf(t, g.ann, g.groupId).add(body).expect(201);
    const mine = expensesOf(t, g.ann, await createGroup(t, g.ann)); // Ann may use both groups
    for (const r of [
      await mine.detail(key),
      await mine.edit(
        key,
        editBody(body, 1, { split: { type: 'equal', participants: [g.ann.id] } }),
      ),
      await mine.del(key, 1),
    ])
      expect(error(r)).toEqual([404, 'NOT_FOUND']);
  });

  it('an archived group refuses writes and still answers reads', async () => {
    const body = expenseBody([g.ann]);
    const key = body.expenseKey as string;
    const api = expensesOf(t, g.ann, g.groupId);
    const opKey = randomUUID();
    const first = await api.add(body, { key: opKey });
    await authed(t, g.ann).del(`/v1/groups/${g.groupId}`).expect(204);
    for (const r of [
      await api.add(expenseBody([g.ann])),
      await api.edit(key, editBody(body, 1, { description: 'x' })),
      await api.del(key, 1),
    ])
      expect(error(r)).toEqual([409, 'GROUP_ARCHIVED']);
    expect((await api.list()).body.items).toHaveLength(1);
    expect((await api.detail(key)).status).toBe(200);
    expect((await api.balances()).status).toBe(200);
    // "Try again" after a lost answer must still say "saved", because it was
    const retry = await api.add(body, { key: opKey });
    expect([retry.status, retry.body]).toEqual([201, first.body]);
  });

  it('a group with open balances cannot be archived', async () => {
    const body = expenseBody([g.ann, g.bob]);
    const api = expensesOf(t, g.ann, g.groupId);
    await api.add(body).expect(201);
    const archive = () => authed(t, g.ann).del(`/v1/groups/${g.groupId}`);
    expect(error(await archive())).toEqual([409, 'GROUP_HAS_BALANCES']);
    await api.del(body.expenseKey as string, 1).expect(200);
    expect((await archive()).status).toBe(204);
  });

  it('a member with a real balance cannot leave until it is settled', async () => {
    const api = expensesOf(t, g.ann, g.groupId);
    const body = expenseBody([g.ann, g.bob]);
    await api.add(body).expect(201);
    const leave = () => authed(t, g.bob).del(`/v1/groups/${g.groupId}/members/${g.bob.id}`);
    expect(error(await leave())).toEqual([409, 'MEMBER_HAS_BALANCE']);
    await api.del(body.expenseKey as string, 1).expect(200);
    expect((await leave()).status).toBe(204);
  });
});

describe('GET expenses', () => {
  it('newest day first, then newest added first; an edit keeps the place', async () => {
    const api = expensesOf(t, g.ann, g.groupId);
    const add = async (description: string, expenseDate: string) => {
      const body = expenseBody([g.ann, g.bob], { description, expenseDate });
      await api.add(body).expect(201);
      return body;
    };
    const names = async () =>
      (await api.list()).body.items.map((i: { description: string }) => i.description);
    await add('old day', '2026-01-05');
    const first = await add('first', '2026-02-01');
    await add('second', '2026-02-01');
    await add('third', '2026-02-01');
    await add('oldest day', '2025-12-31');
    expect(await names()).toEqual(['third', 'second', 'first', 'old day', 'oldest day']);
    await api
      .edit(first.expenseKey as string, editBody(first, 1, { description: 'first!' }))
      .expect(200);
    expect(await names()).toEqual(['third', 'second', 'first!', 'old day', 'oldest day']);
  });

  it('walking all pages gives every expense once, also while others add and edit', async () => {
    const api = expensesOf(t, g.ann, g.groupId);
    const other = expensesOf(t, g.bob, g.groupId);
    const bodies = [];
    for (let i = 0; i < 12; i++) {
      const body = expenseBody([g.ann, g.bob], {
        description: `e${i}`,
        expenseDate: `2026-03-0${1 + (i % 3)}`,
      });
      await api.add(body).expect(201);
      bodies.push(body);
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const r = await api.list(`?limit=5${cursor ? `&cursor=${cursor}` : ''}`);
      const page = expenseListResponseSchema.parse(r.body);
      seen.push(...page.items.map((i) => i.expenseKey));
      cursor = page.nextCursor;
      pages++;
      // someone adds a newer expense and edits an old one between two pages
      await other.add(expenseBody([g.bob])).expect(201);
      const old = bodies[pages]!;
      await other
        .edit(old.expenseKey as string, editBody(old, 1, { description: `edited ${pages}` }))
        .expect(200);
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(12);
    expect(new Set(seen)).toEqual(new Set(bodies.map((b) => b.expenseKey)));
  });

  it('exactly one full page has no next page', async () => {
    const api = expensesOf(t, g.ann, g.groupId);
    for (let i = 0; i < 2; i++) await api.add(expenseBody([g.ann])).expect(201);
    const r = await api.list('?limit=2');
    expect([r.body.items.length, r.body.nextCursor]).toEqual([2, null]);
  });

  it('a damaged cursor and a silly limit are 400', async () => {
    const api = expensesOf(t, g.ann, g.groupId);
    const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    for (const q of [
      '?cursor=abc',
      '?cursor=',
      `?cursor=${b64(['2026-01-01'])}`,
      `?cursor=${b64(['2026-02-30', '1'])}`,
      `?cursor=${b64(['2026-01-01', '1; DROP TABLE users'])}`,
      `?cursor=${b64(['2026-01-01', '99999999999999999999'])}`,
      `?cursor=${b64({ a: 1 })}`,
      '?limit=0',
      '?limit=51',
      '?limit=x',
      '?page=2',
    ])
      expect([q, ...error(await api.list(q))]).toEqual([q, 400, 'VALIDATION_FAILED']);
  });

  it('shows my part of each expense, with a fixed number of queries', async () => {
    const api = expensesOf(t, g.ann, g.groupId);
    await api.add(expenseBody([g.ann, g.bob], { description: 'mine' })).expect(201);
    await api
      .add(
        expenseBody([g.bob, g.cy], {
          description: 'theirs',
          payers: [
            { userId: g.bob.id, paidMinor: '2000' },
            { userId: g.cy.id, paidMinor: '5000' },
            { userId: g.ann.id, paidMinor: '3000' },
          ],
        }),
      )
      .expect(201);
    const r = expenseListResponseSchema.parse((await api.list()).body);
    expect(r.items).toMatchObject([
      {
        description: 'theirs',
        yourPaidMinor: 3000n,
        yourOwedMinor: 0n,
        payerNames: ['Cy', 'Ann'],
        payerCount: 3,
      },
      {
        description: 'mine',
        yourPaidMinor: 10000n,
        yourOwedMinor: 5000n,
        payerNames: ['Ann'],
        payerCount: 1,
      },
    ]);

    const spy = jest.spyOn(Client.prototype, 'query');
    try {
      const queries = async (n: number) => {
        spy.mockClear();
        await api.list(`?limit=${n}`).expect(200);
        return spy.mock.calls.length;
      };
      const one = await queries(1);
      expect(one).toBe(3); // the guard, the page, the names
      expect(await queries(2)).toBe(one);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('GET expense', () => {
  it('tells who changed what, also after the delete', async () => {
    const body = expenseBody([g.ann, g.bob]);
    const key = body.expenseKey as string;
    await expensesOf(t, g.ann, g.groupId).add(body).expect(201);
    await expensesOf(t, g.bob, g.groupId)
      .edit(
        key,
        editBody(body, 1, {
          totalMinor: '9000',
          payers: [{ userId: g.ann.id, paidMinor: '9000' }],
          expenseDate: '2026-01-01',
        }),
      )
      .expect(200);
    await expensesOf(t, g.cy, g.groupId).del(key, 2).expect(200);
    const r = await expensesOf(t, g.ann, g.groupId).detail(key);
    const d = expenseDetailResponseSchema.strict().parse(r.body);
    expect(d.expense).toMatchObject({ deleted: true, version: 3 });
    expect(d.history).toMatchObject([
      { version: 1, kind: 'create', by: { displayName: 'Ann' }, totalMinor: 10000n, changed: [] },
      {
        version: 2,
        kind: 'edit',
        by: { displayName: 'Bob' },
        totalMinor: 9000n,
        changed: ['date', 'amount'],
      },
      { version: 3, kind: 'delete', by: { displayName: 'Cy' }, totalMinor: 9000n, changed: [] },
    ]);
    expect(error(await expensesOf(t, g.ann, g.groupId).detail(randomUUID()))).toEqual([
      404,
      'NOT_FOUND',
    ]);
  });
});

describe('GET balances', () => {
  it('sums to zero, lists everybody active, and leaves out people who left with zero', async () => {
    const gone = await joinGroup(t, g.ann, g.groupId);
    await authed(t, gone).del(`/v1/groups/${g.groupId}/members/${gone.id}`).expect(204);
    const api = expensesOf(t, g.ann, g.groupId);
    await api.add(expenseBody([g.ann, g.bob])).expect(201);
    const r = await api.balances();
    const b = balancesResponseSchema.strict().parse(r.body);
    expect(b).toEqual({
      currency: 'INR',
      items: [
        { userId: g.ann.id, displayName: 'Ann', active: true, balanceMinor: 5000n },
        { userId: g.bob.id, displayName: 'Bob', active: true, balanceMinor: -5000n },
        { userId: g.cy.id, displayName: 'Cy', active: true, balanceMinor: 0n },
      ],
    });
  });
});

describe('events and logs', () => {
  const SECRET = 'Surprise party for Bob';
  it('payloads match the schemas, logs and events never carry what they should not', async () => {
    const body = expenseBody([g.ann, g.bob], {
      description: SECRET,
      totalMinor: '7654321',
    });
    const key = body.expenseKey as string;
    const api = expensesOf(t, g.ann, g.groupId);
    const from = t.logs.length;
    await api.add(body).expect(201);
    await api
      .edit(key, editBody(body, 1, { split: { type: 'equal', participants: [g.ann.id, g.cy.id] } }))
      .expect(200);
    await api.edit(key, editBody(body, 1)).expect(409);
    await api.del(key, 2).expect(200);

    const ev = await t.pool.query(
      `SELECT event_type, aggregate_type, aggregate_id, actor_id, payload FROM outbox
       WHERE group_id = $1 AND event_type LIKE 'expense.%' ORDER BY created_at`,
      [g.groupId],
    );
    expect(ev.rows.map((r) => r.event_type)).toEqual([
      'expense.created',
      'expense.edited',
      'expense.deleted',
    ]);
    for (const r of ev.rows) {
      const { meta, ...payload } = r.payload;
      expect(meta.requestId).toEqual(expect.any(String));
      expect(r).toMatchObject({ aggregate_type: 'expense', aggregate_id: key, actor_id: g.ann.id });
      eventPayloadSchemas[r.event_type as EmittedEventType].strict().parse(payload);
      expect(JSON.stringify(payload)).not.toContain('@');
    }
    // Bob was taken out by the edit and still hears about it
    expect(new Set(ev.rows[1].payload.people)).toEqual(new Set([g.ann.id, g.bob.id, g.cy.id]));
    expect(ev.rows[1].payload).toMatchObject({ changed: ['split'], previousTotalMinor: '7654321' });

    const lines = t.logs.slice(from).join('');
    expect(lines).toContain('expense written');
    expect(lines).toContain(key);
    for (const secret of [SECRET, '7654321', '3827160', 'Ann"', g.ann.email])
      expect(lines).not.toContain(secret);
  });

  it('a database check that fires is logged without amounts', async () => {
    const from = t.logs.length;
    const spy = jest.spyOn(t.container.expenseQueries, 'balances').mockRejectedValue(
      Object.assign(new Error('expense x does not reconcile: total=7654321 payers=5 splits=-5'), {
        code: '23514',
        constraint: 'some_check',
      }),
    );
    try {
      expect(error(await expensesOf(t, g.ann, g.groupId).balances())).toEqual([500, 'INTERNAL']);
    } finally {
      spy.mockRestore();
    }
    const line = t.logs.slice(from).join('');
    expect(line).toContain('some_check');
    expect(line).toContain('total=? payers=? splits=?');
  });
});
