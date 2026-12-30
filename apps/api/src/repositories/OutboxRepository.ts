import {
  eventPayloadSchemas,
  type EventMeta,
  type EventPayload,
  type EmittedEventType,
} from '@splitledger/shared';
import { sql, type Tx } from '../db/postgres/tx';

export interface OutboxAppend<T extends EmittedEventType> {
  type: T;
  aggregateType: 'user' | 'group' | 'invite' | 'expense';
  aggregateId: string;
  groupId: string | null;
  actorId: string | null;
  payload: EventPayload<T>;
  meta: EventMeta;
}

/**
 * The only way a business transaction publishes a cross-store event. Payloads are validated against the
 * shared schema before the INSERT, so a bad event fails the whole transaction instead of poisoning the outbox.
 */
export class OutboxRepository {
  async append<T extends EmittedEventType>(tx: Tx, e: OutboxAppend<T>): Promise<void> {
    const data = eventPayloadSchemas[e.type].parse(e.payload);
    await sql(tx).query(
      `INSERT INTO outbox (group_id, actor_id, aggregate_type, aggregate_id, event_type, payload)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        e.groupId,
        e.actorId,
        e.aggregateType,
        e.aggregateId,
        e.type,
        JSON.stringify({ ...data, meta: e.meta }),
      ],
    );
  }
}
