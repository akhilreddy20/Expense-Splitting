import type { MemberRole } from '@splitledger/shared';
import { sql, type Tx } from '../db/postgres/tx';

export interface GroupRow {
  id: string;
  name: string;
  currency: string;
  createdAt: Date;
  archivedAt: Date | null;
  myRole: MemberRole;
  memberCount: number;
}

interface Raw {
  id: string;
  name: string;
  currency: string;
  created_at: Date;
  archived_at: Date | null;
  my_role: MemberRole;
  member_count: string;
}
const map = (r: Raw): GroupRow => ({
  id: r.id,
  name: r.name,
  currency: r.currency,
  createdAt: r.created_at,
  archivedAt: r.archived_at,
  myRole: r.my_role,
  memberCount: Number(r.member_count),
});

const SELECT_FOR_MEMBER = `
  SELECT g.id, g.name, g.currency, g.created_at, g.archived_at, gm.role AS my_role,
         (SELECT count(*) FROM group_members m WHERE m.group_id = g.id AND m.left_at IS NULL) AS member_count
  FROM group_members gm JOIN groups g ON g.id = gm.group_id`;

export class GroupRepository {
  async insert(
    tx: Tx,
    p: { name: string; currency: string; createdBy: string },
  ): Promise<{ id: string; createdAt: Date }> {
    const r = await sql(tx).query<{ id: string; created_at: Date }>(
      `INSERT INTO groups (name, currency, created_by) VALUES ($1, $2, $3) RETURNING id, created_at`,
      [p.name, p.currency, p.createdBy],
    );
    return { id: r.rows[0]!.id, createdAt: r.rows[0]!.created_at };
  }

  /** The group as seen by one active member (role and count are that member's view). */
  async getForMember(tx: Tx, groupId: string, userId: string): Promise<GroupRow | null> {
    const r = await sql(tx).query<Raw>(
      `${SELECT_FOR_MEMBER} WHERE gm.group_id = $1 AND gm.user_id = $2 AND gm.left_at IS NULL`,
      [groupId, userId],
    );
    return r.rows[0] ? map(r.rows[0]) : null;
  }

  async listForUser(tx: Tx, userId: string): Promise<GroupRow[]> {
    const r = await sql(tx).query<Raw>(
      `${SELECT_FOR_MEMBER} WHERE gm.user_id = $1 AND gm.left_at IS NULL
       ORDER BY g.created_at DESC, g.id DESC LIMIT 100`,
      [userId],
    );
    return r.rows.map(map);
  }

  /** A single guarded statement: zero rows means the group is archived (or gone). */
  async rename(tx: Tx, groupId: string, name: string): Promise<boolean> {
    const r = await sql(tx).query(
      `UPDATE groups SET name = $2 WHERE id = $1 AND archived_at IS NULL`,
      [groupId, name],
    );
    return r.rowCount === 1;
  }

  /** Returns true only if this call archived it (idempotent). */
  async archive(tx: Tx, groupId: string): Promise<boolean> {
    const r = await sql(tx).query(
      `UPDATE groups SET archived_at = now() WHERE id = $1 AND archived_at IS NULL`,
      [groupId],
    );
    return r.rowCount === 1;
  }

  async isArchived(tx: Tx, groupId: string): Promise<boolean | null> {
    const r = await sql(tx).query<{ archived_at: Date | null }>(
      `SELECT archived_at FROM groups WHERE id = $1`,
      [groupId],
    );
    return r.rows[0] ? r.rows[0].archived_at !== null : null;
  }
}
