import type { Category, Payer, SplitType } from '@splitledger/shared';
import { sql, type Tx } from '../db/postgres/tx';

export type RevisionKind = 'create' | 'edit' | 'delete';

export interface StoredShare {
  userId: string;
  owedMinor: bigint;
  /** What was typed: basis points or share count. Null for equal and exact. */
  input: bigint | null;
}

/** The part of a revision that people enter, plus the calculated shares. */
export interface RevisionContent {
  description: string;
  category: Category | null;
  expenseDate: string;
  totalMinor: bigint;
  payers: Payer[];
  splitType: SplitType;
  shares: StoredShare[];
}

export interface Revision {
  id: string;
  groupId: string;
  expenseKey: string;
  version: number;
  kind: RevisionKind;
  currency: string;
  content: RevisionContent;
  authorId: string;
  at: Date;
  /** From revision 1: the position in the list, and who added the expense when. */
  firstSeq: string;
  firstAuthorId: string;
  firstAt: Date;
}

export type Names = ReadonlyMap<string, string>;

/** Everything a write must know about its group, read under the group lock. */
export interface WriteView {
  currency: string;
  archived: boolean;
  /** Everyone who is or was a member. */
  people: ReadonlyMap<string, { displayName: string; active: boolean }>;
  /** A revision this author already saved with this operation id (the key itself may have been purged). */
  doneRevisionId: string | null;
}

export interface ListRow {
  expenseKey: string;
  version: number;
  description: string;
  category: Category | null;
  expenseDate: string;
  totalMinor: bigint;
  firstSeq: string;
  yourPaidMinor: bigint;
  yourOwedMinor: bigint;
  payerNames: string[];
}

interface RevisionRaw {
  id: string;
  group_id: string;
  expense_key: string;
  version: number;
  revision_kind: RevisionKind;
  currency: string;
  description: string;
  category: Category | null;
  expense_date: string;
  total_minor: string;
  split_type: SplitType;
  created_by: string;
  author_name: string;
  created_at: Date;
  first_seq: string;
  first_by: string;
  first_name: string;
  first_at: Date;
}

export class ExpenseRepository {
  async writeView(
    tx: Tx,
    p: { groupId: string; userId: string; opId: string },
  ): Promise<WriteView | null> {
    const r = await sql(tx).query<{
      currency: string;
      archived: boolean;
      user_id: string;
      display_name: string;
      active: boolean;
      done_id: string | null;
    }>(
      `SELECT g.currency, g.archived_at IS NOT NULL AS archived, gm.user_id, u.display_name, gm.left_at IS NULL AS active,
              (SELECT id FROM expenses WHERE created_by = $2 AND client_op_id = $3) AS done_id
       FROM groups g JOIN group_members gm ON gm.group_id = g.id JOIN users u ON u.id = gm.user_id
       WHERE g.id = $1`,
      [p.groupId, p.userId, p.opId],
    );
    const first = r.rows[0];
    if (!first) return null;
    return {
      currency: first.currency,
      archived: first.archived,
      people: new Map(
        r.rows.map((x) => [x.user_id, { displayName: x.display_name, active: x.active }]),
      ),
      doneRevisionId: first.done_id,
    };
  }

