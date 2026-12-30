/**
 * Applies the SQL migrations in src/db/postgres/migrations (forward-only), tracked by drizzle's
 * own migrations table. Usage: npm run db:migrate
 */
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { loadStoreConfig, loadDotEnvIfPresent } from '../src/config';
import { createPool } from '../src/db/postgres/pool';

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const config = loadStoreConfig();
  const pool = createPool(config, { max: 1 });
  try {
    await migrate(drizzle(pool), {
      migrationsFolder: path.join(__dirname, '../src/db/postgres/migrations'),
    });
    console.log('migrations applied');
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
