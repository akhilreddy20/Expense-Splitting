import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { sha256 } from '../../src/lib/crypto';
import { LoginThrottle } from '../../src/services/LoginThrottle';
import { apiErrorBodySchema } from '@splitledger/shared';
import { authed, createTestApp, freshIp, registerUser, type TestApp } from '../helpers/testApp';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp({ env: { CORS_ORIGINS: 'https://app.example.com' } });
});
afterAll(() => t.close());

const fill = (path: string) => path.replace(/:\w+/g, () => randomUUID());

describe('every route', () => {
  it('unknown body field is rejected with VALIDATION_FAILED', async () => {
    const u = await registerUser(t);
    const g = await authed(t, u).post('/v1/groups').send({ name: 'G', currency: 'INR' });
    const withBody = t.routes.filter((r) => r.schemas.body);
    expect(withBody.length).toBeGreaterThanOrEqual(9);
    for (const r of withBody) {
      const path = `/v1${r.path.replace(':groupId', g.body.id).replace(/:\w+/g, () => u.id)}`;
      const res = await request(t.app)
        [r.method](path)
        .set('Authorization', `Bearer ${u.accessToken}`)
        .set('X-Forwarded-For', freshIp())
        .send({ definitelyNotAField: 1 });
      expect([r.path, res.status, res.body.error?.code]).toEqual([
        r.path,
        400,
        'VALIDATION_FAILED',
      ]);
      expect(JSON.stringify(res.body.error.details)).toContain('definitelyNotAField');
    }
  });

  it('jwt routes reject anonymous callers before validating', async () => {
    for (const r of t.routes.filter((x) => x.auth === 'jwt')) {
      const res = await request(t.app)
        [r.method](`/v1${fill(r.path)}`)
        .set('X-Forwarded-For', freshIp());
      expect([r.path, res.status, res.body.error.code]).toEqual([r.path, 401, 'UNAUTHENTICATED']);
    }
  });
});

describe('body limits', () => {
  const login = () => request(t.app).post('/v1/auth/login').set('X-Forwarded-For', freshIp());

  it('413 for over 100 kb, 400 for malformed JSON and for a wrong content type', async () => {
    const big = await login().send({ email: 'a@b.co', password: 'x'.repeat(110_000) });
    expect([big.status, big.body.error.code]).toEqual([413, 'PAYLOAD_TOO_LARGE']);
    const bad = await login().set('Content-Type', 'application/json').send('{"email": ');
    expect([bad.status, bad.body.error.code]).toEqual([400, 'VALIDATION_FAILED']);
    const form = await login().type('form').send({ email: 'a@b.co' });
    expect([form.status, form.body.error.code]).toEqual([400, 'VALIDATION_FAILED']);
  });
});

describe('hostile input is a 400, never a 500', () => {
  const code = (r: request.Response) => [r.status, r.body.error?.code];
  const invalid = [400, 'VALIDATION_FAILED'];

  it('characters the databases cannot store', async () => {
    const u = await registerUser(t);
    for (const bad of ['a\\u0000b', 'a\\nb', 'x\\ud800y', '\\udc00']) {
      const res = await authed(t, u)
        .post('/v1/groups')
        .set('Content-Type', 'application/json')
        .send(`{"name":"${bad}","currency":"INR"}`);
      expect([bad, ...code(res)]).toEqual([bad, ...invalid]);
    }
    const ok = await authed(t, u)
      .post('/v1/groups')
      .send({ name: 'Goa 🏖️ नमस्ते', currency: 'INR' });
    expect([ok.status, ok.body.name]).toEqual([201, 'Goa 🏖️ नमस्ते']);
  });

  it('broken percent-encoding and a corrupt compressed body', async () => {
    const u = await registerUser(t);
    expect(code(await authed(t, u).get('/v1/groups/%E0%A4%A'))).toEqual(invalid);
    const gz = await request(t.app)
      .post('/v1/auth/login')
      .set({
        'X-Forwarded-For': freshIp(),
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
      })
      .send('not gzip');
    expect(code(gz)).toEqual(invalid);
  });
});

