import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { TEST_DATABASE_URL } from './env';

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
