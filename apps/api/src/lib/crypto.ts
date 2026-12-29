import { createHash, createHmac, randomBytes } from 'node:crypto';

export function sha256(data: string | Buffer): Buffer {
  return createHash('sha256').update(data).digest();
}

export function hmacSha256(key: string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

/** 256 random bits, base64url (43 chars). This is the opaque refresh token the client holds. */
export function newOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}
