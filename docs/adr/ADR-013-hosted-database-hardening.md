# ADR-013: Hosted databases: always encrypt, and shut the provider's data API

**Status:** Accepted (Phase 1 hardening)

## Context

Development moved from Docker to Supabase (PostgreSQL) and MongoDB Atlas. That broke two assumptions that were true for a database on localhost:

1. node-postgres connects **without encryption** when the URL has no SSL setting, and Supabase accepts that unless SSL is enforced. Password hashes and emails would cross the internet in the clear.
2. Supabase publishes the `public` schema through a REST API with a key that is meant to be public. On projects with the older default grants, a table without row level security is readable and writable by anyone holding that key. Our tables had none.

## Decision

- **Transport.** Every non-local PostgreSQL connection uses TLS, whatever the URL says or forgets. With `DATABASE_CA_CERT` the server is also verified. Without it development logs a warning and production refuses to start. An explicit `sslmode` in the URL is respected (and `disable` is refused in production).
- **Data API.** Migration `0002` enables row level security with **no policies** on all 21 tables and revokes the grants of `anon` and `authenticated` when those roles exist. The API connects as the table owner, which is not subject to row level security.
- **It stays that way.** A test fails if any table in `public` lacks row level security, so a later migration cannot forget. `npm run smoke` checks the live database for exposure and encryption.

## Alternatives rejected

- *Turn off the Data API in the Supabase dashboard only.* Good as an extra step, but a setting outside the repository can be switched back without review.
- *Move the tables to a private schema.* Works, but rewrites every migration and query for no extra protection.
- *Per-user policies in the database.* The mobile app never talks to PostgreSQL directly, and authorization already lives in one middleware (ADR-012). Two sources of truth would drift.

## Consequences

- The API must connect as the role that owns the tables. Any other role sees zero rows instead of an error, which looks like data loss: check the role first.
- Each developer downloads the provider certificate once.
