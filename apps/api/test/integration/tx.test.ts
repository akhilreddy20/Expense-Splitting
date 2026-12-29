import { Pool } from 'pg';
import { createTxRunner, sql } from '../../src/db/postgres/tx';
import { TEST_DATABASE_URL } from '../helpers/env';

const pool = new Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
afterAll(() => pool.end());

describe('createTxRunner', () => {
  it('retries deadlock and serialization errors at most twice, and nothing else', async () => {
    const retries: string[] = [];
    const run = createTxRunner(pool, { onRetry: (c) => retries.push(c) });
    let calls = 0;
    const fail = (code: string) => async () => {
      calls++;
      throw Object.assign(new Error(code), { code });
    };
    await expect(run(fail('40P01'))).rejects.toMatchObject({ code: '40P01' });
    expect(calls).toBe(3);
    expect(retries).toEqual(['40P01', '40P01']);
    calls = 0;
    await expect(run(fail('23505'))).rejects.toMatchObject({ code: '23505' });
    expect(calls).toBe(1);
  });

  it('does not report success when a swallowed statement error aborted the transaction', async () => {
    const run = createTxRunner(pool);
    await expect(
      run(async (tx) => {
        await sql(tx)
          .query('SELECT * FROM table_that_does_not_exist')
          .catch(() => undefined);
        return 'ok';
      }),
    ).rejects.toThrow('rolled back');
  });
});
