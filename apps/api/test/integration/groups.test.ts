import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { groupDtoSchema, memberListResponseSchema } from '@splitledger/shared';
import type { RouteDef } from '../../src/http/routes/define';
import { editBody, expenseBody } from '../helpers/expenses';
import { createGroup, invite, joinGroup } from '../helpers/groups';
import {
  authed,
  createTestApp,
  freshIp,
  registerUser,
  type TestApp,
  type TestUser,
} from '../helpers/testApp';

let t: TestApp;
let owner: TestUser;
let member: TestUser;
let outsider: TestUser;
let groupId: string;

beforeAll(async () => {
  t = await createTestApp();
  owner = await registerUser(t, { displayName: 'Owner' });
  outsider = await registerUser(t);
  groupId = await createGroup(t, owner);
  member = await joinGroup(t, owner, groupId);
});
afterAll(() => t.close());

/** A body that passes validation for each route, so the authorization result is what gets tested. */
const validBody = (path: string, method: string): object | undefined => {
  if (path.includes('expenses') && method === 'post') return expenseBody([owner]);
  if (path.includes('expenses') && method === 'put') return editBody(expenseBody([owner]), 1);
  if (method === 'patch')
    return path.includes('members') ? { role: 'member' } : { name: 'New name' };
  if (method === 'post') return {};
  return undefined;
};
const call = (u: TestUser, method: RouteDef['method'], path: string) => {
  const url = `/v1${path
    .replace(':groupId', groupId)
    .replace(':userId', owner.id)
    .replace(
      /:(inviteId|expenseKey)/,
      randomUUID(),
    )}${path.includes('expenses/') && method === 'delete' ? '?baseVersion=1' : ''}`;
  const r = request(t.app)
    [method](url)
    .set('Authorization', `Bearer ${u.accessToken}`)
    .set('Idempotency-Key', randomUUID())
    .set('X-Forwarded-For', freshIp());
  const body = validBody(path, method);
  return body ? r.send(body) : r;
};

describe('POST /groups', () => {
  it('creates group, owner member, sequence row seq 1, change row, two outbox rows', async () => {
    const id = await createGroup(t, owner, 'Atomic');
    const q = await t.pool.query(
      `SELECT (SELECT last_seq FROM group_sequences WHERE group_id = $1) AS seq,
              (SELECT json_agg(json_build_object('role', role, 'user', user_id)) FROM group_members WHERE group_id = $1) AS members,
              (SELECT json_agg(json_build_object('seq', seq, 'type', entity_type, 'op', op)) FROM group_changes WHERE group_id = $1) AS changes,
              (SELECT json_agg(event_type ORDER BY event_type) FROM outbox WHERE group_id = $1) AS events`,
      [id],
    );
    expect(q.rows[0]).toEqual({
      seq: '1',
      members: [{ role: 'owner', user: owner.id }],
      changes: [{ seq: 1, type: 'member', op: 'create' }],
      events: ['group.created', 'member.joined'],
    });
  });
});

describe('GET /groups', () => {
  it('excludes groups I left or never joined', async () => {
    const u = await joinGroup(t, owner, groupId);
    const mine = await createGroup(t, u, 'Mine');
    const ids = async () =>
      (await authed(t, u).get('/v1/groups')).body.items.map((g: { id: string }) => g.id);
    expect((await ids()).sort()).toEqual([mine, groupId].sort());
    expect((await authed(t, u).del(`/v1/groups/${groupId}/members/${u.id}`)).status).toBe(204);
    expect(await ids()).toEqual([mine]);
  });
});

