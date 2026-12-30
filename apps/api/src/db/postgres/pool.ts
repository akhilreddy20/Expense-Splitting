import { Pool, types } from 'pg';
import { connectionOptions, type DatabaseSettings } from './connection';

// bigint columns (money) must never pass through JS numbers: keep them as strings and convert explicitly.
types.setTypeParser(20, (v) => v);
// A DATE is a day, not a moment. The default (a Date at local midnight) becomes the day before in India once it is JSON.
types.setTypeParser(1082, (v) => v);

export interface PoolOptions {
  max?: number;
  onError?: (err: Error) => void;
}

export function createPool(settings: DatabaseSettings, opts: PoolOptions = {}): Pool {
  const pool = new Pool({
    ...connectionOptions(settings),
    max: opts.max ?? 10,
    // Without a limit, requests would hang forever while the database is unreachable.
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
  });
  // Servers close idle connections all the time (restarts, poolers). Without a listener that kills the process.
  pool.on('error', (err) => opts.onError?.(err));
  return pool;
}
