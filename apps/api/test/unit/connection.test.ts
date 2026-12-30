import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadStoreConfig } from '../../src/config';
import { connectionOptions, databaseLink } from '../../src/db/postgres/connection';

const REMOTE = 'postgresql://u:p@aws-1-eu-west-1.pooler.supabase.com:5432/postgres';
const ca = path.join(mkdtempSync(path.join(os.tmpdir(), 'ca-')), 'ca.crt');
writeFileSync(ca, 'PEM');

describe('database connection', () => {
  it('a remote URL without SSL settings is still encrypted', () => {
    expect(databaseLink({ DATABASE_URL: REMOTE })).toBe('unverified');
    expect(connectionOptions({ DATABASE_URL: REMOTE }).ssl).toEqual({ rejectUnauthorized: false });
  });

  it('a CA certificate turns on verification', () => {
    const s = { DATABASE_URL: REMOTE, DATABASE_CA_CERT: ca };
    expect(databaseLink(s)).toBe('verified');
    expect(connectionOptions(s).ssl).toEqual({ ca: 'PEM', rejectUnauthorized: true });
  });

  it('a missing certificate file is an error, not a silent downgrade', () => {
    expect(() =>
      connectionOptions({ DATABASE_URL: REMOTE, DATABASE_CA_CERT: '/nope/ca.crt' }),
    ).toThrow(/ENOENT/);
  });

  it.each(['localhost', '127.0.0.1', '[::1]', 'postgres'])(
    '%s is local and needs no TLS',
    (host) => {
      const s = { DATABASE_URL: `postgres://u:p@${host}:5432/db` };
      expect(databaseLink(s)).toBe('local');
      expect(connectionOptions(s).ssl).toBeUndefined();
    },
  );

  it('an explicit sslmode in the URL is respected', () => {
    expect(databaseLink({ DATABASE_URL: `${REMOTE}?sslmode=verify-full` })).toBe('verified');
    expect(databaseLink({ DATABASE_URL: `${REMOTE}?sslmode=no-verify` })).toBe('unverified');
    expect(databaseLink({ DATABASE_URL: `${REMOTE}?sslmode=disable` })).toBe('plaintext');
    expect(
      connectionOptions({ DATABASE_URL: `${REMOTE}?sslmode=verify-full` }).ssl,
    ).toBeUndefined();
  });

  it('production refuses a remote database it cannot verify', () => {
    const env = {
      NODE_ENV: 'production',
      MONGO_URL: 'mongodb://m',
      REDIS_URL: 'redis://r',
      DATABASE_URL: REMOTE,
    };
    expect(() => loadStoreConfig(env)).toThrow(/DATABASE_CA_CERT/);
    expect(() => loadStoreConfig({ ...env, DATABASE_URL: `${REMOTE}?sslmode=disable` })).toThrow(
      /DATABASE_CA_CERT/,
    );
    expect(() => loadStoreConfig({ ...env, DATABASE_CA_CERT: ca })).not.toThrow();
    expect(() => loadStoreConfig({ ...env, NODE_ENV: 'development' })).not.toThrow();
  });
});
