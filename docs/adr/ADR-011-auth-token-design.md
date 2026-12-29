# ADR-011: Authentication tokens (HS256 access JWT, opaque rotating refresh token, bounded grace)

## Context
The mobile app needs to stay signed in for weeks, requests must stay cheap, a stolen credential must be detectable and revocable, and honest users on flaky mobile networks must not be logged out by bad luck.

## Options
1. Server sessions in cookies. Wrong fit for a native app and adds a lookup per request.
2. One long-lived JWT. Cannot be revoked; a theft is silent for its whole life.
3. **Short access JWT plus opaque rotating refresh token with reuse detection** (chosen).
4. Same as 3 but strict single-use with no grace.

## Decision
- **Access token:** JWT, HS256, 15 minutes, claims `sub`, `sid` (family id), `iss`, `aud`. Verified with the server secret, no database read. Library `jose@^5`. HS256 is sufficient because only this API verifies tokens; a `kid` header and dual-secret rollover is the path to rotation when needed.
- **Refresh token:** 256-bit random, opaque, 30-day sliding expiry capped at 90 days from login (the family's absolute lifetime), **stored only as SHA-256** (high-entropy input, so a fast hash is correct), single use, rotated inside a transaction that locks the family row.
- **Reuse detection:** presenting a used token revokes the family and writes `auth.refresh_reuse_detected`; the revocation commits before the 401 is returned.
- **Grace window (10 s, configurable, 0 disables):** a used token whose child is still unused and which was used within the window rotates the child instead of triggering reuse. It forgives exactly one lost response.
- **Retention:** used tokens are kept 7 days (reuse detection window); older ones are purged by a CLI script. A replay older than that is simply `REFRESH_INVALID`, which is still safe because the attacker gets nothing.
- **Passwords:** argon2id, m=19 MiB, t=2, p=1 (OWASP floor); `needsRehash` upgrades hashes at login; unknown emails burn a dummy hash.

## Consequences
- Good: the hot path has no database read; theft is detectable and bounded; honest retries survive.
- Cost: a revoked session's access token works for up to 15 minutes (no per-request check); an attacker holding a just-used token has a 10-second race that ends in both parties being revoked; `refresh_tokens` grows (about 1.4M rows at the assumed load) and needs the purge; the app must implement single-flight refresh correctly or it will self-trigger reuse.
- Alternatives retained: strict mode is one config value; a per-request family-liveness check can be added to the membership query at near-zero cost if the risk profile changes.
