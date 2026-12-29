import { is } from 'drizzle-orm';
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core';
import * as schema from '../../src/db/postgres/schema';
import { createGroup, joinGroup } from '../helpers/groups';
import { createTestApp, registerUser, type TestApp } from '../helpers/testApp';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());
const rejects = (text: string, params: unknown[]) =>
  expect(t.pool.query(text, params)).rejects.toMatchObject({ code: '23514' });

describe('db invariants', () => {
  it('direct SQL leaving a group ownerless fails on commit with 23514', async () => {
    const o = await registerUser(t);
    const id = await createGroup(t, o);
    const c = await t.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('UPDATE group_members SET left_at = now() WHERE group_id = $1', [id]); // deferred: no error yet
      await expect(c.query('COMMIT')).rejects.toMatchObject({ code: '23514' });
    } finally {
      c.release();
    }
  });

  it('revoked family stays revoked; used token stays used; group currency immutable; member rows undeletable', async () => {
    const o = await registerUser(t);
    const id = await createGroup(t, o);
    await joinGroup(t, o, id);
    await t.container.auth.refresh(o.refreshToken, {
      requestId: 'r',
      ip: '1.1.1.1',
      userAgent: null,
    });
    await rejects(
      `UPDATE refresh_tokens SET used_at = NULL WHERE used_at IS NOT NULL AND family_id IN (SELECT id FROM refresh_token_families WHERE user_id = $1)`,
      [o.id],
    );
    await t.pool.query(
      `UPDATE refresh_token_families SET revoked_at = now(), revoked_reason = 'logout' WHERE user_id = $1`,
      [o.id],
    );
    await rejects(
      `UPDATE refresh_token_families SET revoked_at = NULL, revoked_reason = NULL WHERE user_id = $1`,
      [o.id],
    );
    await rejects(`UPDATE groups SET currency = 'USD' WHERE id = $1`, [id]);
    await rejects(`DELETE FROM group_members WHERE group_id = $1`, [id]);
  });
});

describe('migrations', () => {
  it('0000 and 0001 apply to an empty database; columns and named indexes match schema.ts', async () => {
    // globalSetup applied both to a fresh database; here we compare the result with the Drizzle mirror
    const tables = (Object.values(schema) as unknown[]).filter((x): x is PgTable => is(x, PgTable));
    expect(tables.length).toBe(21);
    for (const table of tables) {
      const cfg = getTableConfig(table);
      const cols = await t.pool.query(
        `SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
        [cfg.name],
      );
      const actual = cols.rows.map((r) => `${r.column_name}:${r.is_nullable === 'NO'}`).sort();
      const pk = new Set(cfg.primaryKeys.flatMap((k) => k.columns.map((c) => c.name)));
      const declared = cfg.columns
        .map((c) => `${c.name}:${c.notNull || c.primary || pk.has(c.name)}`)
        .sort();
      expect({ table: cfg.name, columns: declared }).toEqual({ table: cfg.name, columns: actual });
      const idx = await t.pool.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1`,
        [cfg.name],
      );
      const names = idx.rows.map((r) => r.indexname);
      for (const i of cfg.indexes) expect(names).toContain(i.config.name);
    }
  });
});
