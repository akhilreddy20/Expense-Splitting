/**
 * Phase 0 connectivity check. Proves, against the real stores:
 *  - PostgreSQL: connects, the migration is applied, a transaction commits, and BIGINT arrives as a
 *    string that we convert to an exact bigint (the ADR-007 pitfall, demonstrated).
 *  - MongoDB: connects, ensureMongoIndexes() succeeds, a write/read round-trip works.
 *  - Redis: connects and PING/SET/GET work.
 * Usage: npm run smoke
 */
import { MongoClient } from 'mongodb';
import { Redis } from 'ioredis';
import { Pool } from 'pg';
import { loadStoreConfig, loadDotEnvIfPresent } from '../src/config';
import { ensureMongoIndexes, COLLECTIONS } from '../src/db/mongo/collections';

const EXPECTED_TABLES = [
  'users',
  'refresh_token_families',
  'refresh_tokens',
  'groups',
  'group_members',
  'group_invites',
  'group_sequences',
  'group_changes',
  'expenses',
  'expense_payers',
  'expense_splits',
  'settlements',
  'ledger_transactions',
  'ledger_entries',
  'balances',
  'webhook_events',
  'idempotency_keys',
  'outbox',
  'devices',
  'notification_preferences',
  'notification_deliveries',
];

function assert(cond: boolean, message: string): asserts cond {
  if (!cond) throw new Error(`SMOKE FAILED: ${message}`);
}

async function checkPostgres(url: string): Promise<void> {
  const pool = new Pool({ connectionString: url, max: 1 });
  const client = await pool.connect();
  try {
    const { rows } = await client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    const present = new Set(rows.map((r) => r.table_name));
    const missing = EXPECTED_TABLES.filter((t) => !present.has(t));
    assert(missing.length === 0, `missing tables (run npm run db:migrate): ${missing.join(', ')}`);

    // A real transaction: temp table, bigint beyond 2^53, aggregate, commit.
    await client.query('BEGIN');
    await client.query('CREATE TEMP TABLE smoke_money (amount bigint NOT NULL) ON COMMIT DROP');
    await client.query('INSERT INTO smoke_money VALUES ($1), ($2)', ['9007199254740993', '7']);
    const { rows: out } = await client.query<{ amount: string; total: string }>(
      'SELECT (SELECT amount FROM smoke_money ORDER BY amount DESC LIMIT 1) AS amount, SUM(amount) AS total FROM smoke_money',
    );
    await client.query('COMMIT');

    const first = out[0];
    assert(first !== undefined, 'no row returned');
    assert(typeof first.amount === 'string', 'node-postgres should return BIGINT as a string');
    assert(BigInt(first.amount) === 9007199254740993n, 'bigint must stay exact');
    assert(
      String(Number(first.amount)) !== first.amount,
      'a JS number would have corrupted the value',
    );
    assert(BigInt(first.total) === 9007199254741000n, 'SUM(bigint) is exact');
    console.log(
      `postgres ok (${EXPECTED_TABLES.length} tables, transaction committed, bigint exact)`,
    );
  } finally {
    client.release();
    await pool.end();
  }
}

async function checkMongo(url: string, dbName: string): Promise<void> {
  const client = new MongoClient(url, { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    const db = client.db(dbName);
    await db.command({ ping: 1 });
    await ensureMongoIndexes(db);
    const col = db.collection(COLLECTIONS.activityEvents);
    const eventId = '00000000-0000-0000-0000-00000000beef';
    await col.updateOne({ eventId }, { $setOnInsert: { eventId, smoke: true } }, { upsert: true });
    await col.updateOne({ eventId }, { $setOnInsert: { eventId, smoke: true } }, { upsert: true });
    assert(
      (await col.countDocuments({ eventId })) === 1,
      'upsert by unique eventId must stay at 1 doc',
    );
    await col.deleteOne({ eventId });
    console.log('mongo ok (indexes ensured, idempotent upsert verified)');
  } finally {
    await client.close();
  }
}

async function checkRedis(url: string): Promise<void> {
  const redis = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1 });
  try {
    await redis.connect();
    assert((await redis.ping()) === 'PONG', 'PING failed');
    await redis.set('smoke:key', 'ok', 'EX', 10);
    assert((await redis.get('smoke:key')) === 'ok', 'SET/GET failed');
    console.log('redis ok');
  } finally {
    redis.disconnect();
  }
}

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const config = loadStoreConfig();
  await checkPostgres(config.DATABASE_URL);
  await checkMongo(config.MONGO_URL, config.MONGO_DB);
  await checkRedis(config.REDIS_URL);
  console.log('SMOKE PASSED');
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