describe('group routes', () => {
  it('non-member gets 404 on every route', async () => {
    const guarded = t.routes.filter((r) => r.path.includes(':groupId'));
    expect(guarded).toHaveLength(15);
    for (const r of guarded) {
      const res = await call(outsider, r.method, r.path);
      expect([r.method, r.path, res.status, res.body.error?.code]).toEqual([
        r.method,
        r.path,
        404,
        'NOT_FOUND',
      ]);
    }
    // identical to a group that does not exist
    const real = await authed(t, outsider).get(`/v1/groups/${groupId}`);
    const fake = await authed(t, outsider).get(`/v1/groups/${randomUUID()}`);
    expect({ ...real.body.error, requestId: 0 }).toEqual({ ...fake.body.error, requestId: 0 });
  });

  it('member gets 403 FORBIDDEN_ROLE on every owner-only route', async () => {
    const ownerOnly = t.routes.filter((r) => r.group?.roles?.length === 1);
    expect(ownerOnly).toHaveLength(6);
    for (const r of ownerOnly) {
      const res = await call(member, r.method, r.path);
      expect([r.method, r.path, res.status, res.body.error?.code]).toEqual([
        r.method,
        r.path,
        403,
        'FORBIDDEN_ROLE',
      ]);
    }
    // removing somebody else is owner-only too, decided inside the service
    const res = await authed(t, member).del(`/v1/groups/${groupId}/members/${owner.id}`);
    expect([res.status, res.body.error.code]).toEqual([403, 'FORBIDDEN_ROLE']);
  });
});

describe('route table', () => {
  it('every registered path containing :groupId declares group authorization', () => {
    interface Layer {
      route?: { path: string; methods: Record<string, boolean> };
      handle?: { stack?: Layer[] };
    }
    const walk = (stack: Layer[]): string[] =>
      stack.flatMap((l) =>
        l.route
          ? Object.keys(l.route.methods).map((m) => `${m} ${l.route!.path}`)
          : l.handle?.stack
            ? walk(l.handle.stack)
            : [],
      );
    const registered = walk((t.app as unknown as { router: { stack: Layer[] } }).router.stack);
    const declared = new Map(t.routes.map((r) => [`${r.method} ${r.path}`, r]));
    const groupPaths = registered.filter((p) => p.includes(':groupId'));
    expect(groupPaths).toHaveLength(15);
    for (const p of groupPaths)
      expect([p, declared.get(p)?.group !== undefined, declared.get(p)?.auth]).toEqual([
        p,
        true,
        'jwt',
      ]);
    // nothing is mounted outside the table except the two health endpoints
    expect(registered.filter((p) => !declared.has(p)).sort()).toEqual([
      'get /healthz',
      'get /readyz',
    ]);
  });
});

describe('groups and members', () => {
  it('responses match the shared schemas and members never expose an email', async () => {
    const g = await authed(t, member).get(`/v1/groups/${groupId}`);
    expect(groupDtoSchema.strict().parse(g.body).myRole).toBe('member');
    const m = await authed(t, member).get(`/v1/groups/${groupId}/members`);
    expect(memberListResponseSchema.parse(m.body).items.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(m.body)).not.toContain('@');
  });

  it('owner renames the group, and the currency cannot be changed', async () => {
    const id = await createGroup(t, owner);
    const ok = await authed(t, owner).patch(`/v1/groups/${id}`).send({ name: 'Goa' });
    expect([ok.status, ok.body.name]).toEqual([200, 'Goa']);
    expect(
      (await authed(t, owner).patch(`/v1/groups/${id}`).send({ name: 'Goa', currency: 'USD' }))
        .status,
    ).toBe(400);
  });
});

