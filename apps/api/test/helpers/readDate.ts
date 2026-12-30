import { createPool } from '../../src/db/postgres/pool';
import { TEST_DATABASE_URL } from './env';

/** Run by timeZones.test.ts in its own process, once per time zone. Prints what this process sees. */
async function main(): Promise<void> {
  const pool = createPool({ DATABASE_URL: TEST_DATABASE_URL });
  const { rows } = await pool.query(`SELECT DATE '2026-12-31' AS day`);
  await pool.end();
  const offset = new Date(2026, 0, 1).getTimezoneOffset();
  process.stdout.write(JSON.stringify({ offset, day: rows[0].day }));
}
void main();
