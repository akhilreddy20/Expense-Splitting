import { sql, type Tx } from '../db/postgres/tx';

/** What makes two requests "the same": the key, and a hash of what was asked. */
export interface IdempotencyRef {
  key: string;
  requestHash: Buffer;
  method: string;
  path: string;
}

export interface StoredAnswer {
  sameRequest: boolean;
  status: number;
  body: unknown;
}

/** Lock hierarchy level B, always first in the transaction (ADR-005, ADR-016). */
export class IdempotencyRepository {
  /**
   * Null: the key is ours, do the work. Otherwise the answer of the first request.
   * If that request is still running, the insert waits for it: a commit shows us its answer, a rollback gives us the key.
   */
  async claim(tx: Tx, userId: string, ref: IdempotencyRef): Promise<StoredAnswer | null> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const claimed = await sql(tx).query(
        `INSERT INTO idempotency_keys (user_id, key, request_hash, method, path, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + interval '7 days')
         ON CONFLICT (user_id, key) DO NOTHING`,
        [userId, ref.key, ref.requestHash, ref.method, ref.path],
      );
      if (claimed.rowCount === 1) return null;
      const r = await sql(tx).query<{
        request_hash: Buffer;
        response_status: number;
        response_body: unknown;
      }>(
        `SELECT request_hash, response_status, response_body FROM idempotency_keys WHERE user_id = $1 AND key = $2`,
        [userId, ref.key],
      );
      const row = r.rows[0];
      if (row) {
        return {
          sameRequest: row.request_hash.equals(ref.requestHash),
          status: row.response_status,
          body: row.response_body,
        };
      }
      // The purge removed the row between the two statements: claim again.
    }
    throw new Error('idempotency key could be neither claimed nor read');
  }

  /** Last write of the transaction. A key without an answer cannot be committed (migration 0003). */
  async answer(tx: Tx, userId: string, key: string, status: number, body: unknown): Promise<void> {
    await sql(tx).query(
      `UPDATE idempotency_keys SET response_status = $3, response_body = $4 WHERE user_id = $1 AND key = $2`,
      [userId, key, status, JSON.stringify(body)],
    );
  }

  async purge(tx: Tx, now: Date): Promise<number> {
    const r = await sql(tx).query(`DELETE FROM idempotency_keys WHERE expires_at < $1`, [now]);
    return r.rowCount ?? 0;
  }
}
