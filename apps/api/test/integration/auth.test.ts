import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { Tx } from '../../src/db/postgres/tx';
import { OutboxRepository } from '../../src/repositories/OutboxRepository';
import { PasswordService } from '../../src/services/PasswordService';
import { FakeClock } from '../helpers/fakeClock';
import { authed, createTestApp, freshIp, registerUser, type TestApp } from '../helpers/testApp';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

const post = (path: string, body: unknown, ip = freshIp(), app = t) =>
  request(app.app)
    .post(path)
    .set('X-Forwarded-For', ip)
    .send(body as object);

describe('POST /auth/register', () => {
  it('creates user, family, token and outbox row together', async () => {
    const u = await registerUser(t);
    const q = await t.pool.query(
      `SELECT (SELECT count(*) FROM refresh_token_families WHERE user_id = $1) AS fams,
              (SELECT count(*) FROM refresh_tokens rt JOIN refresh_token_families f ON f.id = rt.family_id WHERE f.user_id = $1) AS toks,
              (SELECT count(*) FROM outbox WHERE event_type = 'auth.registered' AND aggregate_id = $1) AS evts`,
      [u.id],
    );
    expect(q.rows[0]).toEqual({ fams: '1', toks: '1', evts: '1' });
  });

  it('injected outbox failure leaves no user, family or token', async () => {
    class Boom extends OutboxRepository {
      override async append(_tx: Tx): Promise<void> {
        throw new Error('outbox down');
      }
    }
    const broken = await createTestApp({ outbox: new Boom() });
    try {
      const email = `boom-${randomUUID()}@example.com`;
      const res = await post(
        '/v1/auth/register',
        { email, password: 'correct horse battery', displayName: 'X' },
        freshIp(),
        broken,
      );
      expect(res.status).toBe(500);
      expect(res.body.error.code).toBe('INTERNAL');
      expect(JSON.stringify(res.body)).not.toContain('outbox down'); // internals never leak
      expect((await t.pool.query('SELECT 1 FROM users WHERE email = $1', [email])).rowCount).toBe(
        0,
      );
    } finally {
      await broken.close();
    }
  });

  it('the longest allowed display name fits the database limit, emoji included', async () => {
    const displayName = '🔥'.repeat(80);
    const u = await registerUser(t, { displayName });
    const row = await t.pool.query('SELECT display_name FROM users WHERE id = $1', [u.id]);
    expect(row.rows[0].display_name).toBe(displayName);
  });

  it('Foo@x.com then foo@x.com gives 409 EMAIL_TAKEN', async () => {
    const local = `Foo-${randomUUID()}`;
    await registerUser(t, { email: `${local}@x.com` });
    const res = await post('/v1/auth/register', {
      email: `${local.toLowerCase()}@X.COM`,
      password: 'correct horse battery',
      displayName: 'B',
    });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });
});

describe('auth storage', () => {
  it('password_hash is argon2id, token_hash is 32 bytes, no raw token or password in any table', async () => {
    const u = await registerUser(t, { password: 'a very distinctive passphrase' });
    const pw = await t.pool.query('SELECT password_hash FROM users WHERE id = $1', [u.id]);
    expect(pw.rows[0].password_hash).toMatch(/^\$argon2id\$/);
    const th = await t.pool.query(
      `SELECT octet_length(token_hash) AS n FROM refresh_tokens rt JOIN refresh_token_families f ON f.id = rt.family_id WHERE f.user_id = $1`,
      [u.id],
    );
    expect(th.rows[0].n).toBe(32);
    const dump = JSON.stringify([
      (await t.pool.query('SELECT * FROM users WHERE id = $1', [u.id])).rows,
      (
        await t.pool.query(
          'SELECT rt.* FROM refresh_tokens rt JOIN refresh_token_families f ON f.id = rt.family_id WHERE f.user_id = $1',
          [u.id],
        )
      ).rows,
      (await t.pool.query('SELECT * FROM outbox WHERE aggregate_id = $1', [u.id])).rows,
    ]);
    expect(dump).not.toContain(u.refreshToken);
    expect(dump).not.toContain('a very distinctive passphrase');
  });
});

