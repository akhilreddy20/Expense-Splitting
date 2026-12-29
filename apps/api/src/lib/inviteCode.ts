import { randomBytes } from 'node:crypto';
import { hmacSha256 } from './crypto';

/** Crockford base32: no I, L, O, U. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const NORMALIZED = /^[0-9A-HJKMNP-TV-Z]{12}$/;

/** 60 random bits as 12 base32 characters. */
export function generateInviteCode(): string {
  const bits = randomBytes(8).readBigUInt64BE() >> 4n;
  let out = '';
  for (let i = 11; i >= 0; i--) {
    out += ALPHABET[Number((bits >> BigInt(i * 5)) & 31n)];
  }
  return out;
}

/** ABCD-EFGH-JKMN, for display only. */
export function formatInviteCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8, 12)}`;
}

/** Returns the canonical 12 characters, or null if the input cannot be a code. */
export function normalizeInviteCode(input: string): string | null {
  const cleaned = input
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  return NORMALIZED.test(cleaned) ? cleaned : null;
}

export function inviteCodeHash(normalizedCode: string, pepper: string): Buffer {
  return hmacSha256(pepper, normalizedCode);
}
