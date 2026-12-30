import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import Redis from 'ioredis';
import { Pool } from 'pg';
import { TEST_DATABASE_URL, TEST_REDIS_URL } from './env';

/** Tests need the Docker databases. Say so, instead of a blank AggregateError or a 30 s timeout per file. */
async function requireServices(pg: Pool, pgHost: string): Promise<void> {
  const redis = new Redis(TEST_REDIS_URL, { lazyConnect: true, retryStrategy: () => null });
  redis.on('error', () => undefined);
  const down: string[] = [];
  await pg.query('SELECT 1').catch((e: { code?: string; errors?: { code?: string }[] }) => {
    // localhost is tried over IPv6 and IPv4; when both fail Node wraps them in an AggregateError
    if (![e, ...(e.errors ?? [])].some((x) => x.code === 'ECONNREFUSED')) throw e; // a wrong password, for example, must stay visible
    down.push(`PostgreSQL (${pgHost})`);
  });
  await redis.connect().catch(() => down.push(`Redis (${new URL(TEST_REDIS_URL).host})`));
  redis.disconnect();
  if (down.length > 0) {
    throw new Error(
      `Not running: ${down.join(' and ')}. Start Docker Desktop, then run: npm run db:up`,
    );
  }
}

/** Creates a fresh splitledger_test database and applies every migration once per Jest run. */
export default async function globalSetup(): Promise<void> {
  const url = new URL(TEST_DATABASE_URL);
  const dbName = url.pathname.slice(1);
  // This setup DROPS the database. Never let a wrong TEST_DATABASE_URL point it at real data.
  if (!/_test$/.test(dbName)) {
    throw new Error(`TEST_DATABASE_URL must name a database ending in "_test", got "${dbName}"`);
  }
  const admin = new URL(TEST_DATABASE_URL);
  admin.pathname = '/postgres';
  const adminPool = new Pool({ connectionString: admin.toString(), max: 1 });
  try {
    await requireServices(adminPool, url.host);
    await adminPool.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await adminPool.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await adminPool.end();
  }
  const pool = new Pool({ connectionString: TEST_DATABASE_URL, max: 1 });
  try {
    await migrate(drizzle(pool), {
      migrationsFolder: path.join(__dirname, '../../src/db/postgres/migrations'),
    });
  } finally {
    await pool.end();
  }
}
