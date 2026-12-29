import type { ChangeEntityType } from '@splitledger/shared';
import { sql, type Tx } from '../db/postgres/tx';

/** Lock hierarchy level C: the per-group row lock and the changes-feed cursor (ADR-004, ADR-005). */
export class GroupSequenceRepository {
  /** Takes the group lock without allocating a sequence number (archive, accept reads). */
  async lock(tx: Tx, groupId: string): Promise<void> {
    await sql(tx).query(`SELECT last_seq FROM group_sequences WHERE group_id = $1 FOR UPDATE`, [
      groupId,
    ]);
  }

  /** Takes the lock (the UPDATE does) and returns the next sequence number. */
  async allocate(tx: Tx, groupId: string): Promise<string> {
    const r = await sql(tx).query<{ last_seq: string }>(
      `UPDATE group_sequences SET last_seq = last_seq + 1 WHERE group_id = $1 RETURNING last_seq`,
      [groupId],
    );
    return r.rows[0]!.last_seq;
  }

  async addChange(
    tx: Tx,
    p: {
      groupId: string;
      seq: string;
      entityType: ChangeEntityType;
      entityId: string;
      op: 'create' | 'update' | 'delete';
    },
  ): Promise<void> {
    await sql(tx).query(
      `INSERT INTO group_changes (group_id, seq, entity_type, entity_id, op) VALUES ($1, $2, $3, $4, $5)`,
      [p.groupId, p.seq, p.entityType, p.entityId, p.op],
    );
  }
}
