import { sql, type Tx } from '../db/postgres/tx';

export interface LedgerEntry {
  userId: string;
  /** Positive: the group owes this person. Negative: this person owes the group. */
  amountMinor: bigint;
}

/** Append-only. Balance, sign and match with the expense are checked by the database at commit (0000, 0003). */
export class LedgerRepository {
  async post(
    tx: Tx,
    p: {
      groupId: string;
      expenseId: string;
      currency: string;
      seq: string;
      entries: LedgerEntry[];
    },
  ): Promise<void> {
    await sql(tx).query(
      `WITH t AS (
         INSERT INTO ledger_transactions (group_id, kind, expense_id, group_seq) VALUES ($1, 'expense', $2, $3)
         RETURNING id
       )
       INSERT INTO ledger_entries (ledger_txn_id, group_id, user_id, amount_minor, currency)
       SELECT t.id, $1, e.user_id, e.amount, $4 FROM t, unnest($5::uuid[], $6::bigint[]) AS e(user_id, amount)`,
      [
        p.groupId,
        p.expenseId,
        p.seq,
        p.currency,
        p.entries.map((e) => e.userId),
        p.entries.map((e) => e.amountMinor.toString()),
      ],
    );
  }

  /** Copies the stored entries with the opposite sign. Never recalculated: what was booked is what gets cancelled. */
  async reverse(tx: Tx, p: { groupId: string; expenseId: string; seq: string }): Promise<void> {
    const r = await sql(tx).query(
      `WITH o AS (
         SELECT id FROM ledger_transactions WHERE expense_id = $2 AND group_id = $1 AND kind = 'expense'
       ), t AS (
         INSERT INTO ledger_transactions (group_id, kind, expense_id, reverses_txn_id, group_seq)
         SELECT $1, 'expense_reversal', $2, o.id, $3 FROM o
         RETURNING id
       )
       INSERT INTO ledger_entries (ledger_txn_id, group_id, user_id, amount_minor, currency)
       SELECT t.id, e.group_id, e.user_id, -e.amount_minor, e.currency
       FROM t, o JOIN ledger_entries e ON e.ledger_txn_id = o.id ORDER BY e.id`,
      [p.groupId, p.expenseId, p.seq],
    );
    if (!r.rowCount) throw new Error(`expense ${p.expenseId} has no ledger transaction to reverse`);
  }
}
