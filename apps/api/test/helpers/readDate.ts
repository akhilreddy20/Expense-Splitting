import { fromDay, toDay } from '../../../mobile/src/expenses/days';
import { createPool } from '../../src/db/postgres/pool';
import { TEST_DATABASE_URL } from './env';

const two = (d: Date) => String(d.getDate()).padStart(2, '0');

/** Run by timeZones.test.ts in its own process, once per time zone. Prints what this process sees. */
async function main(): Promise<void> {
  const pool = createPool({ DATABASE_URL: TEST_DATABASE_URL });
  const { rows } = await pool.query(`SELECT DATE '2026-12-31' AS day`);
  await pool.end();
  // The app: what the date picker is given, and what the app makes of the answer
  const days = ['2026-01-01', '2026-02-28', '2026-03-08', '2028-02-29', '2026-12-31'];
  const shifted = days.filter((d) => toDay(fromDay(d)) !== d || !d.endsWith(two(fromDay(d))));
  const offset = new Date(2026, 0, 1).getTimezoneOffset();
  process.stdout.write(JSON.stringify({ offset, day: rows[0].day, shifted }));
}
void main();
