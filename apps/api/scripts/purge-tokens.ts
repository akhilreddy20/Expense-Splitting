/**
 * Deletes refresh tokens past retention (ADR-011). Safe to run at any time and repeatedly; schedule it daily.
 * Usage: npm run tokens:purge -w apps/api
 */
import { loadDotEnvIfPresent, loadStoreConfig } from '../src/config';
import { createPool } from '../src/db/postgres/pool';
import { createTxRunner } from '../src/db/postgres/tx';
import { RefreshTokenRepository } from '../src/repositories/RefreshTokenRepository';

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const pool = createPool(loadStoreConfig().DATABASE_URL, 1);
  try {
    const n = await createTxRunner(pool)((tx) =>
      new RefreshTokenRepository().purge(tx, new Date()),
    );
    console.log(`purged ${n} refresh tokens`);
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