  /** Revision, payers and splits in one statement. A second revision 1 for a key fails on expenses_key_version_unique. */
  async insertRevision(
    tx: Tx,
    p: {
      groupId: string;
      expenseKey: string;
      version: number;
      kind: RevisionKind;
      supersedesId: string | null;
      currency: string;
      content: RevisionContent;
      authorId: string;
      opId: string;
      seq: string;
      firstSeq: string;
    },
  ): Promise<{ id: string; at: Date }> {
    const c = p.content;
    const r = await sql(tx).query<{ id: string; created_at: Date }>(
      `WITH rev AS (
         INSERT INTO expenses (group_id, expense_key, version, revision_kind, supersedes_id, description, category, currency,
                               total_minor, split_type, expense_date, created_by, client_op_id, group_seq, first_seq)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         RETURNING id, created_at
       ), payers AS (
         INSERT INTO expense_payers (expense_id, user_id, paid_minor)
         SELECT rev.id, x.user_id, x.paid FROM rev, unnest($16::uuid[], $17::bigint[]) AS x(user_id, paid)
       ), splits AS (
         INSERT INTO expense_splits (expense_id, user_id, owed_minor, input_value)
         SELECT rev.id, x.user_id, x.owed, x.input
         FROM rev, unnest($18::uuid[], $19::bigint[], $20::bigint[]) AS x(user_id, owed, input)
       )
       SELECT id, created_at FROM rev`,
      [
        p.groupId,
        p.expenseKey,
        p.version,
        p.kind,
        p.supersedesId,
        c.description,
        c.category,
        p.currency,
        c.totalMinor.toString(),
        c.splitType,
        c.expenseDate,
        p.authorId,
        p.opId,
        p.seq,
        p.firstSeq,
        c.payers.map((x) => x.userId),
        c.payers.map((x) => x.paidMinor.toString()),
        c.shares.map((x) => x.userId),
        c.shares.map((x) => x.owedMinor.toString()),
        c.shares.map((x) => x.input?.toString() ?? null),
      ],
    );
    return { id: r.rows[0]!.id, at: r.rows[0]!.created_at };
  }

  async pointToSuccessor(tx: Tx, oldId: string, newId: string): Promise<void> {
    await sql(tx).query(`UPDATE expenses SET superseded_by_id = $2 WHERE id = $1`, [oldId, newId]);
  }

  /** The newest revision, a deleted one included. Always by group and key: a key from another group finds nothing. */
  async current(tx: Tx, groupId: string, expenseKey: string): Promise<Revision | null> {
    const { revisions } = await this.load(
      tx,
      'e.group_id = $1 AND e.expense_key = $2 AND e.superseded_by_id IS NULL',
      [groupId, expenseKey],
    );
    return revisions[0] ?? null;
  }

  async byId(tx: Tx, id: string): Promise<Revision> {
    return (await this.load(tx, 'e.id = $1', [id])).revisions[0]!;
  }

  /** All revisions, oldest first, with the names of everybody in them. */
  async history(
    tx: Tx,
    groupId: string,
    expenseKey: string,
  ): Promise<{ revisions: Revision[]; names: Names }> {
    return this.load(tx, 'e.group_id = $1 AND e.expense_key = $2', [groupId, expenseKey]);
  }

  /** Two statements, however many revisions. Safe without a transaction, because revisions never change. */
  private async load(
    tx: Tx,
    where: string,
    params: string[],
  ): Promise<{ revisions: Revision[]; names: Names }> {
    const r = await sql(tx).query<RevisionRaw>(
      `SELECT e.id, e.group_id, e.expense_key, e.version, e.revision_kind, e.currency, e.description, e.category,
              e.expense_date, e.total_minor, e.split_type, e.created_by, u.display_name AS author_name, e.created_at,
              e.first_seq, f.created_by AS first_by, fu.display_name AS first_name, f.created_at AS first_at
       FROM expenses e
       JOIN users u ON u.id = e.created_by
       JOIN expenses f ON f.expense_key = e.expense_key AND f.version = 1
       JOIN users fu ON fu.id = f.created_by
       WHERE ${where} ORDER BY e.version`,
      params,
    );
    const names = new Map<string, string>();
    if (r.rows.length === 0) return { revisions: [], names };
    const parts = await sql(tx).query<{
      expense_id: string;
      part: 'payer' | 'share';
      user_id: string;
      display_name: string;
      amount: string;
      input_value: string | null;
    }>(
      `SELECT x.expense_id, x.part, x.user_id, u.display_name, x.amount, x.input_value
       FROM (
         SELECT expense_id, 'payer' AS part, user_id, paid_minor AS amount, NULL::bigint AS input_value
         FROM expense_payers WHERE expense_id = ANY($1::uuid[])
         UNION ALL
         SELECT expense_id, 'share', user_id, owed_minor, input_value
         FROM expense_splits WHERE expense_id = ANY($1::uuid[])
       ) x JOIN users u ON u.id = x.user_id`,
      [r.rows.map((x) => x.id)],
    );
    const revisions = r.rows.map((x): Revision => {
      names.set(x.created_by, x.author_name).set(x.first_by, x.first_name);
      return {
        id: x.id,
        groupId: x.group_id,
        expenseKey: x.expense_key,
        version: x.version,
        kind: x.revision_kind,
        currency: x.currency,
        content: {
          description: x.description,
          category: x.category,
          expenseDate: x.expense_date,
          totalMinor: BigInt(x.total_minor),
          payers: [],
          splitType: x.split_type,
          shares: [],
        },
        authorId: x.created_by,
        at: x.created_at,
        firstSeq: x.first_seq,
        firstAuthorId: x.first_by,
        firstAt: x.first_at,
      };
    });
    const byId = new Map(revisions.map((x) => [x.id, x.content]));
    for (const p of parts.rows) {
      names.set(p.user_id, p.display_name);
      const content = byId.get(p.expense_id)!;
      const amount = BigInt(p.amount);
      if (p.part === 'payer') content.payers.push({ userId: p.user_id, paidMinor: amount });
      else {
        content.shares.push({
          userId: p.user_id,
          owedMinor: amount,
          input: p.input_value === null ? null : BigInt(p.input_value),
        });
      }
    }
    return { revisions, names };
  }

