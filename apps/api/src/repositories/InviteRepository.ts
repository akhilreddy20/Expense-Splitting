import { sql, type Tx } from '../db/postgres/tx';

export interface InviteSummary {
  id: string;
  createdAt: Date;
  expiresAt: Date;
  maxUses: number | null;
  useCount: number;
}

export class InviteRepository {
  async insert(
    tx: Tx,
    p: { groupId: string; codeHash: Buffer; createdBy: string; expiresAt: Date; maxUses: number },
  ): Promise<{ id: string }> {
    const r = await sql(tx).query<{ id: string }>(
      `INSERT INTO group_invites (group_id, code_hash, created_by, expires_at, max_uses) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [p.groupId, p.codeHash, p.createdBy, p.expiresAt, p.maxUses],
    );
    return { id: r.rows[0]!.id };
  }

  /** Unlocked lookup, only to learn which group to lock. The guarded consume decides. */
  async findByHash(tx: Tx, hash: Buffer): Promise<{ id: string; groupId: string } | null> {
    const r = await sql(tx).query<{ id: string; group_id: string }>(
      `SELECT id, group_id FROM group_invites WHERE code_hash = $1`,
      [hash],
    );
    return r.rows[0] ? { id: r.rows[0].id, groupId: r.rows[0].group_id } : null;
  }

  /** Lock hierarchy level F (leaf): spends one use only if the invite is still valid right now. */
  async consume(tx: Tx, inviteId: string): Promise<boolean> {
    const r = await sql(tx).query(
      `UPDATE group_invites SET use_count = use_count + 1
       WHERE id = $1 AND revoked_at IS NULL AND expires_at > now() AND (max_uses IS NULL OR use_count < max_uses)`,
      [inviteId],
    );
    return r.rowCount === 1;
  }

  async listActive(tx: Tx, groupId: string): Promise<InviteSummary[]> {
    const r = await sql(tx).query<{
      id: string;
      created_at: Date;
      expires_at: Date;
      max_uses: number | null;
      use_count: number;
    }>(
      `SELECT id, created_at, expires_at, max_uses, use_count FROM group_invites
       WHERE group_id = $1 AND revoked_at IS NULL AND expires_at > now() AND (max_uses IS NULL OR use_count < max_uses)
       ORDER BY created_at DESC, id`,
      [groupId],
    );
    return r.rows.map((x) => ({
      id: x.id,
      createdAt: x.created_at,
      expiresAt: x.expires_at,
      maxUses: x.max_uses,
      useCount: x.use_count,
    }));
  }

  /** null = the invite is not in this group; true = revoked now; false = was already revoked. */
  async revoke(tx: Tx, groupId: string, inviteId: string): Promise<boolean | null> {
    const exists = await sql(tx).query(
      `SELECT 1 FROM group_invites WHERE id = $1 AND group_id = $2`,
      [inviteId, groupId],
    );
    if (exists.rowCount === 0) return null;
    const r = await sql(tx).query(
      `UPDATE group_invites SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`,
      [inviteId],
    );
    return r.rowCount === 1;
  }
}
