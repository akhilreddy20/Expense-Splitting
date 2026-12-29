import type { MemberRole } from '@splitledger/shared';
import { sql, type Tx } from '../db/postgres/tx';

export interface MemberRow {
  userId: string;
  displayName: string;
  role: MemberRole;
  joinedAt: Date;
}

export interface Membership {
  groupId: string;
  userId: string;
  role: MemberRole;
  archived: boolean;
}

export class MemberRepository {
  /** The authorization lookup (one query per group request). Null for non-members and former members. */
  async findActive(tx: Tx, groupId: string, userId: string): Promise<Membership | null> {
    const r = await sql(tx).query<{ role: MemberRole; archived_at: Date | null }>(
      `SELECT gm.role, g.archived_at FROM group_members gm JOIN groups g ON g.id = gm.group_id
       WHERE gm.group_id = $1 AND gm.user_id = $2 AND gm.left_at IS NULL`,
      [groupId, userId],
    );
    const row = r.rows[0];
    return row ? { groupId, userId, role: row.role, archived: row.archived_at !== null } : null;
  }

  async insertOwner(tx: Tx, groupId: string, userId: string): Promise<void> {
    await sql(tx).query(
      `INSERT INTO group_members (group_id, user_id, role) VALUES ($1, $2, 'owner')`,
      [groupId, userId],
    );
  }

  /** New member, or reactivation of a former one (one row per (group, user) forever). */
  async upsertActiveMember(tx: Tx, groupId: string, userId: string): Promise<void> {
    await sql(tx).query(
      `INSERT INTO group_members (group_id, user_id, role) VALUES ($1, $2, 'member')
       ON CONFLICT (group_id, user_id) DO UPDATE SET left_at = NULL, role = 'member', joined_at = now()`,
      [groupId, userId],
    );
  }

  /** Active members, ordered by user_id, row-locked (lock hierarchy level D). */
  async lockActive(tx: Tx, groupId: string): Promise<{ userId: string; role: MemberRole }[]> {
    const r = await sql(tx).query<{ user_id: string; role: MemberRole }>(
      `SELECT user_id, role FROM group_members WHERE group_id = $1 AND left_at IS NULL ORDER BY user_id FOR UPDATE`,
      [groupId],
    );
    return r.rows.map((x) => ({ userId: x.user_id, role: x.role }));
  }

  async listActive(tx: Tx, groupId: string): Promise<MemberRow[]> {
    const r = await sql(tx).query<{
      user_id: string;
      display_name: string;
      role: MemberRole;
      joined_at: Date;
    }>(
      `SELECT gm.user_id, u.display_name, gm.role, gm.joined_at FROM group_members gm
       JOIN users u ON u.id = gm.user_id WHERE gm.group_id = $1 AND gm.left_at IS NULL
       ORDER BY gm.joined_at, gm.user_id`,
      [groupId],
    );
    return r.rows.map((x) => ({
      userId: x.user_id,
      displayName: x.display_name,
      role: x.role,
      joinedAt: x.joined_at,
    }));
  }

  async getActive(tx: Tx, groupId: string, userId: string): Promise<MemberRow | null> {
    const all = await this.listActive(tx, groupId);
    return all.find((m) => m.userId === userId) ?? null;
  }

  async setRole(tx: Tx, groupId: string, userId: string, role: MemberRole): Promise<void> {
    await sql(tx).query(
      `UPDATE group_members SET role = $3 WHERE group_id = $1 AND user_id = $2 AND left_at IS NULL`,
      [groupId, userId, role],
    );
  }

  async markLeft(tx: Tx, groupId: string, userId: string): Promise<void> {
    await sql(tx).query(
      `UPDATE group_members SET left_at = now() WHERE group_id = $1 AND user_id = $2 AND left_at IS NULL`,
      [groupId, userId],
    );
  }
}
