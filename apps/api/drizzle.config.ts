import { defineConfig } from 'drizzle-kit';

// The hand-written SQL in src/db/postgres/migrations is the source of truth (it contains triggers and
// constraint triggers that drizzle-kit cannot generate). drizzle-kit is used for `studio` and for the
// drift check that is added in Phase 1 (docs/adr/ADR-007).
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/postgres/schema.ts',
  out: './src/db/postgres/migrations',
  dbCredentials: { url: process.env.DATABASE_URL ?? '' },
});