describe('POST /auth/login', () => {
  it('200 AuthResponse; 401 INVALID_CREDENTIALS identical for unknown and wrong', async () => {
    const u = await registerUser(t);
    const ok = await post('/v1/auth/login', { email: u.email, password: u.password });
    expect(ok.status).toBe(200);
    expect(Object.keys(ok.body).sort()).toEqual([
      'accessToken',
      'accessTokenExpiresAt',
      'refreshToken',
      'refreshTokenExpiresAt',
      'user',
    ]);
    expect(ok.body.user).toEqual({ id: u.id, email: u.email, displayName: 'Test User' });

    const wrong = await post('/v1/auth/login', { email: u.email, password: 'wrong password here' });
    const unknown = await post('/v1/auth/login', {
      email: `nobody-${randomUUID()}@x.com`,
      password: 'wrong password here',
    });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    const strip = (b: { error: Record<string, unknown> }) => ({ ...b.error, requestId: undefined });
    expect(strip(wrong.body)).toEqual(strip(unknown.body));
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('writes an auth.login event with request metadata', async () => {
    const u = await registerUser(t);
    await post('/v1/auth/login', {
      email: u.email,
      password: u.password,
      deviceLabel: 'Pixel',
    }).set('X-Request-Id', 'login-meta-1');
    const e = await t.pool.query(
      `SELECT payload FROM outbox WHERE event_type = 'auth.login' AND aggregate_id = $1`,
      [u.id],
    );
    expect(e.rows[0].payload).toMatchObject({
      deviceLabel: 'Pixel',
      meta: { requestId: 'login-meta-1' },
    });
  });
});

describe('POST /auth/refresh', () => {
  it('returns a new pair and the old token no longer works after grace', async () => {
    const clock = new FakeClock(new Date());
    const app = await createTestApp({ clock });
    try {
      const u = await registerUser(app);
      const r1 = await post('/v1/auth/refresh', { refreshToken: u.refreshToken }, u.ip, app);
      expect(r1.status).toBe(200);
      expect(r1.body.refreshToken).not.toBe(u.refreshToken);
      clock.advance(11_000);
      const replay = await post('/v1/auth/refresh', { refreshToken: u.refreshToken }, u.ip, app);
      expect(replay.status).toBe(401);
      expect(replay.body.error.code).toBe('REFRESH_REUSED');
    } finally {
      await app.close();
    }
  });

  it('replay returns REFRESH_REUSED, family revoked, outbox row written, successor also rejected; the revocation is committed', async () => {
    const clock = new FakeClock(new Date());
    const app = await createTestApp({ clock });
    try {
      const u = await registerUser(app);
      const r1 = await post('/v1/auth/refresh', { refreshToken: u.refreshToken }, u.ip, app);
      clock.advance(11_000);
      expect(
        (await post('/v1/auth/refresh', { refreshToken: u.refreshToken }, u.ip, app)).body.error
          .code,
      ).toBe('REFRESH_REUSED');
      const successor = await post(
        '/v1/auth/refresh',
        { refreshToken: r1.body.refreshToken },
        u.ip,
        app,
      );
      expect(successor.status).toBe(401);
      expect(successor.body.error.code).toBe('REFRESH_INVALID');
      // read through a different pool: the 401 response did not roll the revocation back
      const fam = await t.pool.query(
        `SELECT revoked_reason FROM refresh_token_families WHERE user_id = $1`,
        [u.id],
      );
      expect(fam.rows).toEqual([{ revoked_reason: 'reuse_detected' }]);
      const ev = await t.pool.query(
        `SELECT count(*) FROM outbox WHERE event_type = 'auth.refresh_reuse_detected' AND aggregate_id = $1`,
        [u.id],
      );
      expect(ev.rows[0].count).toBe('1');
    } finally {
      await app.close();
    }
  });
});

describe('POST /auth/logout and /auth/logout-all', () => {
  it('logout revokes the session family; second call is 204', async () => {
    const u = await registerUser(t);
    expect((await authed(t, u).post('/v1/auth/logout').send({})).status).toBe(204);
    expect((await authed(t, u).post('/v1/auth/logout').send({})).status).toBe(204);
    const r = await post('/v1/auth/refresh', { refreshToken: u.refreshToken }, u.ip);
    expect(r.body.error.code).toBe('REFRESH_INVALID');
  });

  it('logout-all revokes all live families and writes auth.logout_all', async () => {
    const u = await registerUser(t);
    const second = await post('/v1/auth/login', { email: u.email, password: u.password }, u.ip);
    expect((await authed(t, u).post('/v1/auth/logout-all').send({})).status).toBe(204);
    for (const token of [u.refreshToken, second.body.refreshToken]) {
      expect((await post('/v1/auth/refresh', { refreshToken: token }, u.ip)).status).toBe(401);
    }
    const e = await t.pool.query(
      `SELECT payload->>'revokedFamilies' AS n FROM outbox WHERE event_type = 'auth.logout_all' AND aggregate_id = $1`,
      [u.id],
    );
    expect(e.rows[0].n).toBe('2');
  });
});

describe('authentication failures', () => {
  it('missing, malformed and expired tokens give the documented codes', async () => {
    const clock = new FakeClock(new Date());
    const app = await createTestApp({ clock });
    try {
      const u = await registerUser(app);
      const noHeader = await request(app.app).get('/v1/me').set('X-Forwarded-For', freshIp());
      expect(noHeader.status).toBe(401);
      expect(noHeader.body.error.code).toBe('UNAUTHENTICATED');
      const bad = await request(app.app)
        .get('/v1/me')
        .set('Authorization', 'Bearer nope')
        .set('X-Forwarded-For', freshIp());
      expect(bad.body.error.code).toBe('UNAUTHENTICATED');
      clock.advance(16 * 60_000);
      const expired = await authed(app, u).get('/v1/me');
      expect(expired.status).toBe(401);
      expect(expired.body.error.code).toBe('TOKEN_EXPIRED');
    } finally {
      await app.close();
    }
  });
});

describe('database failure during logout', () => {
  it('is reported as an error, never as a successful 204', async () => {
    const app = await createTestApp();
    const u = await registerUser(app);
    await app.pool.end(); // every query now fails
    const res = await authed(app, u).post('/v1/auth/logout').send({});
    expect(res.status).toBe(500);
    app.redis.disconnect();
  });
});

describe('AuthService.login', () => {
  it('unknown email burns a hash, so it costs the same as a wrong password', async () => {
    const burn = jest.spyOn(PasswordService.prototype, 'burn');
    try {
      await post('/v1/auth/login', { email: `ghost-${randomUUID()}@x.com`, password: 'whatever' });
      expect(burn).toHaveBeenCalledTimes(1);
    } finally {
      burn.mockRestore();
    }
  });

  it('a disabled user gets INVALID_CREDENTIALS even with the right password', async () => {
    const u = await registerUser(t);
    await t.pool.query('UPDATE users SET disabled_at = now() WHERE id = $1', [u.id]);
    const res = await post('/v1/auth/login', { email: u.email, password: u.password });
    expect([res.status, res.body.error.code]).toEqual([401, 'INVALID_CREDENTIALS']);
  });

  it('upgrades an outdated password hash on successful login', async () => {
    const u = await registerUser(t);
    const strong = await createTestApp({
      env: { ARGON2_MEMORY_KIB: '2048', ARGON2_TIME_COST: '2' },
    });
    try {
      await post('/v1/auth/login', { email: u.email, password: u.password }, u.ip, strong).expect(
        200,
      );
      const row = await t.pool.query('SELECT password_hash FROM users WHERE id = $1', [u.id]);
      expect(row.rows[0].password_hash).toContain('m=2048,t=2');
      await post('/v1/auth/login', { email: u.email, password: u.password }, u.ip, strong).expect(
        200,
      );
    } finally {
      await strong.close();
    }
  });
});
