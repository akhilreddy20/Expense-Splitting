/** Defaults match docker-compose.yml and the CI service containers. Override with TEST_* variables. */
export const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgres://splitledger:splitledger@localhost:5432/splitledger_test';
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379';