describe('errors', () => {
  it('every non-2xx has code, message, requestId; X-Request-Id echoed or generated', async () => {
    const echoed = await request(t.app).get('/v1/me').set('X-Request-Id', 'my-request-1');
    expect(echoed.headers['x-request-id']).toBe('my-request-1');
    expect(apiErrorBodySchema.parse(echoed.body).error.requestId).toBe('my-request-1');

    const unsafe = await request(t.app).get('/nope').set('X-Request-Id', 'bad id with spaces');
    expect(unsafe.status).toBe(404);
    expect(unsafe.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(apiErrorBodySchema.parse(unsafe.body).error.requestId).toBe(
      unsafe.headers['x-request-id'],
    );
  });
});

describe('http hardening', () => {
  it('helmet headers present; unknown Origin gets no CORS allowance', async () => {
    const res = await request(t.app).get('/healthz').set('Origin', 'https://evil.example');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['strict-transport-security']).toBeDefined();
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
    const ok = await request(t.app).get('/healthz').set('Origin', 'https://app.example.com');
    expect(ok.headers['access-control-allow-origin']).toBe('https://app.example.com');
  });
});

describe('logging', () => {
  it('register, login, refresh and invites produce no log line containing the password, tokens or code', async () => {
    const password = `pw-${randomUUID()}`;
    const u = await registerUser(t, { password });
    const post = (p: string, b: object) =>
      request(t.app).post(p).set('X-Forwarded-For', u.ip).send(b);
    const login = await post('/v1/auth/login', { email: u.email, password });
    await post('/v1/auth/login', { email: u.email, password: `${password}-wrong` });
    const refresh = await post('/v1/auth/refresh', { refreshToken: login.body.refreshToken });
    const g = await authed(t, u).post('/v1/groups').send({ name: 'G', currency: 'INR' });
    const inv = await authed(t, u).post(`/v1/groups/${g.body.id}/invites`).send({});
    expect(inv.status).toBe(201);
    await authed(t, u).post('/v1/invites/accept').send({ code: inv.body.code });

    const all = t.logs.join('');
    expect(all).toContain('request completed');
    expect(all).toContain('failed login');
    expect(all).toContain('/groups/:groupId/invites'); // the pattern, never the raw URL
    for (const secret of [
      password,
      u.email,
      u.accessToken,
      u.refreshToken,
      login.body.accessToken,
      login.body.refreshToken,
      refresh.body.refreshToken,
      inv.body.code,
      g.body.id,
    ]) {
      expect(all.includes(secret)).toBe(false);
    }
  });
});

