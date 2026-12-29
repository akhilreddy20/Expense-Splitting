import { Pool, types } from 'pg';

// bigint columns (money) must never pass through JS numbers: keep them as strings and convert explicitly.
types.setTypeParser(20, (v) => v);

export function createPool(connectionString: string, max = 10): Pool {
  return new Pool({ connectionString, max });
}
