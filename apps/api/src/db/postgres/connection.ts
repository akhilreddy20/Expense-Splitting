import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ConnectionOptions } from 'node:tls';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');

export interface DatabaseSettings {
  DATABASE_URL: string;
  DATABASE_CA_CERT?: string;
}

/**
 * How the app talks to PostgreSQL:
 *  - local: same machine or a Docker service name, no TLS needed
 *  - verified: TLS, and the server proved its identity
 *  - unverified: TLS, but anyone in the middle could impersonate the server (allowed outside production)
 *  - plaintext: the URL explicitly turned TLS off for a remote host
 */
export type DatabaseLink = 'local' | 'verified' | 'unverified' | 'plaintext';

function isLocal(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || !/[.:]/.test(h);
}

export function databaseLink(s: DatabaseSettings): DatabaseLink {
  const url = new URL(s.DATABASE_URL);
  if (isLocal(url.hostname)) return 'local';
  // node-postgres lets SSL parameters in the URL replace the ssl option, so an explicit URL choice wins here too.
  const mode = url.searchParams.get('sslmode');
  if (mode === 'disable') return 'plaintext';
  if (mode === 'no-verify') return 'unverified';
  if (mode) return 'verified';
  return s.DATABASE_CA_CERT ? 'verified' : 'unverified';
}

/**
 * node-postgres connects WITHOUT encryption unless told otherwise, even across the internet.
 * Every remote connection therefore gets TLS here, whatever the URL forgot to say.
 */
export function connectionOptions(s: DatabaseSettings): {
  connectionString: string;
  ssl?: ConnectionOptions;
} {
  const base = { connectionString: s.DATABASE_URL };
  if (databaseLink(s) === 'local' || new URL(s.DATABASE_URL).searchParams.has('sslmode'))
    return base;
  if (!s.DATABASE_CA_CERT) return { ...base, ssl: { rejectUnauthorized: false } };
  const ca = readFileSync(path.resolve(REPO_ROOT, s.DATABASE_CA_CERT), 'utf8');
  return { ...base, ssl: { ca, rejectUnauthorized: true } };
}