describe('membership', () => {
  it('after leave or removal the user gets 404 on the next request', async () => {
    const id = await createGroup(t, owner);
    const leaver = await joinGroup(t, owner, id);
    const removed = await joinGroup(t, owner, id);
    await authed(t, leaver).del(`/v1/groups/${id}/members/${leaver.id}`).expect(204);
    await authed(t, owner).del(`/v1/groups/${id}/members/${removed.id}`).expect(204);
    for (const u of [leaver, removed])
      expect((await authed(t, u).get(`/v1/groups/${id}`)).status).toBe(404);
    const ev = await t.pool.query(
      `SELECT payload->>'userId' AS u, payload->>'removedBy' AS by FROM outbox WHERE group_id = $1 AND event_type = 'member.left'`,
      [id],
    );
    expect(ev.rows).toEqual(
      expect.arrayContaining([
        { u: leaver.id, by: null },
        { u: removed.id, by: owner.id },
      ]),
    );
  });

  it('cannot demote, remove or leave as the last owner', async () => {
    const id = await createGroup(t, owner);
    const m = await joinGroup(t, owner, id);
    const path = `/v1/groups/${id}/members/${owner.id}`;
    const demote = await authed(t, owner).patch(path).send({ role: 'member' });
    expect([demote.status, demote.body.error.code]).toEqual([409, 'LAST_OWNER']);
    const leave = await authed(t, owner).del(path);
    expect([leave.status, leave.body.error.code]).toEqual([409, 'LAST_OWNER']);
    // with a second owner both are allowed
    await authed(t, owner)
      .patch(`/v1/groups/${id}/members/${m.id}`)
      .send({ role: 'owner' })
      .expect(200);
    await authed(t, owner).del(path).expect(204);
  });

  it('setting the same role is a no-op: no sequence number, no event', async () => {
    const id = await createGroup(t, owner);
    const seq = async () =>
      (await t.pool.query('SELECT last_seq FROM group_sequences WHERE group_id = $1', [id])).rows[0]
        .last_seq;
    const before = await seq();
    await authed(t, owner)
      .patch(`/v1/groups/${id}/members/${owner.id}`)
      .send({ role: 'owner' })
      .expect(200);
    expect(await seq()).toBe(before);
  });

  it('member with a non-zero balance cannot leave and cannot be removed', async () => {
    const id = await createGroup(t, owner);
    const m = await joinGroup(t, owner, id);
    await t.pool.query(
      `INSERT INTO balances (group_id, user_id, currency, balance_minor) VALUES ($1, $2, 'INR', 500), ($1, $3, 'INR', -500)`,
      [id, owner.id, m.id],
    );
    for (const actor of [m, owner]) {
      const r = await authed(t, actor).del(`/v1/groups/${id}/members/${m.id}`);
      expect([r.status, r.body.error.code]).toEqual([409, 'MEMBER_HAS_BALANCE']);
    }
  });
});

describe('archive', () => {
  it('writes return 409 GROUP_ARCHIVED, reads succeed, self-leave succeeds', async () => {
    const id = await createGroup(t, owner);
    const m = await joinGroup(t, owner, id);
    await authed(t, owner).del(`/v1/groups/${id}`).expect(204);
    await authed(t, owner).del(`/v1/groups/${id}`).expect(204); // idempotent
    const n = await t.pool.query(
      `SELECT count(*) FROM outbox WHERE group_id = $1 AND event_type = 'group.archived'`,
      [id],
    );
    expect(n.rows[0].count).toBe('1');

    const a = authed(t, owner);
    const writes = [
      await a.patch(`/v1/groups/${id}`).send({ name: 'x' }),
      await a.post(`/v1/groups/${id}/invites`).send({}),
      await a.patch(`/v1/groups/${id}/members/${m.id}`).send({ role: 'owner' }),
      await a.del(`/v1/groups/${id}/members/${m.id}`),
    ];
    for (const w of writes) expect([w.status, w.body.error.code]).toEqual([409, 'GROUP_ARCHIVED']);
    expect((await a.get(`/v1/groups/${id}`)).body.archivedAt).toEqual(expect.any(String));
    await a.get(`/v1/groups/${id}/members`).expect(200);
    await authed(t, m).del(`/v1/groups/${id}/members/${m.id}`).expect(204);
  });
});

