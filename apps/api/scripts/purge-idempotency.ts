/**
 * Deletes idempotency keys older than 7 days (ADR-016). Safe to run at any time and repeatedly; schedule it daily.
 * Usage: npm run idempotency:purge -w apps/api
 */
import { loadDotEnvIfPresent, loadStoreConfig } from '../src/config';
import { createPool } from '../src/db/postgres/pool';
import { createTxRunner } from '../src/db/postgres/tx';
import { IdempotencyRepository } from '../src/repositories/IdempotencyRepository';

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const pool = createPool(loadStoreConfig(), { max: 1 });
  try {
    const n = await createTxRunner(pool)((tx) => new IdempotencyRepository().purge(tx, new Date()));
    console.log(`purged ${n} idempotency keys`);
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
