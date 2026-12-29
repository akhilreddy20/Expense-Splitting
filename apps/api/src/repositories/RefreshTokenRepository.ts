import { sql, type Tx } from '../db/postgres/tx';

export type RevokeReason =
  'logout' | 'logout_all' | 'reuse_detected' | 'expired' | 'password_changed';

export interface FamilyRow {
  id: string;
  userId: string;
  createdAt: Date;
  revokedAt: Date | null;
}
export interface TokenRow {
  id: string;
  familyId: string;
  parentId: string | null;
  expiresAt: Date;
  usedAt: Date | null;
}

/** Contract-tested against an in-memory fake and PostgreSQL (see test/contract). */
export interface IRefreshTokenRepository {
  createFamily(
    tx: Tx,
    p: { userId: string; deviceLabel: string | null },
  ): Promise<{ id: string; createdAt: Date }>;
  insertToken(
    tx: Tx,
    p: { familyId: string; tokenHash: Buffer; parentId: string | null; expiresAt: Date },
  ): Promise<{ id: string }>;
  findTokenByHash(tx: Tx, hash: Buffer): Promise<{ id: string; familyId: string } | null>;
  lockFamily(tx: Tx, familyId: string): Promise<FamilyRow | null>;
  getToken(tx: Tx, id: string): Promise<TokenRow>;
  findChild(tx: Tx, parentId: string): Promise<TokenRow | null>;
  markUsed(tx: Tx, id: string, at: Date): Promise<boolean>;
  touchFamily(tx: Tx, familyId: string, at: Date): Promise<void>;
  revokeFamily(tx: Tx, familyId: string, reason: RevokeReason, at: Date): Promise<boolean>;
  lockLiveFamiliesForUser(tx: Tx, userId: string): Promise<string[]>;
}

interface RawToken {
  id: string;
  family_id: string;
  parent_id: string | null;
  expires_at: Date;
  used_at: Date | null;
}
const mapToken = (r: RawToken): TokenRow => ({
  id: r.id,
  familyId: r.family_id,
  parentId: r.parent_id,
  expiresAt: r.expires_at,
  usedAt: r.used_at,
});

export class RefreshTokenRepository implements IRefreshTokenRepository {
  async createFamily(tx: Tx, p: { userId: string; deviceLabel: string | null }) {
    const r = await sql(tx).query<{ id: string; created_at: Date }>(
      `INSERT INTO refresh_token_families (user_id, device_label) VALUES ($1, $2) RETURNING id, created_at`,
      [p.userId, p.deviceLabel],
    );
    return { id: r.rows[0]!.id, createdAt: r.rows[0]!.created_at };
  }

  async insertToken(
    tx: Tx,
    p: { familyId: string; tokenHash: Buffer; parentId: string | null; expiresAt: Date },
  ) {
    const r = await sql(tx).query<{ id: string }>(
      `INSERT INTO refresh_tokens (family_id, token_hash, parent_id, expires_at) VALUES ($1, $2, $3, $4) RETURNING id`,
      [p.familyId, p.tokenHash, p.parentId, p.expiresAt],
    );
    return { id: r.rows[0]!.id };
  }

  async findTokenByHash(tx: Tx, hash: Buffer) {
    const r = await sql(tx).query<{ id: string; family_id: string }>(
      `SELECT id, family_id FROM refresh_tokens WHERE token_hash = $1`,
      [hash],
    );
    return r.rows[0] ? { id: r.rows[0].id, familyId: r.rows[0].family_id } : null;
  }

  async lockFamily(tx: Tx, familyId: string): Promise<FamilyRow | null> {
    const r = await sql(tx).query<{
      id: string;
      user_id: string;
      created_at: Date;
      revoked_at: Date | null;
    }>(
      `SELECT id, user_id, created_at, revoked_at FROM refresh_token_families WHERE id = $1 FOR UPDATE`,
      [familyId],
    );
    const row = r.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      userId: row.user_id,
      createdAt: row.created_at,
      revokedAt: row.revoked_at,
    };
  }

  async getToken(tx: Tx, id: string): Promise<TokenRow> {
    const r = await sql(tx).query<RawToken>(
      `SELECT id, family_id, parent_id, expires_at, used_at FROM refresh_tokens WHERE id = $1`,
      [id],
    );
    return mapToken(r.rows[0]!);
  }

  async findChild(tx: Tx, parentId: string): Promise<TokenRow | null> {
    const r = await sql(tx).query<RawToken>(
      `SELECT id, family_id, parent_id, expires_at, used_at FROM refresh_tokens WHERE parent_id = $1`,
      [parentId],
    );
    return r.rows[0] ? mapToken(r.rows[0]) : null;
  }

  async markUsed(tx: Tx, id: string, at: Date): Promise<boolean> {
    const r = await sql(tx).query(
      `UPDATE refresh_tokens SET used_at = $2 WHERE id = $1 AND used_at IS NULL`,
      [id, at],
    );
    return r.rowCount === 1;
  }

  async touchFamily(tx: Tx, familyId: string, at: Date): Promise<void> {
    await sql(tx).query(`UPDATE refresh_token_families SET last_used_at = $2 WHERE id = $1`, [
      familyId,
      at,
    ]);
  }

  async revokeFamily(tx: Tx, familyId: string, reason: RevokeReason, at: Date): Promise<boolean> {
    const r = await sql(tx).query(
      `UPDATE refresh_token_families SET revoked_at = $3, revoked_reason = $2 WHERE id = $1 AND revoked_at IS NULL`,
      [familyId, reason, at],
    );
    return r.rowCount === 1;
  }

  async lockLiveFamiliesForUser(tx: Tx, userId: string): Promise<string[]> {
    const r = await sql(tx).query<{ id: string }>(
      `SELECT id FROM refresh_token_families WHERE user_id = $1 AND revoked_at IS NULL ORDER BY id FOR UPDATE`,
      [userId],
    );
    return r.rows.map((x) => x.id);
  }

  /**
   * Retention (ADR-011): used tokens are kept 7 days for reuse detection, expired ones 1 day.
   * Returns the number of rows deleted. Not part of IRefreshTokenRepository: only the CLI script calls it.
   */
  async purge(tx: Tx, now: Date): Promise<number> {
    const r = await sql(tx).query(
      `DELETE FROM refresh_tokens
       WHERE used_at < $1::timestamptz - interval '7 days' OR expires_at < $1::timestamptz - interval '1 day'`,
      [now],
    );
    return r.rowCount ?? 0;
  }
}
