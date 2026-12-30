import type { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';

/** Tx is opaque to services; only repositories unwrap it with `sql(tx)`. */
export interface Tx {
  readonly __brand: 'Tx';
}
export type TxRunner = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;

export interface Queryable {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    params?: unknown[],
  ): Promise<QueryResult<R>>;
}

class PgTx implements Tx {
  readonly __brand = 'Tx' as const;
  constructor(readonly db: Queryable) {}
}

/** Repositories call this to run SQL inside the caller's transaction. */
export function sql(tx: Tx): Queryable {
  return (tx as PgTx).db;
}

/** A Tx that is not in a transaction (single statements, e.g. the authorization lookup). */
export function poolTx(pool: Pool): Tx {
  return new PgTx(pool);
}

const RETRYABLE = new Set(['40P01', '40001']);
const MAX_RETRIES = 2;

export interface TxOptions {
  onRetry?: (code: string, attempt: number) => void;
}

/**
 * Runs fn in a READ COMMITTED transaction. Deadlock and serialization failures are retried up to twice
 * with jitter as a defence only: the lock hierarchy (ADR-005) prevents them, so a retry means a bug.
 */
export function createTxRunner(pool: Pool, opts: TxOptions = {}): TxRunner {
  return async function run<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const client: PoolClient = await pool.connect();
      // The pool stops listening while a client is checked out, so a dropped connection would crash the process.
      let broken: Error | undefined;
      const onError = (err: Error) => {
        broken = err;
      };
      client.on('error', onError);
      try {
        await client.query('BEGIN');
        const result = await fn(new PgTx(client));
        const done = await client.query('COMMIT');
        // A statement error swallowed inside fn aborts the transaction, and PostgreSQL then answers COMMIT with
        // ROLLBACK and no error. Never report that as success.
        if (done.command !== 'COMMIT')
          throw new Error('transaction was rolled back, not committed');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch((e: Error) => {
          broken ??= e;
        });
        const code = (err as { code?: string }).code;
        if (code && RETRYABLE.has(code) && attempt < MAX_RETRIES) {
          opts.onRetry?.(code, attempt + 1);
          await new Promise((r) => setTimeout(r, 10 + Math.random() * 40));
          continue;
        }
        throw err;
      } finally {
        client.removeListener('error', onError);
        client.release(broken); // a broken connection is destroyed, never handed to the next request
      }
    }
  };
}
