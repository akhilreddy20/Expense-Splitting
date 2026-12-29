import fc from 'fast-check';
import {
  formatInviteCode,
  generateInviteCode,
  inviteCodeHash,
  normalizeInviteCode,
} from '../../src/lib/inviteCode';

const codeArb = fc.constant(null).map(() => generateInviteCode());

describe('inviteCode', () => {
  it('property: normalize(format(c)) = c, in any case and with stray spaces', () => {
    fc.assert(
      fc.property(codeArb, (c) => {
        expect(normalizeInviteCode(formatInviteCode(c))).toBe(c);
        expect(normalizeInviteCode(` ${formatInviteCode(c).toLowerCase()} `)).toBe(c);
      }),
      { numRuns: 500 },
    );
  });

  it('maps ambiguous characters consistently (O to 0, I and L to 1)', () => {
    expect(normalizeInviteCode('OOOO-IIII-LLLL')).toBe('000011111111');
    expect(normalizeInviteCode('oooo-iiii-llll')).toBe('000011111111');
  });

  it('rejects wrong length and characters outside the alphabet (U, spaces inside, punctuation)', () => {
    expect(normalizeInviteCode('ABCD-EFGH')).toBeNull();
    expect(normalizeInviteCode('UUUU-UUUU-UUUU')).toBeNull();
    expect(normalizeInviteCode('ABCD-EFGH-JKM!')).toBeNull();
    expect(normalizeInviteCode('')).toBeNull();
  });

  it('generates 10,000 unique 12 character codes that all normalize to themselves', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 10_000; i++) {
      const c = generateInviteCode();
      expect(c).toMatch(/^[0-9A-HJKMNP-TV-Z]{12}$/);
      expect(normalizeInviteCode(c)).toBe(c);
      seen.add(c);
    }
    expect(seen.size).toBe(10_000);
  });

  it('hash is a 32 byte HMAC that depends on the pepper', () => {
    const a = inviteCodeHash('ABCDEFGHJKMN', 'p'.repeat(32));
    expect(a).toHaveLength(32);
    expect(a.equals(inviteCodeHash('ABCDEFGHJKMN', 'q'.repeat(32)))).toBe(false);
  });
});
