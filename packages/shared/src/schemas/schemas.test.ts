import { EVENT_ROUTING, EVENT_TYPES } from '../events';
import { ERROR_CODES, ERROR_STATUS } from '../errors';
import { eventPayloadSchemas } from './events';
import { singleLineText } from './text';
import { Email, registerRequestSchema, loginRequestSchema } from './auth';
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

describe('singleLineText', () => {
  it('accepts any language and emoji, rejects what the stores cannot hold', () => {
    const s = singleLineText(20);
    for (const ok of ['Akhil', 'नमस्ते', '日本', '👨‍👩‍👧', "O'Brien"])
      expect(s.safeParse(ok).success).toBe(true);
    for (const bad of [
      '',
      '   ',
      'a\u0000b',
      'a\nb',
      '\ud800',
      'x\udc00',
      'a\u0085b',
      'x'.repeat(21),
    ]) {
      expect(s.safeParse(bad).success).toBe(false);
    }
  });
});

describe('zod 4 behaviour we rely on', () => {
  it('counts code points, like char_length in PostgreSQL: one emoji is one character', () => {
    const user = { email: 'a@b.co', displayName: 'A' };
    expect(registerRequestSchema.safeParse({ ...user, password: '🔥'.repeat(9) }).success).toBe(
      false,
    );
    expect(registerRequestSchema.safeParse({ ...user, password: '🔥'.repeat(10) }).success).toBe(
      true,
    );
    expect(singleLineText(80).safeParse('🔥'.repeat(80)).success).toBe(true);
    expect(singleLineText(80).safeParse('🔥'.repeat(81)).success).toBe(false);
  });

  it('normalizes the email before validating it', () => {
    expect(Email.parse('  A.B+tag@Example.CO ')).toBe('a.b+tag@example.co');
    for (const bad of ['a@b', 'a..b@c.co', 'a b@c.co', ''])
      expect(Email.safeParse(bad).success).toBe(false);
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