describe('rate limit', () => {
  it('11th login in one minute returns 429 with Retry-After', async () => {
    const ip = freshIp();
    const go = () =>
      request(t.app)
        .post('/v1/auth/login')
        .set('X-Forwarded-For', ip)
        .send({ email: `${randomUUID()}@x.com`, password: 'x' });
    for (let i = 0; i < 10; i++) expect((await go()).status).toBe(401);
    const res = await go();
    expect([res.status, res.body.error.code]).toEqual([429, 'RATE_LIMITED']);
    const retry = Number(res.headers['retry-after']);
    expect(retry).toBeGreaterThanOrEqual(1);
    expect(retry).toBeLessThanOrEqual(60);
  });

  it('changing IPv6 address inside one network does not dodge the limit', async () => {
    const net = `2001:db8:${Math.floor(Math.random() * 0xffff).toString(16)}:1`;
    const statuses: number[] = [];
    for (let i = 1; i <= 11; i++) {
      const res = await request(t.app)
        .post('/v1/auth/login')
        .set('X-Forwarded-For', `${net}::${i.toString(16)}`)
        .send({ email: `${randomUUID()}@x.com`, password: 'x' });
      statuses.push(res.status);
    }
    expect(statuses).toEqual([...Array(10).fill(401), 429]);
  });

  it('failed-login counters always expire, and the window is not extended by later failures', async () => {
    const throttle = new LoginThrottle(t.redis, t.config.REDIS_KEY_PREFIX);
    const email = `${randomUUID()}@x.com`;
    await throttle.recordFailure(email, '10.1.1.1');
    const keys = await t.redis.keys(
      `${t.config.REDIS_KEY_PREFIX}lf:*${sha256(email).toString('hex')}*`,
    );
    expect(keys).toHaveLength(2);
    for (const k of keys) {
      expect(await t.redis.ttl(k)).toBeGreaterThan(3590);
      await t.redis.expire(k, 100);
    }
    await throttle.recordFailure(email, '10.1.1.1');
    for (const k of keys)
      expect([await t.redis.get(k), (await t.redis.ttl(k)) <= 100]).toEqual(['2', true]);
  });

  it('11th failed login for one email and IP returns 429 even with the right password; success resets the pair counter', async () => {
    const u = await registerUser(t);
    const throttleKeys = async () =>
      (await t.redis.keys(`${t.config.REDIS_KEY_PREFIX}lf:ei:*:${u.ip}`)).length;
    const login = (password: string) =>
      t.container.auth
        .login({ email: u.email, password }, { requestId: 'r', ip: u.ip, userAgent: null })
        .then(
          () => 'ok',
          (e: { code: string }) => e.code,
        );
    expect(await login('wrong')).toBe('INVALID_CREDENTIALS');
    expect(await throttleKeys()).toBe(1);
    expect(await login(u.password)).toBe('ok');
    expect(await throttleKeys()).toBe(0);
    for (let i = 0; i < 10; i++) expect(await login('wrong')).toBe('INVALID_CREDENTIALS');
    expect(await login(u.password)).toBe('RATE_LIMITED');
  });

  it('with Redis down, login still works and the in-memory limiter still caps abuse', async () => {
    const app = await createTestApp();
    const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const u = await registerUser(app);
      app.redis.disconnect();
      const ip = freshIp();
      const login = await request(app.app)
        .post('/v1/auth/login')
        .set('X-Forwarded-For', ip)
        .send({ email: u.email, password: u.password });
      expect(login.status).toBe(200);
      let limited = 0;
      for (let i = 0; i < 1210; i++) {
        if ((await request(app.app).get('/healthz').set('X-Forwarded-For', ip)).status === 429)
          limited++;
      }
      expect(limited).toBeGreaterThan(0);
    } finally {
      quiet.mockRestore();
      await app.close();
    }
  });
});

describe('GET /readyz', () => {
  it('200 degraded when Mongo is down, 503 when PostgreSQL is down', async () => {
    const down = async () => {
      throw new Error('down');
    };
    const noMongo = await createTestApp({ probes: { mongo: down } });
    const noPg = await createTestApp({ probes: { postgres: down } });
    try {
      const a = await request(noMongo.app).get('/readyz');
      expect([a.status, a.body]).toEqual([
        200,
        { status: 'degraded', postgres: 'ok', redis: 'ok', mongo: 'down' },
      ]);
      const b = await request(noPg.app).get('/readyz');
      expect([b.status, b.body.status]).toEqual([503, 'down']);
    } finally {
      await noMongo.close();
      await noPg.close();
    }
  });

  it('a probe that hangs is reported down after about a second', async () => {
    const app = await createTestApp({
      probes: { mongo: () => new Promise<void>(() => undefined) },
    });
    try {
      const started = Date.now();
      const res = await request(app.app).get('/readyz');
      expect([res.status, res.body.mongo]).toEqual([200, 'down']);
      expect(Date.now() - started).toBeGreaterThanOrEqual(950);
    } finally {
      await app.close();
    }
  });
});
