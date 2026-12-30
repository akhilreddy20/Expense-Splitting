import { randomBytes, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import Redis from 'ioredis';
import type { Pool } from 'pg';
import request from 'supertest';
import { loadConfig, type Config } from '../../src/config';
import { buildContainer, type Container } from '../../src/container';
import { createPool } from '../../src/db/postgres/pool';
import { createApp, type BuiltApp } from '../../src/http/app';
import type { Clock } from '../../src/lib/clock';
import { createLogger } from '../../src/lib/logger';
import type { OutboxRepository } from '../../src/repositories/OutboxRepository';
import { TEST_DATABASE_URL, TEST_REDIS_URL } from './env';

export interface TestApp extends BuiltApp {
  container: Container;
  pool: Pool;
  redis: Redis;
  logs: string[];
  config: Config;
  close(): Promise<void>;
}

export interface TestAppOptions {
  env?: Record<string, string>;
  clock?: Clock;
  outbox?: OutboxRepository;
  redisUrl?: string;
  probes?: Partial<Container['probes']>;
}

export function testEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL,
    MONGO_URL: 'mongodb://localhost:27017',
    REDIS_URL: TEST_REDIS_URL,
    LOG_LEVEL: 'info',
    JWT_ACCESS_SECRET: 'test-access-secret-test-access-secret-0123',
    INVITE_CODE_PEPPER: 'test-invite-pepper-test-invite-pepper-0123',
    // argon2 at minimum cost: tests do not need real hardening, they need speed
    ARGON2_MEMORY_KIB: '1024',
    ARGON2_TIME_COST: '1',
    TRUST_PROXY: '1',
    REDIS_KEY_PREFIX: `t${randomBytes(4).toString('hex')}:`,
    ...extra,
  };
}

export async function createTestApp(opts: TestAppOptions = {}): Promise<TestApp> {
  const config = loadConfig(testEnv(opts.env));
  const logs: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      logs.push(String(chunk));
      cb();
    },
  });
  const pool = createPool(config, { max: 30 });
  const redis = new Redis(opts.redisUrl ?? config.REDIS_URL, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
  });
  redis.on('error', () => undefined);
  if (redis.status !== 'ready') await new Promise<void>((r) => redis.once('ready', () => r()));
  const container = buildContainer({
    config,
    pool,
    redis,
    logger: createLogger('info', stream),
    clock: opts.clock,
    outbox: opts.outbox,
    probes: {
      postgres: async () => void (await pool.query('SELECT 1')),
      redis: async () => void (await redis.ping()),
      mongo: async () => undefined,
      ...opts.probes,
    },
  });
  const built = createApp(container);
  return {
    ...built,
    container,
    pool,
    redis,
    logs,
    config,
    close: async () => {
      await pool.end();
      // Disconnecting twice makes ioredis arm a 2 s timer that nothing clears, which keeps the Jest worker alive.
      if (redis.status === 'end') return;
      const ended = new Promise<void>((r) => redis.once('end', () => r()));
      redis.disconnect();
      await ended;
    },
  };
}

/** Every request gets its own client IP so the per-IP limiters never couple unrelated tests. */
export function freshIp(): string {
  return `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;
}

export interface TestUser {
  id: string;
  email: string;
  password: string;
  accessToken: string;
  refreshToken: string;
  ip: string;
}

export async function registerUser(
  t: TestApp,
  over: Partial<{ email: string; displayName: string; password: string }> = {},
): Promise<TestUser> {
  const ip = freshIp();
  const email = over.email ?? `u-${randomUUID()}@example.com`;
  const password = over.password ?? 'correct horse battery';
  const res = await request(t.app)
    .post('/v1/auth/register')
    .set('X-Forwarded-For', ip)
    .send({ email, password, displayName: over.displayName ?? 'Test User' });
  if (res.status !== 201)
    throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`);
  return {
    id: res.body.user.id,
    email,
    password,
    accessToken: res.body.accessToken,
    refreshToken: res.body.refreshToken,
    ip,
  };
}

export const authed = (t: TestApp, u: TestUser) => ({
  get: (p: string) =>
    request(t.app)
      .get(p)
      .set('Authorization', `Bearer ${u.accessToken}`)
      .set('X-Forwarded-For', u.ip),
  post: (p: string) =>
    request(t.app)
      .post(p)
      .set('Authorization', `Bearer ${u.accessToken}`)
      .set('X-Forwarded-For', u.ip),
  patch: (p: string) =>
    request(t.app)
      .patch(p)
      .set('Authorization', `Bearer ${u.accessToken}`)
      .set('X-Forwarded-For', u.ip),
  del: (p: string) =>
    request(t.app)
      .delete(p)
      .set('Authorization', `Bearer ${u.accessToken}`)
      .set('X-Forwarded-For', u.ip),
});
