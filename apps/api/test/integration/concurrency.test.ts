import { createGroup, invite, joinGroup } from '../helpers/groups';
import { createTestApp, registerUser, type TestApp } from '../helpers/testApp';

const META = { requestId: 'race', ip: '127.0.0.1', userAgent: null };
let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => {
  // a retry in the logs means two code paths take locks in different orders
  expect(t.logs.join('')).not.toContain('transaction retried');
  return t.close();
});

const codes = (rs: PromiseSettledResult<unknown>[]) =>
  rs.map((r) =>
    r.status === 'fulfilled' ? 'ok' : ((r.reason as { code?: string }).code ?? String(r.reason)),
  );
const count = (list: string[], x: string) => list.filter((c) => c === x).length;

describe('concurrency', () => {
  it('20 parallel accepts of a 5-use invite admit exactly 5, zero deadlocks', async () => {
    const owner = await registerUser(t);
    const id = await createGroup(t, owner);
    const inv = await invite(t, owner, id, { maxUses: 5 });
    const users = await Promise.all(Array.from({ length: 20 }, () => registerUser(t)));
    const out = codes(
      await Promise.allSettled(users.map((u) => t.container.invites.accept(u.id, inv.code, META))),
    );
    expect([count(out, 'ok'), count(out, 'INVITE_INVALID')]).toEqual([5, 15]);
    const q = await t.pool.query(
      `SELECT (SELECT use_count FROM group_invites WHERE id = $2) AS uses,
              (SELECT count(*)::int FROM group_members WHERE group_id = $1 AND left_at IS NULL) AS members,
              (SELECT last_seq::int FROM group_sequences WHERE group_id = $1) AS seq,
              (SELECT count(*)::int FROM group_changes WHERE group_id = $1) AS changes`,
      [id, inv.id],
    );
    expect(q.rows[0]).toEqual({ uses: 5, members: 6, seq: 6, changes: 6 });
  });

  it('two owners demoting each other 50 times never leaves a group ownerless', async () => {
    const a = await registerUser(t);
    const id = await createGroup(t, a);
    const b = await joinGroup(t, a, id);
    const m = t.container.members;
    await m.changeRole(id, a.id, b.id, 'owner', META);
    for (let i = 0; i < 50; i++) {
      const out = codes(
        await Promise.allSettled([
          m.changeRole(id, a.id, b.id, 'member', META),
          m.changeRole(id, b.id, a.id, 'member', META),
        ]),
      );
      expect(out.sort()).toEqual(['FORBIDDEN_ROLE', 'ok']); // the loser is no longer an owner when it gets the lock
      const owners = await t.pool.query(
        `SELECT user_id FROM group_members WHERE group_id = $1 AND role = 'owner' AND left_at IS NULL`,
        [id],
      );
      expect(owners.rowCount).toBe(1);
      const winner = owners.rows[0].user_id as string;
      await m.changeRole(id, winner, winner === a.id ? b.id : a.id, 'owner', META);
    }
  });

  it('10 parallel refreshes with one token: no deadlock, linear chain, at most one unused token', async () => {
    const u = await registerUser(t);
    const out = codes(
      await Promise.allSettled(
        Array.from({ length: 10 }, () => t.container.auth.refresh(u.refreshToken, META)),
      ),
    );
    expect(count(out, 'ok') + count(out, 'REFRESH_REUSED') + count(out, 'REFRESH_INVALID')).toBe(
      10,
    );
    expect(count(out, 'ok')).toBe(2); // the rotation, and one forgiven retry
    const toks = await t.pool.query(
      `SELECT rt.id, rt.parent_id, rt.used_at FROM refresh_tokens rt JOIN refresh_token_families f ON f.id = rt.family_id WHERE f.user_id = $1`,
      [u.id],
    );
    expect(toks.rows.filter((r) => r.used_at === null).length).toBeLessThanOrEqual(1);
    const parents = toks.rows.map((r) => r.parent_id).filter(Boolean);
    expect(new Set(parents).size).toBe(parents.length);
  });

  it('owner removes while member leaves: one effect, one member.left row', async () => {
    const owner = await registerUser(t);
    for (let i = 0; i < 10; i++) {
      const id = await createGroup(t, owner);
      const m = await joinGroup(t, owner, id);
      const out = codes(
        await Promise.allSettled([
          t.container.members.remove(id, owner.id, m.id, META),
          t.container.members.remove(id, m.id, m.id, META),
        ]),
      );
      expect(out.sort()).toEqual(['NOT_FOUND', 'ok']);
      const ev = await t.pool.query(
        `SELECT count(*)::int AS n FROM outbox WHERE group_id = $1 AND event_type = 'member.left'`,
        [id],
      );
      expect(ev.rows[0].n).toBe(1);
    }
  });

  it('one user accepting the same invite twice at once joins once and spends one use', async () => {
    const owner = await registerUser(t);
    for (let i = 0; i < 10; i++) {
      const id = await createGroup(t, owner);
      const inv = await invite(t, owner, id);
      const u = await registerUser(t);
      const accept = () => t.container.invites.accept(u.id, inv.code, META);
      expect(codes(await Promise.allSettled([accept(), accept()])).sort()).toEqual([
        'ALREADY_MEMBER',
        'ok',
      ]);
      const q = await t.pool.query('SELECT use_count FROM group_invites WHERE id = $1', [inv.id]);
      expect(q.rows[0].use_count).toBe(1);
    }
  });

  it('every membership writer and archive waits for the group lock', async () => {
    const owner = await registerUser(t);
    const id = await createGroup(t, owner);
    const a = await joinGroup(t, owner, id);
    const b = await joinGroup(t, owner, id);
    const joiner = await registerUser(t);
    const inv = await invite(t, owner, id);
    const writers: [string, () => Promise<unknown>][] = [
      ['accept', () => t.container.invites.accept(joiner.id, inv.code, META)],
      ['changeRole', () => t.container.members.changeRole(id, owner.id, a.id, 'owner', META)],
      ['remove', () => t.container.members.remove(id, owner.id, b.id, META)],
      ['archive', () => t.container.groups.archive(id, owner.id, META)],
    ];
    for (const [name, write] of writers) {
      const holder = await t.pool.connect();
      try {
        await holder.query('BEGIN');
        await holder.query('SELECT 1 FROM group_sequences WHERE group_id = $1 FOR UPDATE', [id]);
        // The writer must block before it touches any member, invite or group row, not merely at the end.
        const pending = write();
        let settled = false;
        void pending.finally(() => (settled = true)).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 150));
        expect([name, settled]).toEqual([name, false]);
        await holder.query(`SET LOCAL lock_timeout = '100ms'`);
        await holder.query('SELECT 1 FROM group_members WHERE group_id = $1 FOR UPDATE', [id]);
        await holder.query('SELECT 1 FROM group_invites WHERE group_id = $1 FOR UPDATE', [id]);
        await holder.query('SELECT 1 FROM groups WHERE id = $1 FOR UPDATE', [id]);
        await holder.query('COMMIT');
        await pending;
      } finally {
        holder.release();
      }
    }
  });
});
