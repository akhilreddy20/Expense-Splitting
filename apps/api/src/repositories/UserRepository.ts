import { sql, type Tx } from '../db/postgres/tx';

export interface UserRow {
  id: string;
  email: string;
  passwordHash: string;
  displayName: string;
  disabledAt: Date | null;
}

interface Raw {
  id: string;
  email: string;
  password_hash: string;
  display_name: string;
  disabled_at: Date | null;
}
const map = (r: Raw): UserRow => ({
  id: r.id,
  email: r.email,
  passwordHash: r.password_hash,
  displayName: r.display_name,
  disabledAt: r.disabled_at,
});

export class UserRepository {
  async insert(
    tx: Tx,
    p: { email: string; passwordHash: string; displayName: string },
  ): Promise<UserRow> {
    const r = await sql(tx).query<Raw>(
      `INSERT INTO users (email, password_hash, display_name) VALUES ($1, $2, $3)
       RETURNING id, email, password_hash, display_name, disabled_at`,
      [p.email, p.passwordHash, p.displayName],
    );
    return map(r.rows[0]!);
  }

  async findByEmail(tx: Tx, email: string): Promise<UserRow | null> {
    const r = await sql(tx).query<Raw>(
      `SELECT id, email, password_hash, display_name, disabled_at FROM users WHERE email = $1`,
      [email],
    );
    return r.rows[0] ? map(r.rows[0]) : null;
  }

  async findById(tx: Tx, id: string): Promise<UserRow | null> {
    const r = await sql(tx).query<Raw>(
      `SELECT id, email, password_hash, display_name, disabled_at FROM users WHERE id = $1`,
      [id],
    );
    return r.rows[0] ? map(r.rows[0]) : null;
  }

  async updatePasswordHash(tx: Tx, id: string, passwordHash: string): Promise<void> {
    await sql(tx).query(`UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1`, [
      id,
      passwordHash,
    ]);
  }
}
