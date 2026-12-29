import { sql, type Tx } from '../db/postgres/tx';

/** Read-only view of the balances projection. Phase 2 writes it; Phase 1 only needs it for the leave rule. */
export class BalanceReadRepository {
  /** bigint minor units as a decimal string; a missing row means zero. */
  async get(tx: Tx, groupId: string, userId: string): Promise<bigint> {
    const r = await sql(tx).query<{ balance_minor: string }>(
      `SELECT balance_minor FROM balances WHERE group_id = $1 AND user_id = $2`,
      [groupId, userId],
    );
    return r.rows[0] ? BigInt(r.rows[0].balance_minor) : 0n;
  }
}
