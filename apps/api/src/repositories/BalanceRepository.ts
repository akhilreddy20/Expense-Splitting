import { sql, type Tx } from '../db/postgres/tx';

export interface BalanceRow {
  userId: string;
  displayName: string;
  active: boolean;
  balanceMinor: bigint;
}

/** The balances projection (ADR-003): a running total of the ledger, written in the same transaction. */
export class BalanceRepository {
  /** A missing row means zero. */
  async get(tx: Tx, groupId: string, userId: string): Promise<bigint> {
    const r = await sql(tx).query<{ balance_minor: string }>(
      `SELECT balance_minor FROM balances WHERE group_id = $1 AND user_id = $2`,
      [groupId, userId],
    );
    return r.rows[0] ? BigInt(r.rows[0].balance_minor) : 0n;
  }

  async anyOpen(tx: Tx, groupId: string): Promise<boolean> {
    const r = await sql(tx).query<{ open: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM balances WHERE group_id = $1 AND balance_minor <> 0) AS open`,
      [groupId],
    );
    return r.rows[0]!.open;
  }

  /** Adds to the stored value inside SQL, never read-modify-write. Rows are touched in user id order (level E). */
  async apply(
    tx: Tx,
    p: { groupId: string; currency: string; seq: string; deltas: ReadonlyMap<string, bigint> },
  ): Promise<void> {
    if (p.deltas.size === 0) return;
    await sql(tx).query(
      `INSERT INTO balances (group_id, user_id, currency, balance_minor, updated_seq)
       SELECT $1, d.user_id, $2, d.amount, $3 FROM unnest($4::uuid[], $5::bigint[]) AS d(user_id, amount)
       ORDER BY d.user_id
       ON CONFLICT (group_id, user_id) DO UPDATE
         SET balance_minor = balances.balance_minor + EXCLUDED.balance_minor,
             updated_seq = EXCLUDED.updated_seq, updated_at = now()`,
      [
        p.groupId,
        p.currency,
        p.seq,
        [...p.deltas.keys()],
        [...p.deltas.values()].map((v) => v.toString()),
      ],
    );
  }

  /** Every active member, plus anyone who left and is not at zero (which the rules prevent). */
  async list(tx: Tx, groupId: string): Promise<{ currency: string; items: BalanceRow[] } | null> {
    const r = await sql(tx).query<{
      currency: string;
      user_id: string;
      display_name: string;
      active: boolean;
      balance_minor: string;
    }>(
      `SELECT g.currency, gm.user_id, u.display_name, gm.left_at IS NULL AS active,
              COALESCE(b.balance_minor, 0) AS balance_minor
       FROM groups g
       JOIN group_members gm ON gm.group_id = g.id
       JOIN users u ON u.id = gm.user_id
       LEFT JOIN balances b ON b.group_id = gm.group_id AND b.user_id = gm.user_id
       WHERE g.id = $1 AND (gm.left_at IS NULL OR COALESCE(b.balance_minor, 0) <> 0)
       ORDER BY gm.joined_at, gm.user_id`,
      [groupId],
    );
    if (!r.rows[0]) return null;
    return {
      currency: r.rows[0].currency,
      items: r.rows.map((x) => ({
        userId: x.user_id,
        displayName: x.display_name,
        active: x.active,
        balanceMinor: BigInt(x.balance_minor),
      })),
    };
  }
}