  /** Newest day first, then newest expense first (ADR-017). Reads one index range, however deep the page is. */
  async page(
    tx: Tx,
    p: {
      groupId: string;
      userId: string;
      after: { expenseDate: string; firstSeq: string } | null;
      limit: number;
    },
  ): Promise<ListRow[]> {
    const r = await sql(tx).query<{
      id: string;
      expense_key: string;
      version: number;
      description: string;
      category: Category | null;
      expense_date: string;
      total_minor: string;
      first_seq: string;
      your_paid: string;
      your_owed: string;
    }>(
      `SELECT e.id, e.expense_key, e.version, e.description, e.category, e.expense_date, e.total_minor, e.first_seq,
              COALESCE(yp.paid_minor, 0) AS your_paid, COALESCE(ys.owed_minor, 0) AS your_owed
       FROM expenses e
       LEFT JOIN expense_payers yp ON yp.expense_id = e.id AND yp.user_id = $2
       LEFT JOIN expense_splits ys ON ys.expense_id = e.id AND ys.user_id = $2
       WHERE e.group_id = $1 AND e.superseded_by_id IS NULL AND e.revision_kind <> 'delete'
         ${p.after ? 'AND (e.expense_date, e.first_seq) < ($4::date, $5::bigint)' : ''}
       ORDER BY e.expense_date DESC, e.first_seq DESC LIMIT $3`,
      [p.groupId, p.userId, p.limit, ...(p.after ? [p.after.expenseDate, p.after.firstSeq] : [])],
    );
    const names = new Map<string, string[]>(r.rows.map((x) => [x.id, []]));
    if (r.rows.length > 0) {
      const payers = await sql(tx).query<{ expense_id: string; display_name: string }>(
        `SELECT ep.expense_id, u.display_name FROM expense_payers ep JOIN users u ON u.id = ep.user_id
         WHERE ep.expense_id = ANY($1::uuid[]) ORDER BY ep.paid_minor DESC, ep.user_id`,
        [[...names.keys()]],
      );
      for (const x of payers.rows) names.get(x.expense_id)!.push(x.display_name);
    }
    return r.rows.map((x) => ({
      expenseKey: x.expense_key,
      version: x.version,
      description: x.description,
      category: x.category,
      expenseDate: x.expense_date,
      totalMinor: BigInt(x.total_minor),
      firstSeq: x.first_seq,
      yourPaidMinor: BigInt(x.your_paid),
      yourOwedMinor: BigInt(x.your_owed),
      payerNames: names.get(x.id)!,
    }));
  }
}
