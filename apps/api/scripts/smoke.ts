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
import { loadStoreConfig, loadDotEnvIfPresent, type StoreConfig } from '../src/config';
import { databaseLink } from '../src/db/postgres/connection';
import { createPool } from '../src/db/postgres/pool';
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

async function checkPostgres(config: StoreConfig): Promise<void> {
  const pool = createPool(config, { max: 1 });
  const client = await pool.connect();
  try {
    const { rows } = await client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    const present = new Set(rows.map((r) => r.table_name));
    const missing = EXPECTED_TABLES.filter((t) => !present.has(t));
    assert(missing.length === 0, `missing tables (run npm run db:migrate): ${missing.join(', ')}`);

    // 0001 was corrected before release. A database migrated with the first draft cannot purge used tokens.
    const { rows: fk } = await client.query<{ ok: boolean }>(
      `SELECT confdeltype = 'n' AS ok FROM pg_constraint
       WHERE conname = 'refresh_tokens_parent_id_fkey' AND conrelid = 'public.refresh_tokens'::regclass`,
    );
    assert(
      fk[0]?.ok === true,
      'migration 0001 is an outdated draft: recreate this database, then run npm run db:migrate',
    );

    // Supabase publishes the public schema through its Data API. Nothing of ours may be readable there.
    const { rows: open } = await client.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c JOIN pg_roles r ON r.rolname IN ('anon', 'authenticated')
       WHERE c.oid = ANY($1::regclass[]) AND (NOT c.relrowsecurity OR has_table_privilege(r.oid, c.oid, 'SELECT,INSERT,UPDATE,DELETE'))
       GROUP BY c.relname`,
      [EXPECTED_TABLES.map((t) => `public.${t}`)],
    );
    assert(
      open.length === 0,
      `tables exposed through the Supabase Data API (run npm run db:migrate): ${open.map((r) => r.relname).join(', ')}`,
    );

    // Ask the socket, not the server: behind a pooler the server only knows about the pooler's own link.
    const link = databaseLink(config);
    const socket = (client as unknown as { connection: { stream: { encrypted?: boolean } } })
      .connection.stream;
    assert(
      link === 'local' || socket.encrypted === true,
      'the connection to PostgreSQL is not encrypted',
    );
    if (link === 'unverified') {
      console.log(
        'postgres WARNING: encrypted, but the server is not verified. Set DATABASE_CA_CERT (see README).',
      );
    }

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
      `postgres ok (${EXPECTED_TABLES.length} tables, link ${link}, nothing exposed, transaction committed, bigint exact)`,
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
  await checkPostgres(config);
  await checkMongo(config.MONGO_URL, config.MONGO_DB);
  await checkRedis(config.REDIS_URL);
  console.log('SMOKE PASSED');
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
