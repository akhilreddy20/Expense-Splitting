import { EVENT_ROUTING, EVENT_TYPES } from '../events';
import { ERROR_CODES, ERROR_STATUS } from '../errors';
import { eventPayloadSchemas } from './events';
import { registerRequestSchema, loginRequestSchema } from './auth';
import {
  createGroupRequestSchema,
  createInviteRequestSchema,
  updateGroupRequestSchema,
} from './groups';

describe('shared request schemas', () => {
  it('normalizes email and trims display name on register', () => {
    const r = registerRequestSchema.parse({
      email: '  Foo@X.COM ',
      password: 'correct horse',
      displayName: '  Ann ',
    });
    expect(r.email).toBe('foo@x.com');
    expect(r.displayName).toBe('Ann');
  });

  it('rejects short passwords and unknown keys (bodies are strict)', () => {
    expect(
      registerRequestSchema.safeParse({ email: 'a@b.co', password: 'short', displayName: 'A' })
        .success,
    ).toBe(false);
    expect(
      loginRequestSchema.safeParse({ email: 'a@b.co', password: 'x', isAdmin: true }).success,
    ).toBe(false);
  });

  it('only accepts supported currencies, and group update cannot change currency', () => {
    expect(createGroupRequestSchema.safeParse({ name: 'Trip', currency: 'JPY' }).success).toBe(
      false,
    );
    expect(createGroupRequestSchema.safeParse({ name: 'Trip', currency: 'INR' }).success).toBe(
      true,
    );
    expect(updateGroupRequestSchema.safeParse({ name: 'x', currency: 'USD' }).success).toBe(false);
  });

  it('applies invite defaults of 7 days and 20 uses', () => {
    expect(createInviteRequestSchema.parse({})).toEqual({ expiresInDays: 7, maxUses: 20 });
    expect(createInviteRequestSchema.safeParse({ maxUses: 101 }).success).toBe(false);
  });
});

describe('catalogs stay consistent', () => {
  it('every event type has a routing entry and every Phase 1 payload type is a known event', () => {
    for (const t of EVENT_TYPES) expect(EVENT_ROUTING[t]).toBeDefined();
    for (const t of Object.keys(eventPayloadSchemas)) expect(EVENT_TYPES).toContain(t);
    expect(Object.keys(eventPayloadSchemas)).toHaveLength(11);
  });

  it('every error code maps to a 4xx or 5xx status', () => {
    for (const c of ERROR_CODES) expect(ERROR_STATUS[c]).toBeGreaterThanOrEqual(400);
  });
});
