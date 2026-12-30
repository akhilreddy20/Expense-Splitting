import request from 'supertest';
import { sql } from '../../src/db/postgres/tx';
import { authed, createTestApp, freshIp, registerUser, type TestApp } from '../helpers/testApp';

let admin: TestApp;
beforeAll(async () => {
  admin = await createTestApp();
});
afterAll(() => admin.close());

const kill = (pids: number[]) =>
  admin.pool.query('SELECT pg_terminate_backend(p) FROM unnest($1::int[]) p', [pids]);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('database connection loss', () => {
  it('idle connections closed by the server do not crash the process, and the next request works', async () => {
    const t = await createTestApp();
    try {
      const u = await registerUser(t);
      const pids = await Promise.all(
        [1, 2, 3].map(
          async () =>
            (await t.pool.query('SELECT pg_backend_pid() AS pid, pg_sleep(0.05)')).rows[0].pid,
        ),
      );
      await kill(pids);
      await pause(100);
      expect((await authed(t, u).get('/v1/me')).status).toBe(200);
    } finally {
      await t.close();
    }
  });

  it('a connection lost in the middle of a transaction rejects, and is never reused', async () => {
    const t = await createTestApp();
    try {
      let pid = 0;
      const work = t.container.runTx(async (tx) => {
        pid = (await sql(tx).query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
        await sql(tx).query('SELECT pg_sleep(5)');
      });
      const outcome = expect(work).rejects.toMatchObject({ code: '57P01' });
      while (pid === 0) await pause(10);
      await kill([pid]);
      await outcome;
      for (let i = 0; i < 5; i++) {
        const next = await t.container.runTx((tx) =>
          sql(tx).query<{ pid: number }>('SELECT pg_backend_pid() AS pid'),
        );
        expect(next.rows[0]!.pid).not.toBe(pid);
      }
    } finally {
      await t.close();
    }
  });

  it('a connection lost between two statements rejects instead of crashing', async () => {
    const t = await createTestApp();
    try {
      const work = t.container.runTx(async (tx) => {
        const pid = (await sql(tx).query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))
          .rows[0]!.pid;
        await kill([pid]);
        await pause(100); // the socket closes while no query is running
        await sql(tx).query('SELECT 1');
      });
      await expect(work).rejects.toThrow();
      expect((await t.pool.query('SELECT 1 AS ok')).rows[0].ok).toBe(1);
    } finally {
      await t.close();
    }
  });

  it('an unreachable database is a 503 DEPENDENCY_UNAVAILABLE without internals', async () => {
    const t = await createTestApp({ env: { DATABASE_URL: 'postgres://u:p@localhost:1/nothing' } });
    try {
      const res = await request(t.app)
        .post('/v1/auth/login')
        .set('X-Forwarded-For', freshIp())
        .send({ email: 'a@b.co', password: 'x' });
      expect([res.status, res.body.error.code]).toEqual([503, 'DEPENDENCY_UNAVAILABLE']);
      expect(JSON.stringify(res.body)).not.toMatch(/ECONN|localhost|:1/);
    } finally {
      await t.close();
    }
  });
});