describe('invites', () => {
  it('code returned once; table holds only a 32-byte HMAC; list never exposes codes', async () => {
    const id = await createGroup(t, owner);
    const inv = await invite(t, owner, id, { maxUses: 3 });
    expect(inv.code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    const row = await t.pool.query(
      'SELECT *, octet_length(code_hash) AS n FROM group_invites WHERE id = $1',
      [inv.id],
    );
    expect(row.rows[0].n).toBe(32);
    const list = await authed(t, owner).get(`/v1/groups/${id}/invites`);
    expect(Object.keys(list.body.items[0]).sort()).toEqual([
      'createdAt',
      'expiresAt',
      'id',
      'maxUses',
      'useCount',
    ]);
    const outbox = await t.pool.query('SELECT payload FROM outbox WHERE group_id = $1', [id]);
    const bare = inv.code.replace(/-/g, '');
    for (const text of [
      JSON.stringify(row.rows),
      JSON.stringify(list.body),
      JSON.stringify(outbox.rows),
    ]) {
      expect(text.includes(inv.code) || text.includes(bare)).toBe(false);
    }
  });

  it('unknown, malformed, expired, revoked, exhausted and archived-group codes return identical 404 bodies', async () => {
    const id = await createGroup(t, owner);
    const expired = await invite(t, owner, id);
    await t.pool.query(
      `UPDATE group_invites SET expires_at = now() - interval '1 minute' WHERE id = $1`,
      [expired.id],
    );
    const revoked = await invite(t, owner, id);
    await authed(t, owner).del(`/v1/groups/${id}/invites/${revoked.id}`).expect(204);
    await authed(t, owner).del(`/v1/groups/${id}/invites/${revoked.id}`).expect(204);
    const exhausted = await invite(t, owner, id, { maxUses: 1 });
    await authed(t, member).post('/v1/invites/accept').send({ code: exhausted.code }).expect(200);
    const archivedGroup = await createGroup(t, owner);
    const archived = await invite(t, owner, archivedGroup);
    await authed(t, owner).del(`/v1/groups/${archivedGroup}`).expect(204);

    const u = await registerUser(t);
    const bodies: unknown[] = [];
    for (const code of [
      '0000-0000-0000',
      '!!',
      expired.code,
      revoked.code,
      exhausted.code,
      archived.code,
    ]) {
      const r = await authed(t, u).post('/v1/invites/accept').send({ code });
      expect([code, r.status]).toEqual([code, 404]);
      bodies.push({ ...r.body.error, requestId: 0 });
    }
    for (const b of bodies) expect(b).toEqual(bodies[0]);
    expect(bodies[0]).toMatchObject({ code: 'INVITE_INVALID' });
  });

  it('ALREADY_MEMBER leaves use_count unchanged', async () => {
    const inv = await invite(t, owner, groupId);
    const r = await authed(t, owner).post('/v1/invites/accept').send({ code: inv.code });
    expect([r.status, r.body.error.code]).toEqual([409, 'ALREADY_MEMBER']);
    expect(
      (await t.pool.query('SELECT use_count FROM group_invites WHERE id = $1', [inv.id])).rows[0]
        .use_count,
    ).toBe(0);
  });

  it('a user who left can rejoin and keeps one membership row, as a plain member', async () => {
    const id = await createGroup(t, owner);
    const u = await joinGroup(t, owner, id);
    await authed(t, owner)
      .patch(`/v1/groups/${id}/members/${u.id}`)
      .send({ role: 'owner' })
      .expect(200);
    await authed(t, u).del(`/v1/groups/${id}/members/${u.id}`).expect(204);
    const { code } = await invite(t, owner, id);
    const r = await authed(t, u)
      .post('/v1/invites/accept')
      .send({ code: code.toLowerCase().replace(/-/g, ' ') });
    expect([r.status, r.body.group.myRole]).toEqual([200, 'member']);
    const rows = await t.pool.query(
      'SELECT role, left_at FROM group_members WHERE group_id = $1 AND user_id = $2',
      [id, u.id],
    );
    expect(rows.rows).toEqual([{ role: 'member', left_at: null }]);
  });

  it('an invite id from another group is 404', async () => {
    const other = await createGroup(t, owner);
    const inv = await invite(t, owner, other);
    expect((await authed(t, owner).del(`/v1/groups/${groupId}/invites/${inv.id}`)).status).toBe(
      404,
    );
  });
});
