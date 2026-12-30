# Phase 1 LLD: Auth and groups (PostgreSQL)

Status: **Gate A approved (`APPROVED: design Phase 1`), decisions D1 to D8 accepted as recommended. Gate B: backend and mobile app implemented.** Where the code differs from the text below, section 12 says so and why. Companion: [`phase-1-hld.md`](phase-1-hld.md). Overall: [`overall-lld.md`](overall-lld.md).

## 1. Module and class design

### 1.1 New files (all under the layout fixed in `overall-lld.md` section 1)

```
packages/shared/src/
  errors.ts              ERROR_CODES, ApiErrorBody
  schemas/auth.ts        Email, Password, DisplayName, request/response schemas
  schemas/groups.ts      group, member, invite request/response schemas, SUPPORTED_CURRENCIES
  schemas/events.ts      payload schemas for the 11 Phase 1 event types
  events.ts              (edit) add auth.registered, group.archived, invite.created, invite.revoked
apps/api/src/
  server.ts              process entry: build deps, listen, graceful shutdown
  http/app.ts            createApp(deps): Express
  http/middleware/       requestId, errorHandler, rateLimit, authenticate, validate, requireGroupMember
  http/routes/           auth, me, groups, members, invites, health   (each exports a route table)
  services/              AuthService, TokenService, PasswordService, GroupService, MembershipService, InviteService
  repositories/          UserRepository, RefreshTokenRepository, GroupRepository, MemberRepository,
                         InviteRepository, GroupSequenceRepository, OutboxRepository, BalanceReadRepository
  db/postgres/           pool.ts, tx.ts (withTransaction), migrations/0001_auth_groups.sql
  lib/                   errors.ts (AppError), logger.ts, clock.ts, crypto.ts, inviteCode.ts
apps/api/test/           unit/, integration/, helpers/ (testApp, testDb, fakeClock, fakeRefreshRepo)
apps/mobile/src/         see section 9
```

### 1.2 Class and module diagram

```mermaid
classDiagram
  class AuthService {
    +register(input, ctx) AuthResult
    +login(input, ctx) AuthResult
    +refresh(token, ctx) AuthResult
    +logout(sid, userId) void
    +logoutAll(userId, ctx) void
  }
  class TokenService {
    +issueSession(tx, userId, deviceLabel) IssuedSession
    +rotate(tx, presented, ctx) RotationOutcome
    +revokeFamily(tx, familyId, reason) boolean
    +revokeAllForUser(tx, userId) number
    +signAccessToken(userId, sid) SignedAccess
    +verifyAccessToken(jwt) AccessClaims
  }
  class PasswordService {
    +hash(plain) string
    +verify(hash, plain) boolean
    +needsRehash(hash) boolean
    +burn(plain) void
  }
  class GroupService
  class MembershipService
  class InviteService
  class RefreshTokenRepository {
    <<interface>>
  }
  class MemberRepository {
    <<interface>>
  }
  class OutboxRepository {
    +append(tx, event) void
  }
  AuthService --> TokenService
  AuthService --> PasswordService
  AuthService --> OutboxRepository
  TokenService --> RefreshTokenRepository
  GroupService --> MemberRepository
  GroupService --> OutboxRepository
  MembershipService --> MemberRepository
  MembershipService --> OutboxRepository
  InviteService --> MemberRepository
  InviteService --> OutboxRepository
```

**Caption.** Services hold the rules and open the transaction; repositories hold the SQL; the outbox repository is the one shared collaborator that every state-changing service calls inside its transaction. Narrate it as "controllers call services, services call repositories, and every write also calls `OutboxRepository.append` on the same transaction handle". `RefreshTokenRepository` is an interface so the rotation logic can be unit-tested against an in-memory fake and then proved against real PostgreSQL by running the same contract suite on both.

### 1.3 Single responsibilities

| Module | Responsibility | Depends on |
|---|---|---|
| `PasswordService` | argon2id hash, verify, `needsRehash`, `burn` (dummy verify to equalize timing) | `argon2` |
| `TokenService` | mint and verify access JWTs; issue, rotate, revoke refresh tokens; `rotate` owns its transaction because the revocation must commit before the 401 | `RefreshTokenRepository`, `Clock`, `jose` |
| `AuthService` | register, login, refresh, logout use cases; owns the transaction boundary and outbox writes; enforces login throttling | `TokenService`, `PasswordService`, `UserRepository`, `LoginThrottle` |
| `GroupService` | create, read, list, rename, archive | repositories, `OutboxRepository` |
| `MembershipService` | role change, remove, leave, with the last-owner and balance rules | `MemberRepository`, `GroupSequenceRepository`, `BalanceReadRepository` |
| `InviteService` | create, list, revoke, accept | `InviteRepository`, `MemberRepository` |
| `requireGroupMember` | the only code that decides group access for HTTP | `MemberRepository` |

Dependency direction (enforced by an ESLint `no-restricted-imports` rule added in Gate B): `routes -> services -> repositories -> db`; `services` never import `express`; `repositories` never import services; nothing imports `routes`.

### 1.4 Public interfaces (TypeScript signatures)

```ts
// lib/clock.ts
export interface Clock { now(): Date }

// db/postgres/tx.ts. Tx is opaque to services; only repositories unwrap it.
export interface Tx { readonly __brand: 'Tx' }
export type TxRunner = <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>; // retries 40P01/40001 up to 2 times

// services/TokenService.ts
export interface IssuedSession {
  familyId: string;
  refreshToken: string;          // plaintext, returned to the client once, never stored
  refreshTokenExpiresAt: Date;
}
export type RotationOutcome =
  | { kind: 'rotated'; userId: string; session: IssuedSession; viaGrace: boolean }
  | { kind: 'reuse_detected'; userId: string; familyId: string; presentedTokenId: string }
  | { kind: 'invalid'; reason: 'unknown' | 'expired' | 'family_revoked' | 'user_disabled' };

export interface SignedAccess { accessToken: string; accessTokenExpiresAt: Date }
export interface AccessClaims { userId: string; sid: string; expiresAt: Date }

// repositories/RefreshTokenRepository.ts (contract-tested on a fake and on PostgreSQL)
export interface RefreshTokenRepository {
  createFamily(tx: Tx, p: { userId: string; deviceLabel: string | null }): Promise<{ id: string; createdAt: Date }>;
  insertToken(tx: Tx, p: { familyId: string; tokenHash: Buffer; parentId: string | null; expiresAt: Date }): Promise<{ id: string }>;
  findTokenByHash(tx: Tx, hash: Buffer): Promise<{ id: string; familyId: string } | null>;      // no lock
  lockFamily(tx: Tx, familyId: string): Promise<FamilyRow>;                                    // SELECT ... FOR UPDATE
  getToken(tx: Tx, id: string): Promise<TokenRow>;
  findChild(tx: Tx, parentId: string): Promise<TokenRow | null>;
  markUsed(tx: Tx, id: string, at: Date): Promise<boolean>;                                    // false if already used
  touchFamily(tx: Tx, familyId: string, at: Date): Promise<void>;
  revokeFamily(tx: Tx, familyId: string, reason: RevokeReason, at: Date): Promise<boolean>;    // false if already revoked
  lockLiveFamiliesForUser(tx: Tx, userId: string): Promise<string[]>;                          // ORDER BY id FOR UPDATE
}

// services/AuthService.ts
export interface RequestContext { requestId: string; ip: string; userAgent: string | null }
export interface AuthResult {
  user: { id: string; email: string; displayName: string };
  accessToken: string; accessTokenExpiresAt: Date;
  refreshToken: string; refreshTokenExpiresAt: Date;
}

// http/middleware/authenticate.ts
export interface AuthContext { userId: string; sid: string }                 // on req.auth
// http/middleware/requireGroupMember.ts
export interface Membership { groupId: string; userId: string; role: 'owner' | 'member'; archived: boolean } // on req.membership
export function requireGroupMember(opts?: { roles?: MemberRole[]; allowArchived?: boolean }): RequestHandler;
```

### 1.5 Typed route definition (so validation and typing cannot drift)

```ts
// http/routes/define.ts
export interface RouteDef<P, Q, B> {
  method: 'get' | 'post' | 'patch' | 'delete';
  path: string;                              // e.g. '/groups/:groupId/members/:userId'
  auth: 'none' | 'jwt';
  rateTier: 'authStrict' | 'refresh' | 'write' | 'read' | 'health';
  group?: { roles?: MemberRole[]; allowArchived?: boolean };   // present => requireGroupMember is mounted
  schemas: { params?: ZodType<P>; query?: ZodType<Q>; body?: ZodType<B> };
  handler: (ctx: { params: P; query: Q; body: B; auth: AuthContext; membership?: Membership; req: RequestContext }) => Promise<Result>;
}
```

Every route file exports an array of `RouteDef`. `createApp` mounts them in one loop, so the middleware order below is applied identically everywhere, and tests can iterate the same table.

### 1.6 Middleware order (exact)

| # | Middleware | Why here |
|---|---|---|
| 1 | `requestId` (validate or generate, set `X-Request-Id`) | every log line and error needs it |
| 2 | `pino-http` request logging with redaction | after id, before anything can fail |
| 3 | `helmet`, strict `cors` (allowlist from env, default none), `trust proxy` from env | headers and correct `req.ip` |
| 4 | per-instance in-memory IP limiter (generous ceiling) | still bounds abuse if Redis is down |
| 5 | Redis IP limiter for the route's tier (`authStrict` 10/min, `refresh` 60/min, `write` and `read` global 600/min) | cheap rejection before any parsing or hashing |
| 6 | `express.json({ limit: '100kb', strict: true })`, content-type check | size limit before validation |
| 7 | `authenticate` (JWT verify, pinned HS256, iss, aud, 5 s clock tolerance) when `auth: 'jwt'` | anonymous traffic never reaches validators or the database |
| 8 | per-user Redis limiter (`write` 60/min, `read` 300/min) | needs the user id from step 7 |
| 9 | `validate` (Zod params, query, body; **bodies are `.strict()`**) | the group middleware needs a valid uuid |
| 10 | `requireGroupMember` when the route declares `group` | membership lookup, role and archived rules |
| 11 | handler, then `errorHandler` (last) | one place maps every error to the response shape |

This differs from the order the brief listed (rate limit, validation, authentication, authorization). The deviation is deliberate: authenticating before validating stops anonymous callers from exercising schemas, and validating before authorizing is required because the membership query needs a well-formed group id. Flagged as open decision D6.

### 1.7 New dependencies (justified)

| Package | Why | Alternative rejected |
|---|---|---|
| `express`, `helmet`, `cors` | fixed stack | |
| `argon2` | argon2id, prebuilt binaries for Windows/Linux | `bcrypt` (not memory-hard) |
| `jose@^5` | JWT sign/verify, no dependencies, pins algorithms. Pinned to v5 because v6 is ESM-only and the repo is CommonJS | `jsonwebtoken` (older, more footguns) |
| `express-rate-limit`, `rate-limit-redis` | fixed stack; official Redis store | hand-rolled counters |
| `pino`, `pino-http` | fixed stack; request logging with redaction | |
| `supertest` (dev) | fixed stack | |
| Mobile: `@react-navigation/native`, `@react-navigation/native-stack`, `react-native-screens`, `react-native-safe-area-context`, `@tanstack/react-query`, `react-native-keychain` | fixed stack; the first four are React Navigation's required peers | Redux (not needed), axios (native `fetch` is enough) |

No other libraries. `ioredis`, `pg`, `drizzle-orm`, `zod` already exist from Phase 0.

## 2. Data model detail

### 2.1 Migration `0001_auth_groups.sql` (design; applied in Gate B; every item gets an adversarial test in `invariants.sql`/Jest)

```sql
-- refresh tokens: linear chain, immutable except the one-time used_at
CREATE UNIQUE INDEX refresh_tokens_parent_unique ON refresh_tokens (parent_id) WHERE parent_id IS NOT NULL;  -- at most one child; also serves findChild
CREATE INDEX refresh_tokens_used_idx ON refresh_tokens (used_at) WHERE used_at IS NOT NULL;                -- purge of used tokens older than 7 days
-- trigger refresh_tokens_guard: BEFORE UPDATE. Only used_at may change, and only NULL -> value (plus parent_id -> NULL when the purge deletes the parent). BEFORE DELETE allowed only for the purge role/script.
-- (purge runs as the app role, so DELETE stays allowed; mutation of any other column or un-using a token raises 23514)

-- families: a revoked family stays revoked
-- trigger rtf_revocation_final: BEFORE UPDATE. If OLD.revoked_at IS NOT NULL then revoked_at and revoked_reason must be unchanged.

-- groups: currency and creator never change (the ledger depends on it)
-- trigger groups_immutable_core: BEFORE UPDATE. NEW.currency = OLD.currency AND NEW.created_by = OLD.created_by.

-- members: rows are history, never deleted; a group always has an active owner
-- trigger group_members_no_delete: BEFORE DELETE -> forbid_mutation()
-- constraint trigger group_members_keep_owner: AFTER INSERT OR UPDATE ON group_members
--   DEFERRABLE INITIALLY DEFERRED, FOR EACH ROW:
--   IF NOT EXISTS (SELECT 1 FROM group_members WHERE group_id = NEW.group_id AND role = 'owner' AND left_at IS NULL)
--   THEN RAISE EXCEPTION 'group % must keep an active owner' USING ERRCODE = '23514'.
```

Why these and not more: they are exactly the invariants Phase 1's services rely on. The service layer returns friendly errors first (`LAST_OWNER`); the triggers are the race-proof backstop (ADR-006 philosophy, ADR-012).

### 2.2 Tables touched, and the query each index serves

| Query (service) | Table and index used |
|---|---|
| login: `SELECT ... FROM users WHERE email = $1` | `users_email_unique` |
| refresh step 1 (no lock): `SELECT id, family_id FROM refresh_tokens WHERE token_hash = $1` | `refresh_tokens_hash_unique` |
| refresh step 2: `SELECT * FROM refresh_token_families WHERE id = $1 FOR UPDATE` | PK |
| refresh grace path: `SELECT * FROM refresh_tokens WHERE parent_id = $1` | `refresh_tokens_parent_unique` (new) |
| logout-all: `SELECT id FROM refresh_token_families WHERE user_id = $1 AND revoked_at IS NULL ORDER BY id FOR UPDATE` | `rtf_user_live_idx` |
| purge: `DELETE FROM refresh_tokens WHERE used_at < now() - interval '7 days'` and `WHERE expires_at < now() - interval '1 day'` | `refresh_tokens_used_idx` (new), `refresh_tokens_expires_idx` |
| authorize every group request: `SELECT gm.role, g.archived_at FROM group_members gm JOIN groups g ON g.id = gm.group_id WHERE gm.group_id = $1 AND gm.user_id = $2 AND gm.left_at IS NULL` | `group_members` PK, `groups` PK |
| list my groups: `... FROM group_members gm JOIN groups g ... WHERE gm.user_id = $1 AND gm.left_at IS NULL ORDER BY g.created_at DESC, g.id DESC LIMIT 100`, member count via correlated count on the PK range | `group_members_user_active_idx` |
| list members: `... WHERE group_id = $1 AND left_at IS NULL` joined to `users` | `group_members` PK prefix |
| invite lookup: `SELECT id, group_id FROM group_invites WHERE code_hash = $1` | `group_invites_hash_unique` |
| invite consume (guarded): `UPDATE group_invites SET use_count = use_count + 1 WHERE id = $1 AND revoked_at IS NULL AND expires_at > now() AND (max_uses IS NULL OR use_count < max_uses)` | PK |
| list active invites: `WHERE group_id = $1 AND revoked_at IS NULL AND expires_at > now()` (exhausted ones filtered in SQL: `max_uses IS NULL OR use_count < max_uses`) | `group_invites_group_idx` |
| lock group: `SELECT last_seq FROM group_sequences WHERE group_id = $1 FOR UPDATE` and `UPDATE ... SET last_seq = last_seq + 1 ... RETURNING last_seq` | PK |

Expected plans (for the Phase 3 perf file, not measured yet): all of the above are PK or unique-index lookups; the only range scans are "my groups" and "members of group", both bounded by group and membership size (tens of rows).

### 2.3 Outbox events written in Phase 1

All inside the same transaction as the change. `outbox.group_id` is set for group events, null for auth events. **Payloads never contain tokens, codes, hashes or passwords.** Schemas live in `packages/shared/src/schemas/events.ts`.

| Event type | aggregate | actor | payload | feed / audit / push (routing) |
|---|---|---|---|---|
| `auth.registered` (new) | user, userId | userId | `{ userId }` | no / yes / no |
| `auth.login` | user, userId | userId | `{ userId, familyId, deviceLabel }` | no / yes / no |
| `auth.logout_all` | user, userId | userId | `{ userId, revokedFamilies }` | no / yes / no |
| `auth.refresh_reuse_detected` | user, userId | userId | `{ userId, familyId, presentedTokenId }` | no / yes / no |
| `group.created` | group, groupId | creator | `{ groupId, name, currency }` | yes / no / no |
| `group.archived` (new) | group, groupId | owner | `{ groupId }` | yes / yes / no |
| `member.joined` | group, groupId | joiner (creator for the creator row) | `{ groupId, userId, via: 'creator' \| 'invite', inviteId? }` | yes / yes / no |
| `member.left` | group, groupId | actor | `{ groupId, userId, removedBy }` (`removedBy` null when self-leave) | yes / yes / no |
| `member.role_changed` | group, groupId | owner | `{ groupId, userId, from, to }` | yes / yes / no |
| `invite.created` (new) | invite, inviteId | owner | `{ groupId, inviteId, expiresAt, maxUses }` | no / yes / no |
| `invite.revoked` (new) | invite, inviteId | owner | `{ groupId, inviteId }` | no / yes / no |

`outbox.payload.meta` carries `{ requestId, ip, userAgent }` for the audit projector. **Failed logins are logged, not written to the outbox**: otherwise an attacker gets a free write amplifier into PostgreSQL, and the rate limiters already bound the abuse.

Because no consumer exists until Phase 4, `published_at` stays null; the partial index keeps the backlog cheap. The Phase 4 relay processes the backlog in `created_at` order on first start.

## 3. API contracts

Conventions: base path `/v1`. JSON. Timestamps ISO-8601 UTC strings. Request bodies are strict (unknown keys give 400). All errors use the shape in `overall-lld.md` section 3. Group routes return **404 `NOT_FOUND`** to non-members. "Tier" refers to the middleware table in 1.6. Phase 1 needs no `Idempotency-Key`.

Shared Zod shapes:

```ts
const Email = z.string().trim().toLowerCase().email().max(254);
const Password = z.string().min(10).max(128);              // length in code points; NFKC-normalized before hashing
const DisplayName = z.string().trim().min(1).max(80);
const DeviceLabel = z.string().trim().min(1).max(60).optional();
const Uuid = z.string().uuid();
const GroupName = z.string().trim().min(1).max(100);
const Currency = z.enum(['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD', 'CAD']); // all have 2 minor-unit digits (see D7)

const UserDto = z.object({ id: Uuid, email: Email, displayName: DisplayName });
const AuthResponse = z.object({
  user: UserDto,
  accessToken: z.string(), accessTokenExpiresAt: z.string().datetime(),
  refreshToken: z.string(), refreshTokenExpiresAt: z.string().datetime(),
});
const GroupDto = z.object({
  id: Uuid, name: GroupName, currency: Currency, createdAt: z.string().datetime(),
  archivedAt: z.string().datetime().nullable(), myRole: z.enum(['owner', 'member']), memberCount: z.number().int(),
});
const MemberDto = z.object({ userId: Uuid, displayName: DisplayName, role: z.enum(['owner', 'member']), joinedAt: z.string().datetime() }); // never email
```

### 3.1 Auth

| Endpoint | Request | Success | Errors |
|---|---|---|---|
| `POST /auth/register` (tier authStrict, no auth) | `{ email, password, displayName, deviceLabel? }` | `201` `AuthResponse` | `400 VALIDATION_FAILED`, `409 EMAIL_TAKEN`, `429 RATE_LIMITED` |
| `POST /auth/login` (authStrict) | `{ email, password, deviceLabel? }` | `200` `AuthResponse` | `400`, `401 INVALID_CREDENTIALS` (same body for unknown email, wrong password, disabled user), `429` |
| `POST /auth/refresh` (refresh; the refresh token is the credential) | `{ refreshToken }` (string, 20 to 200 chars) | `200` `AuthResponse` (new pair) | `400`, `401 REFRESH_INVALID` (unknown, expired, revoked family, disabled user), `401 REFRESH_REUSED` (family now revoked), `429` |
| `POST /auth/logout` (jwt, write) | none (empty object) | `204`; revokes family `sid`; idempotent | `401 UNAUTHENTICATED` / `TOKEN_EXPIRED` |
| `POST /auth/logout-all` (jwt, write) | none | `204`; revokes every live family of the user, writes `auth.logout_all` | `401` |
| `GET /me` (jwt, read) | none | `200` `{ user: UserDto }` | `401` |

Notes: the same `AuthResponse` shape is returned by register, login and refresh so the client has one parser. Access token claims: `sub`, `sid`, `iss: 'splitledger'`, `aud: 'splitledger-api'`, `iat`, `exp` (15 min). Authentication failures: malformed, bad signature, wrong alg, wrong iss/aud give `401 UNAUTHENTICATED`; a correctly signed but expired token gives `401 TOKEN_EXPIRED` (the client's cue to refresh).

### 3.2 Groups (all jwt)

| Endpoint | Role | Request | Success | Errors |
|---|---|---|---|---|
| `POST /groups` (write) | any user | `{ name, currency }` | `201` `GroupDto` (`myRole: 'owner'`, `memberCount: 1`) | `400` |
| `GET /groups` (read) | any user | none | `200` `{ items: GroupDto[] }` (my active memberships, newest first, max 100; archived ones included with `archivedAt` set) | |
| `GET /groups/:groupId` (read) | member | none | `200` `GroupDto` | `404` |
| `PATCH /groups/:groupId` (write) | owner | `{ name }` (currency is immutable and not accepted) | `200` `GroupDto` | `403 FORBIDDEN_ROLE`, `404`, `409 GROUP_ARCHIVED` |
| `DELETE /groups/:groupId` = archive (write) | owner | none | `204`; idempotent; archived groups are read-only except leaving | `403`, `404` |

### 3.3 Members (all jwt)

| Endpoint | Role | Request | Success | Errors |
|---|---|---|---|---|
| `GET /groups/:groupId/members` (read) | member | none | `200` `{ items: MemberDto[] }` (active only, ordered by joinedAt) | `404` |
| `PATCH /groups/:groupId/members/:userId` (write) | owner | `{ role: 'owner' \| 'member' }` | `200` `MemberDto`; same role is a no-op `200` | `403`, `404` (target not an active member), `409 LAST_OWNER`, `409 GROUP_ARCHIVED` |
| `DELETE /groups/:groupId/members/:userId` (write) | owner removes anyone; a member may remove only self (leave) | none | `204` | `403 FORBIDDEN_ROLE` (member removing another), `404`, `409 LAST_OWNER`, `409 MEMBER_HAS_BALANCE`, `409 GROUP_ARCHIVED` (removal by an owner in an archived group; **self-leave is allowed in archived groups**) |

### 3.4 Invites

| Endpoint | Role | Request | Success | Errors |
|---|---|---|---|---|
| `POST /groups/:groupId/invites` (write) | owner | `{ expiresInDays?: 1..30 (default 7), maxUses?: 1..100 (default 20) }` | `201` `{ id, code: "ABCD-EFGH-JKMN", expiresAt, maxUses }`. **The code appears only in this response** | `403`, `404`, `409 GROUP_ARCHIVED` |
| `GET /groups/:groupId/invites` (read) | owner | none | `200` `{ items: { id, createdAt, expiresAt, maxUses, useCount }[] }` (active only; never contains codes) | `403`, `404` |
| `DELETE /groups/:groupId/invites/:inviteId` (write) | owner | none | `204`; idempotent | `403`, `404` (invite not in this group) |
| `POST /invites/accept` (authStrict, jwt, **not group-authorized**) | any user | `{ code }` (normalized server side) | `200` `{ group: GroupDto }` | `404 INVITE_INVALID` (unknown, expired, revoked, exhausted, or archived group: one identical body), `409 ALREADY_MEMBER` (use not consumed), `429` |

### 3.5 Health

`GET /healthz` always `200 { status: 'ok' }`. `GET /readyz` pings PostgreSQL, MongoDB and Redis with a 1 s timeout each; `200` if PostgreSQL is up, otherwise `503`; the body lists `ok/down` per dependency and nothing else (a Redis or Mongo outage reports `degraded` but stays `200`, because auth and groups work without them).

### 3.6 Deviations from `api-surface.md` (that file is updated alongside this design)

Added `GET /groups/:groupId/invites`. `POST /auth/logout` revokes by the JWT's `sid` (no body). The `auth` rate tier is 10/min/IP (login, register, accept) with a separate `refresh` tier of 60/min/IP, plus failed-login counters (10 per hour per email+IP pair, 100 per hour per email) instead of the single "10/hour per email".

## 4. Sequence diagrams

### 4.1 Register and login

```mermaid
sequenceDiagram
  autonumber
  participant App
  participant API as API middleware + AuthService
  participant RD as Redis
  participant PG as PostgreSQL

  App->>API: POST /auth/login {email, password}
  API->>RD: IP limiter (authStrict)
  API->>RD: GET failed-login counters (email+ip, email)
  alt over limit
    API-->>App: 429 RATE_LIMITED + Retry-After
  else under limit
    API->>PG: SELECT user BY email
    alt user missing or disabled
      API->>API: PasswordService.burn (dummy argon2 verify)
      API->>RD: INCR failed counters (best effort)
      API-->>App: 401 INVALID_CREDENTIALS
    else user found
      API->>API: argon2id verify
      alt wrong password
        API->>RD: INCR failed counters (best effort)
        API-->>App: 401 INVALID_CREDENTIALS
      else correct
        API->>PG: BEGIN
        API->>PG: INSERT family, INSERT refresh_token (sha256 hash)
        API->>PG: INSERT outbox auth.login (meta: requestId, ip, ua)
        PG-->>API: COMMIT
        API->>RD: DEL counter for email+ip (best effort)
        opt hash parameters outdated
          API->>PG: UPDATE users SET password_hash (rehash)
        end
        API-->>App: 200 AuthResponse
      end
    end
  end
```

**Caption.** The password hash is verified outside any transaction (it is CPU work, not database work), and the transaction only starts once the credentials are right, so it stays short. Unknown emails still burn a hash so response time does not reveal which emails exist. Narrate the order: "limits first, then verify, then one small transaction". Register follows the same shape with `INSERT users` first and a `23505` unique violation on email mapped to `409 EMAIL_TAKEN`.

### 4.2 Refresh with rotation, grace and reuse detection

```mermaid
sequenceDiagram
  autonumber
  participant App
  participant API as AuthService.refresh
  participant PG as PostgreSQL

  App->>API: POST /auth/refresh {refreshToken T}
  API->>PG: BEGIN
  API->>PG: SELECT id, family_id FROM refresh_tokens WHERE token_hash = sha256(T)
  alt no such token
    API->>PG: COMMIT (nothing written)
    API-->>App: 401 REFRESH_INVALID
  else token found
    API->>PG: SELECT family FROM refresh_token_families WHERE id = F FOR UPDATE
    API->>PG: re-read token row (now stable under the lock)
    alt family already revoked or user disabled
      API->>PG: COMMIT (nothing written)
      API-->>App: 401 REFRESH_INVALID
    else token expired or family older than 90 days
      API->>PG: UPDATE family SET revoked (reason expired)
      API->>PG: COMMIT
      API-->>App: 401 REFRESH_INVALID
    else T is unused (normal)
      API->>PG: UPDATE token SET used_at = now (WHERE used_at IS NULL)
      API->>PG: INSERT successor (parent = T)
      API->>PG: UPDATE family last_used_at
      API->>PG: COMMIT
      API-->>App: 200 AuthResponse
    else T used within grace and its child C is unused and unexpired
      Note over API,PG: lost-response retry. Rotate the child instead.
      API->>PG: UPDATE C SET used_at = now
      API->>PG: INSERT successor (parent = C)
      API->>PG: COMMIT
      API-->>App: 200 AuthResponse
    else T used (outside grace, or child already used)
      Note over API,PG: REUSE DETECTED
      API->>PG: UPDATE family SET revoked_at = now, reason = reuse_detected
      API->>PG: INSERT outbox auth.refresh_reuse_detected
      API->>PG: COMMIT (revocation must persist)
      API-->>App: 401 REFRESH_REUSED
    end
  end
```

**Caption.** The family row lock turns "which token wins" into a plain sequence: whoever gets the lock first rotates, and everyone after sees the updated rows. The reuse branch commits its revocation and then returns 401; it must not throw inside the transaction, or the revocation would roll back and the replay would have no effect. Narrate it as "lock the family, look at the token, then exactly one of five outcomes".

### 4.3 Accept an invite

```mermaid
sequenceDiagram
  autonumber
  participant App
  participant API as InviteService.accept
  participant PG as PostgreSQL

  App->>API: POST /invites/accept {code}
  API->>API: normalize code, hmac = HMAC-SHA256(pepper, code)
  API->>PG: BEGIN
  API->>PG: SELECT id, group_id FROM group_invites WHERE code_hash = hmac (no lock)
  alt not found
    API->>PG: ROLLBACK
    API-->>App: 404 INVITE_INVALID
  else found
    API->>PG: SELECT last_seq FROM group_sequences WHERE group_id = G FOR UPDATE (group lock)
    API->>PG: SELECT group archived? and member row for caller FOR UPDATE
    alt group archived
      API->>PG: ROLLBACK
      API-->>App: 404 INVITE_INVALID
    else caller already an active member
      API->>PG: ROLLBACK
      API-->>App: 409 ALREADY_MEMBER
    else
      API->>PG: UPDATE group_invites SET use_count + 1 WHERE active, unexpired, not exhausted RETURNING
      alt 0 rows (revoked, expired, exhausted since lookup)
        API->>PG: ROLLBACK
        API-->>App: 404 INVITE_INVALID
      else 1 row
        API->>PG: INSERT member (or reactivate: left_at = NULL, role = member, joined_at = now)
        API->>PG: UPDATE group_sequences SET last_seq + 1 RETURNING seq
        API->>PG: INSERT group_changes (member, create), INSERT outbox member.joined
        API->>PG: COMMIT
        API-->>App: 200 group
      end
    end
  end
```

**Caption.** The invite row is read without a lock only to learn which group to lock; the guarded `UPDATE` after the group lock is what actually enforces expiry, revocation and `max_uses`, so twenty simultaneous accepts of a five-use invite admit exactly five. Every "no" looks identical to the caller, so codes cannot be probed for state. Narrate it as "find the group, take the group lock, then spend a use".

### 4.4 Role change, remove, leave

Same skeleton as 4.3 without the invite step: take the group lock, `SELECT ... FROM group_members WHERE group_id = $1 AND left_at IS NULL ORDER BY user_id FOR UPDATE`, validate rules in memory (target is active, last-owner, balance), then write, allocate a sequence value only if something actually changed, insert the change row and outbox row, commit.

## 5. State machines

### 5.1 Refresh-token family

```mermaid
stateDiagram-v2
  [*] --> Live: register or login (family and first token created)
  Live --> Live: rotate (used token replaced by its successor)
  Live --> Revoked_logout: logout (JWT sid, by the owner)
  Live --> Revoked_logout_all: logout-all (by the owner)
  Live --> Revoked_reuse: reuse detected (by the system, on a replay)
  Live --> Revoked_expired: token expired or family older than 90 days (by the system, lazily on refresh)
  Revoked_logout --> [*]
  Revoked_logout_all --> [*]
  Revoked_reuse --> [*]
  Revoked_expired --> [*]
```

**Caption.** A family is either live or permanently revoked; there is no way back, and the database trigger refuses any attempt to change a revoked family. Each exit has exactly one trigger: the user (logout, logout-all) or the system (reuse, expiry). Narrate the illegal transitions out loud: "revoked never becomes live again, and a user can only revoke their own families".

Illegal transitions and enforcement: Revoked to anything (trigger `rtf_revocation_final`); revoking someone else's family (service checks `user_id` of the `sid` family against the authenticated user; logout-all is scoped by `user_id`); two live tokens in one family (partial unique index); a used token becoming unused (trigger `refresh_tokens_guard`).

Token states inside a live family: **Unused** (the one live token) to **Used** (rotated; kept 7 days for reuse detection) to **Purged** (by the cleanup script). A token past `expires_at` is treated as invalid regardless.

### 5.2 Membership

```mermaid
stateDiagram-v2
  [*] --> Active: create group (owner) or accept invite
  Active --> Active: role change (owner only, last-owner rule)
  Active --> Left: self-leave, or removed by an owner
  Left --> Active: accepts a new invite (role member, joined_at reset)
  Left --> [*]
```

**Caption.** A membership row is never deleted; leaving sets `left_at`, and rejoining reactivates the same row, so old ledger entries keep pointing at a valid member. Narrate it as "leave is a flag, not a delete, because history must still resolve". Who triggers: create and role change by owner; leave by the member; removal by an owner.

## 6. Algorithms

### 6.1 Refresh (the core algorithm)

```
refresh(presented, ctx):
  hash = sha256(presented)
  outcome = withTransaction(tx =>                                   # retries on 40P01 / 40001, at most 2 times
    t = repo.findTokenByHash(tx, hash)                              # no lock
    if t is null: return invalid(unknown)
    fam = repo.lockFamily(tx, t.familyId)                           # lock hierarchy level 0 for auth
    tok = repo.getToken(tx, t.id)                                   # re-read under the lock
    user = users.get(tx, fam.userId)
    if fam.revokedAt is not null or user.disabledAt is not null: return invalid(family_revoked | user_disabled)
    now = clock.now()
    if now >= tok.expiresAt or now >= fam.createdAt + FAMILY_MAX_AGE:
        repo.revokeFamily(tx, fam.id, 'expired', now)
        return invalid(expired)                                     # commit the revocation, then 401
    if tok.usedAt is null:
        return rotateFrom(tx, tok, fam, now, viaGrace=false)
    child = repo.findChild(tx, tok.id)
    if GRACE > 0 and now - tok.usedAt <= GRACE and child is not null
       and child.usedAt is null and child.expiresAt > now:
        return rotateFrom(tx, child, fam, now, viaGrace=true)       # exactly one retry is forgiven
    repo.revokeFamily(tx, fam.id, 'reuse_detected', now)
    outbox.append(tx, auth.refresh_reuse_detected {userId, familyId, presentedTokenId: tok.id}, ctx)
    return reuse_detected(...)
  )
  # the transaction has committed here; only now map the outcome to an HTTP error
  switch outcome.kind: rotated -> 200 | invalid -> 401 REFRESH_INVALID | reuse_detected -> 401 REFRESH_REUSED

rotateFrom(tx, x, fam, now, viaGrace):
  ok = repo.markUsed(tx, x.id, now)            # UPDATE ... WHERE used_at IS NULL; must precede the insert
  assert ok                                    # the partial unique index allows only one live token per family
  raw = randomBytes(32).base64url()
  expires = min(now + REFRESH_TTL, fam.createdAt + FAMILY_MAX_AGE)
  repo.insertToken(tx, {familyId: fam.id, tokenHash: sha256(raw), parentId: x.id, expiresAt: expires})
  repo.touchFamily(tx, fam.id, now)
  return rotated(userId = fam.userId, session = {raw, expires, familyId}, viaGrace)
```

Complexity: constant number of indexed lookups, O(1) rows touched. Edge cases: concurrent refresh with the same token (second sees `used_at` set and takes the grace path, so the chain stays linear); clock moving backwards (`now - usedAt` negative is treated as within grace, bounded by the single-child rule); grace disabled (`GRACE = 0`) makes every replay a reuse; family-expiry cap makes the successor expiry earlier than 30 days near the end of life.

### 6.2 Login throttling

```
key1 = "lf:ei:" + sha256(email) + ":" + ip        # limit 10 per hour
key2 = "lf:e:"  + sha256(email)                   # limit 100 per hour
before verifying: if GET key1 >= 10 or GET key2 >= 100: throw RATE_LIMITED(retryAfter = TTL)
on failure: INCR both, EXPIRE 3600 if new
on success: DEL key1
every Redis call is wrapped: on Redis error, log warn and continue (fail open)
```

Hashing the email keeps addresses out of Redis. O(1).

### 6.3 Invite code generation and normalization

```
generate(): bytes = randomBytes(8); take 60 bits; encode as 12 Crockford base32 chars (alphabet 0-9 A-Z minus I L O U)
format(code): ABCD-EFGH-JKMN
normalize(input): uppercase; remove spaces and hyphens; map O -> 0, I -> 1, L -> 1; must match ^[0-9A-HJKMNP-TV-Z]{12}$ else INVITE_INVALID
codeHash(code) = HMAC-SHA256(key = INVITE_CODE_PEPPER, data = normalize(code))      # 32 bytes, stored in group_invites.code_hash
```

Property tests: `normalize(format(c)) = c`; ambiguous characters map consistently; 10,000 generated codes are unique. Guess probability per attempt is 2^-60 times the number of live invites; with 10 requests per minute per IP this is not a realistic attack.

### 6.4 Last-owner and balance rules (inside the locked section)

```
changeRole(groupId, actor, targetUserId, newRole):
  lock group sequence row; members = SELECT active members ORDER BY user_id FOR UPDATE
  target = members.find(targetUserId) or throw NOT_FOUND
  if target.role == newRole: return target                          # no-op, no sequence allocated
  owners = members.filter(role == owner)
  if newRole == member and owners == [target]: throw LAST_OWNER
  UPDATE role; seq = allocate(); insert change row; outbox member.role_changed

removeMember(groupId, actor, targetUserId):
  authorize: actor is owner, or actor == target (self-leave); else FORBIDDEN_ROLE
  lock as above; target must be active (else NOT_FOUND)
  if target.role == owner and owners == [target]: throw LAST_OWNER
  balance = SELECT balance_minor FROM balances WHERE group_id AND user_id (absent = 0)
  if balance != 0: throw MEMBER_HAS_BALANCE
  UPDATE left_at = now; seq = allocate(); change row; outbox member.left
```

O(m) in members (tens). The balance check reads without its own lock because the group lock already serializes every group writer, including the Phase 2 expense writer.

### 6.5 Mobile single-flight refresh

See section 9.4.

## 7. Concurrency and transaction design

**Isolation:** READ COMMITTED everywhere. Correctness comes from explicit locks and guarded `UPDATE`s, not from SERIALIZABLE.

**Lock hierarchy (extends ADR-005; amended in this phase).** Always acquire in this order, never the reverse:

| Level | Lock | Used by |
|---|---|---|
| A (auth domain, never held together with B to E) | `refresh_token_families` row(s), ascending `id`, then token rows | refresh, logout, logout-all |
| B | idempotency insert `(user_id, key)` | money endpoints (Phase 2+) |
| C | `group_sequences` row (the group lock) | create group, every membership change, invite accept, archive (lock only, no increment), and every Phase 2+ writer |
| D | `group_members` rows, ascending `user_id` | role change, remove, leave, accept |
| E | `balances` rows, ascending `user_id` | Phase 2+ |
| F (leaf) | `group_invites` row via the guarded `UPDATE` | accept, revoke |

Invite revoke holds only level F and waits on nothing else; accept takes C, D, then F, so no cycle is possible.

**Transaction scripts (exact order of statements):**

- Register: hash password (outside tx); `BEGIN`; `INSERT users`; `INSERT family`; `INSERT refresh_token`; `INSERT outbox`; `COMMIT`.
- Login: as 4.1; transaction only after the password verifies.
- Refresh: 6.1. Logout: `lockFamily(sid)`; if it belongs to the user and is live, `revokeFamily(logout)`; commit. Logout-all: `lockLiveFamiliesForUser` (ordered); revoke each (`logout_all`); outbox `auth.logout_all`; commit.
- Create group: `INSERT groups` (trigger inserts the sequence row); `INSERT group_members (owner)`; `UPDATE group_sequences ... RETURNING` (seq 1); `INSERT group_changes (member, create)`; `INSERT outbox group.created` and `member.joined`; `COMMIT` (deferred `group_members_keep_owner` verifies here).
- Rename: `UPDATE groups SET name = $2 WHERE id = $1 AND archived_at IS NULL`; zero rows means `409 GROUP_ARCHIVED`. No explicit lock: a single guarded statement is atomic.
- Archive: lock the sequence row (no increment); `UPDATE groups SET archived_at = coalesce(archived_at, now())`; outbox `group.archived` only if it changed; commit. Taking the group lock makes archive wait for any in-flight group writer, so no write lands after the archive commits.
- Invite create/revoke: single statements, no group lock.
- Accept, role change, remove, leave: 4.3 and 6.4.

**Deadlock handling.** The ordering above prevents them by construction; `withTransaction` still retries `40P01` and `40001` up to twice with jitter as a defense, and logs a warning when it does (a retry in logs means a hierarchy violation to investigate).

**What the tests do to prove it:** (1) 20 users accept one `maxUses = 5` invite concurrently: exactly 5 become members, `use_count = 5`, 15 get `INVITE_INVALID`, zero SQLSTATE `40P01`. (2) Two owners demote each other concurrently, 50 repetitions: exactly one succeeds each time, the group always has an owner. (3) 10 parallel refreshes with the same token: no deadlock, every response is 200 or 401, at most one unused token exists in the family afterwards, and the chain is linear (each token has at most one child). (4) Owner removes a member while that member leaves: exactly one effect, one `member.left` outbox row. (5) Direct SQL attempts to leave a group ownerless, un-revoke a family, change `group.currency` and mutate a used token all fail with `23514`.

## 8. Error handling and logging

**New error codes** (added to `ERROR_CODES` in shared and to `overall-lld.md` section 3): `INVALID_CREDENTIALS` 401, `EMAIL_TAKEN` 409, `TOKEN_EXPIRED` 401, `REFRESH_INVALID` 401, `REFRESH_REUSED` 401, `LAST_OWNER` 409, `ALREADY_MEMBER` 409, `MEMBER_HAS_BALANCE` 409, `GROUP_ARCHIVED` 409, `INVITE_INVALID` 404, plus the existing `VALIDATION_FAILED`, `UNAUTHENTICATED`, `FORBIDDEN_ROLE`, `NOT_FOUND`, `PAYLOAD_TOO_LARGE`, `RATE_LIMITED`, `INTERNAL`, `DEPENDENCY_UNAVAILABLE`. Additional mappings in the error handler: malformed JSON gives `400 VALIDATION_FAILED`; wrong content type gives `415`-style `400`; body over 100 kb gives `413 PAYLOAD_TOO_LARGE`; PostgreSQL `23505` on `users_email_unique` gives `EMAIL_TAKEN`; `23514` from `group_members_keep_owner` gives `LAST_OWNER` (backstop) and any other `23514` gives `INTERNAL` plus an error log (the application should have prevented it).

**Logging.** One request-completion line per request: method, route pattern (never the raw URL with ids or codes in query), status, duration, `requestId`, `userId` when authenticated. Security warnings (`warn`): refresh reuse detected, grace used, rate limit hit, failed login (email hash only, never the email, ip included). Redaction paths: `req.headers.authorization`, `req.headers.cookie`, `req.body.password`, `req.body.refreshToken`, `req.body.code`, `res.body.accessToken`, `res.body.refreshToken`, and any `*.token*` key. **Never logged:** passwords, access or refresh tokens, token hashes, invite codes or their HMACs, the JWT or pepper secrets, request bodies. A test captures the log stream during register, login and refresh and fails if any secret value appears.

**Correlation.** `requestId` is copied into `outbox.payload.meta` so a log line, an outbox row and (from Phase 4) a Mongo audit document share one id.

**Configuration additions** (validated by `loadConfig`, added to `.env.example`): `PORT`, `JWT_ACCESS_SECRET` (min 32 chars), `ACCESS_TOKEN_TTL_SECONDS` (900), `REFRESH_TOKEN_TTL_DAYS` (30), `REFRESH_FAMILY_MAX_DAYS` (90), `REFRESH_GRACE_SECONDS` (10, 0 disables), `INVITE_CODE_PEPPER` (min 32 chars), `ARGON2_MEMORY_KIB` (19456), `ARGON2_TIME_COST` (2) (tests lower them; production startup refuses values below the OWASP minimum), `CORS_ORIGINS` (comma list, default empty), `TRUST_PROXY` (hop count, default 0), `LOG_LEVEL`.

## 9. Mobile design

### 9.1 Screen and component tree

```
App
 +-- QueryClientProvider (staleTime 30 s, no retry on 4xx)
      +-- AuthProvider (session state machine, section 9.3)
           +-- NavigationContainer
                +-- if session = Anonymous  : AuthStack
                |     +-- LoginScreen
                |     +-- RegisterScreen
                +-- if session = Authenticated : AppStack
                |     +-- GroupsListScreen      (query: ['groups'])
                |     +-- CreateGroupScreen     (mutation, then invalidate ['groups'])
                |     +-- JoinGroupScreen       (code entry; mutation accept invite)
                |     +-- GroupDetailScreen     (shell: header, members, invite)
                |     |     +-- MembersSection      (query: ['groups', id, 'members'])
                |     |     +-- InviteSection       (owner only; create invite, show code once, share)
                |     +-- SettingsScreen        (logout, logout-all)
                +-- if session = Booting : SplashScreen
```

### 9.2 State ownership

| State | Owner | Why |
|---|---|---|
| Groups, group detail, members | TanStack Query (server state) | cached, invalidated after mutations |
| Session (tokens, user) | `session` module (plain TypeScript singleton) exposed via `AuthProvider` | the API client needs it outside React |
| Refresh token and access token | Keychain/Keystore **one blob**, plus access token in memory | atomic update on rotation; never in AsyncStorage |
| Form fields, validation errors | local component state, validated with the **shared Zod schemas** | one source of truth for rules |
| Navigation | React Navigation, switching stacks from session state | |

Server state is not copied into local state. Offline queue and persistence arrive in Phase 5 (ADR-008, still to be confirmed); in Phase 1, a cold start with no network keeps the stored session and shows a retry screen rather than logging out.

### 9.3 Session state machine (client)

States: `Booting` (reading Keychain), `Anonymous`, `Authenticated`, `Refreshing`. Transitions: `Booting` to `Authenticated` if a stored session exists (access token may be expired; the first request will refresh), else to `Anonymous`; `Authenticated` to `Refreshing` on a 401 `TOKEN_EXPIRED` (or when `accessTokenExpiresAt` is within 60 s); `Refreshing` to `Authenticated` on success (**persist to Keychain before updating memory or retrying**); `Refreshing` to `Anonymous` only on `REFRESH_INVALID` or `REFRESH_REUSED`; `Refreshing` back to `Authenticated` unchanged on a network error or a 5xx; any state to `Anonymous` on logout or logout-all (clear Keychain first). The diagram is in the HLD, section 4.

### 9.4 Single-flight refresh interceptor

```mermaid
sequenceDiagram
  autonumber
  participant R1 as Request 1
  participant R2 as Request 2
  participant C as API client
  participant KC as Keychain
  participant S as Server

  R1->>C: GET /groups
  R2->>C: GET /groups/g1
  C->>S: R1 with access token
  C->>S: R2 with access token
  S-->>C: 401 TOKEN_EXPIRED (R1)
  C->>C: no refreshPromise yet, create one
  C->>S: POST /auth/refresh
  S-->>C: 401 TOKEN_EXPIRED (R2)
  C->>C: refreshPromise exists, await it (no second refresh)
  S-->>C: 200 new access + new refresh
  C->>KC: save new session (before anything else)
  C->>C: update memory, clear refreshPromise
  C->>S: retry R1 once with new token
  C->>S: retry R2 once with new token
  S-->>R1: 200
  S-->>R2: 200
```

**Caption.** However many requests fail at once, exactly one refresh call is made and all of them wait on the same promise; a second parallel refresh would present the same single-use token twice and look like theft. The new tokens are saved to the Keychain before the retries so an app kill mid-flight cannot lose the only valid refresh token. Narrate it as "one refresh, everyone waits, save first, then retry once".

Design rules for `apiClient`:

```ts
let refreshPromise: Promise<void> | null = null;
async function request(path, init, retried = false) {
  const res = await fetch(url, withAuth(init));
  const err = await parseError(res);                       // { status, code, ... } or null
  if (err?.code === 'TOKEN_EXPIRED' && !retried) {
    refreshPromise ??= doRefresh().finally(() => { refreshPromise = null; });
    await refreshPromise;                                  // throws SessionExpired or NetworkError
    return request(path, init, true);                      // retried exactly once
  }
  ...
}
async function doRefresh() {
  // REFRESH_INVALID or REFRESH_REUSED: clear Keychain + memory, emit onSessionExpired (navigate to Login)
  // network error, timeout or 5xx: keep tokens, throw NetworkError (UI shows a retry; user stays signed in)
  // success: await keychain.set(blob) THEN session.set(blob)
}
```

Other rules: requests have a 15 s timeout; `Authorization` is attached only to the API origin; the refresh call itself never triggers refresh (no recursion); logout calls the server best-effort and always clears local state; the base URL comes from a `config.ts` constant (`10.0.2.2:3000` for the Android emulator, LAN address for a physical device; cleartext is allowed only in the debug manifest). Honest limitation: if the app is killed after the server rotated but before the Keychain write completes, the next launch presents the old token; the grace window forgives it only if that happens within 10 s, otherwise the user logs in again.

### 9.5 Error mapping and UX

The client maps `error.code` to user text in one table (`INVALID_CREDENTIALS` shows "Email or password is incorrect", `EMAIL_TAKEN` offers a "Log in instead" link, `LAST_OWNER` explains "Promote someone else first", `INVITE_INVALID` shows "This code is invalid or expired", `RATE_LIMITED` shows the retry time). It never shows server `message` text for unknown codes. Buttons disable while a mutation is pending (the only protection against double-submit in Phase 1).

## 10. Test plan (design claim to test, one to one)

Unit tests use a fake clock and an in-memory `RefreshTokenRepository`; the **same contract suite** also runs against the PostgreSQL repository. Integration tests use Supertest against the real app, real PostgreSQL (a dedicated `splitledger_test` database, created and migrated once per run by Jest `globalSetup`; each test uses fresh unique data, so no truncation and tests can run in parallel) and real Redis (per-run key prefix). Testcontainers is not used: Docker Compose already provides the databases locally and CI uses service containers (decision D8).

| # | Design claim | Test name |
|---|---|---|
| 1 | Rotation marks the old token used and links the successor | `TokenService.rotate › issues a successor linked by parent_id and marks the presented token used` |
| 2 | Successor expiry never exceeds the family cap | `TokenService.rotate › caps successor expiry at family start + 90 days` |
| 3 | Unknown token creates nothing | `TokenService.rotate › unknown token is invalid and writes nothing` |
| 4 | Expired token revokes the family | `TokenService.rotate › expired token revokes the family with reason expired` |
| 5 | Replay outside grace revokes and audits | `TokenService.rotate › reuse outside the grace window revokes the family and emits one reuse event` |
| 6 | Reuse event holds a token id, not a value | `TokenService.rotate › reuse event payload contains the token id and never the token` |
| 7 | A revoked family does not re-emit events | `TokenService.rotate › presenting a token of a revoked family returns invalid and emits no event` |
| 8 | Lost-response retry is forgiven once | `TokenService.rotate › retry within grace rotates the live child exactly once` |
| 9 | A second replay after that is reuse | `TokenService.rotate › old token presented after its child was used is reuse` |
| 10 | Grace can be disabled | `TokenService.rotate › grace 0 treats every replay as reuse` |
| 11 | Disabled users cannot refresh | `TokenService.rotate › disabled user is invalid` |
| 12 | Access token shape | `TokenService.access › HS256 token carries sub, sid, iss, aud and a 15 minute exp` |
| 13 | Access token verification is strict | `TokenService.access › rejects alg none, wrong secret, wrong audience, tampered payload; expired maps to TOKEN_EXPIRED` |
| 14 | Fake and real repositories behave the same | `RefreshTokenRepository contract › (fake) and (postgres)` |
| 15 | Passwords hashed with argon2id | `PasswordService › produces an $argon2id$ hash with configured parameters` |
| 16 | needsRehash detects weaker parameters | `PasswordService › needsRehash is true for lower cost hashes` |
| 17 | Unknown email takes the same path as wrong password | `AuthService.login › unknown email burns a hash and returns the same error as a wrong password` |
| 18 | Throttle counts only failures | `AuthService.login › failure increments counters, success resets the pair counter` |
| 19 | Throttle fails open | `AuthService.login › Redis error does not block login` |
| 20 | Register is one atomic transaction | `POST /auth/register › creates user, family, token and outbox row together` |
| 21 | Failure rolls back everything | `POST /auth/register › injected outbox failure leaves no user, family or token` |
| 22 | Email uniqueness is case-insensitive | `POST /auth/register › Foo@x.com then foo@x.com gives 409 EMAIL_TAKEN` |
| 23 | No secrets at rest | `auth storage › password_hash is argon2id, token_hash is 32 bytes, no raw token or password in any table` |
| 24 | Login success and failure shapes | `POST /auth/login › 200 AuthResponse; 401 INVALID_CREDENTIALS identical for unknown and wrong` |
| 25 | Refresh rotates | `POST /auth/refresh › returns a new pair and the old token no longer works after grace` |
| 26 | Reuse revokes the family end to end | `POST /auth/refresh › replay returns REFRESH_REUSED, family revoked, outbox row written, successor also rejected` |
| 27 | Revocation survives the 401 | `POST /auth/refresh › reuse revocation is committed (visible from a new connection)` |
| 28 | Logout revokes by sid, idempotent | `POST /auth/logout › revokes the session family; second call is 204` |
| 29 | Logout-all revokes everything | `POST /auth/logout-all › revokes all live families and writes auth.logout_all` |
| 30 | Strict bodies | `every route › unknown body field is rejected with VALIDATION_FAILED` (table-driven over the route table) |
| 31 | Size and syntax limits | `body limits › 413 for over 100 kb, 400 for malformed JSON` |
| 32 | One error shape with request id | `errors › every non-2xx has code, message, requestId; X-Request-Id echoed or generated` |
| 33 | Security headers and CORS | `http hardening › helmet headers present; unknown Origin gets no CORS allowance` |
| 34 | No secrets in logs | `logging › register, login and refresh produce no log line containing the password, tokens or code` |
| 35 | Auth rate limit | `rate limit › 11th login in one minute returns 429 with Retry-After` |
| 36 | Per-email limit | `rate limit › 11th failed login for one email and IP returns 429 even with the right password` |
| 37 | Redis outage tolerated | `rate limit › with Redis down, login still works and the in-memory limiter still caps abuse` |
| 38 | Readiness | `GET /readyz › 200 degraded when Mongo is down, 503 when PostgreSQL is down` |
| 39 | Create group atomicity | `POST /groups › creates group, owner member, sequence row seq 1, change row, two outbox rows` |
| 40 | List shows only my groups | `GET /groups › excludes groups I left or never joined` |
| 41 | **No IDOR on any group route** | `group routes › non-member gets 404 on every route` (table-driven) |
| 42 | **No route can forget the middleware** | `route table › every registered path containing :groupId declares group authorization` (scans the app's registered routes) |
| 43 | Role enforcement | `group routes › member gets 403 FORBIDDEN_ROLE on every owner-only route` |
| 44 | Left members lose access immediately | `membership › after leave or removal the user gets 404 on the next request` |
| 45 | Archived is read-only | `archive › writes return 409 GROUP_ARCHIVED, reads succeed, self-leave succeeds` |
| 46 | Last owner rules | `membership › cannot demote, remove or leave as the last owner` |
| 47 | DB backstop for owners | `db invariants › direct SQL leaving a group ownerless fails on commit with 23514` |
| 48 | Balance rule | `membership › member with a non-zero balance cannot leave and cannot be removed` |
| 49 | Rejoin reactivates | `invites › a user who left can rejoin and keeps one membership row` |
| 50 | Invite code shown once, hashed | `invites › code returned once; table holds only a 32-byte HMAC; list never exposes codes` |
| 51 | Uniform invalid-invite response | `invites › unknown, expired, revoked, exhausted and archived-group codes return identical 404 bodies` |
| 52 | Already-member does not spend a use | `invites › ALREADY_MEMBER leaves use_count unchanged` |
| 53 | Code normalization | `inviteCode › property: normalize(format(c)) = c; ambiguous characters map consistently; codes are unique` |
| 54 | Race: invite use limit | `concurrency › 20 parallel accepts of a 5-use invite admit exactly 5, zero deadlocks` |
| 55 | Race: owners demote each other | `concurrency › two owners demoting each other 50 times never leaves a group ownerless` |
| 56 | Race: parallel refresh | `concurrency › 10 parallel refreshes with one token: no deadlock, linear chain, at most one unused token` |
| 57 | Race: remove vs leave | `concurrency › owner removes while member leaves: one effect, one member.left row` |
| 58 | Immutability triggers | `db invariants › revoked family stays revoked; used token stays used; group currency immutable; member rows undeletable` |
| 59 | Migration applies cleanly | `migrations › 0000 and 0001 apply to an empty database; drift check matches schema.ts` |
| 60 | Mobile single flight | `apiClient › N parallel 401s trigger exactly one refresh call and N single retries` |
| 61 | Retry once only | `apiClient › a second TOKEN_EXPIRED after refresh is returned as an error, not retried` |
| 62 | Network errors do not log out | `apiClient › refresh network failure keeps the session and surfaces NetworkError` |
| 63 | Server rejection logs out | `apiClient › REFRESH_INVALID and REFRESH_REUSED clear the Keychain and emit session expired` |
| 64 | Persist before retry | `apiClient › new tokens are written to the Keychain before the original request is retried` |
| 65 | Shared validation on device | `LoginScreen/RegisterScreen › use the shared Zod schemas; server error codes map to the right message` |

All tests run in CI against service containers; the coverage threshold on `packages/shared` still applies. Expected total: about 65 named tests (some are table-driven, so the executed count is higher).

## 11. Interview narrative (low level)

**Five-minute walkthrough.** "Refresh is the interesting algorithm. A request arrives with an opaque token. I hash it and look it up without a lock just to learn its family, then lock the family row, and only then re-read everything, because the lock is what makes the decision stable. There are five outcomes: unknown, family revoked, expired, normal rotation, and a used token. For a used token I check whether it was used less than ten seconds ago and its child is still unused; that means the client lost the response, so I rotate the child and the chain stays linear. Anything else is reuse: I revoke the family and write an audit outbox row, and I commit that before returning 401, because throwing inside the transaction would roll the revocation back and quietly defeat the whole mechanism. The partial unique index that allows one unused token per family forces me to mark the old token used before inserting the successor, and the same index would catch me if two requests ever raced past the lock. Group security is one function: `requireGroupMember` runs a single join on membership and the group's archived flag. No row means 404, wrong role means 403, archived plus write means 409. Membership writes all take the group's sequence row lock first, then member rows in user-id order, so they can't deadlock and they serialize with future expense writes. Invite codes are 60-bit Crockford base32, stored as an HMAC with a server pepper; accepting one takes the group lock and then does a guarded `UPDATE` that re-checks expiry, revocation and the use count, so twenty parallel accepts of a five-use invite admit exactly five."

**The five trickiest "how exactly does it work" questions.**

1. *Why lock the family row rather than the token row?* Two concurrent requests might present different tokens of the same family (an old one in grace, and its live child). Locking the token only would let them race; locking the family serializes all decisions about that session, and it is the same row that `logout` locks, so logout and refresh cannot interleave either.
2. *What stops the reuse revocation from being rolled back?* The service function returns a typed outcome instead of throwing; the transaction commits with the revocation and the outbox row, and only afterwards is the outcome mapped to a 401. A test reads the family from a second connection right after the 401.
3. *How does the ordering of `markUsed` then `insertToken` matter?* The partial unique index `(family_id) WHERE used_at IS NULL` is not deferrable; inserting the successor first would violate it. That index is also the safety net proving the "exactly one live token" invariant even if lock logic had a bug.
4. *How is the `maxUses` race closed?* By doing the check inside the `UPDATE`'s `WHERE` clause (`use_count < max_uses`) after taking the group lock, so the condition and the increment are one atomic statement and a second transaction sees the updated count.
5. *Why does the unknown-email path call `burn`?* Without it, unknown emails return in about 1 ms and known ones in about 50 ms, which enumerates accounts through timing even with identical error bodies.

**Bugs this design prevents.** Logging users out because a response was lost on a bad network; replayed refresh tokens silently succeeding because a revocation rolled back; two parallel refreshes presenting the same token because every 401 started its own refresh; IDOR by id guessing; groups left without an owner by a race; invite codes brute-forced from a leaked table; accounts probed through response timing; secrets leaking through logs; a forgotten authorization check on a new group route; invite use limits exceeded by concurrent accepts.

## 12. As built (Gate B, backend): differences from the design

| Difference | Why |
|---|---|
| `refresh_tokens.parent_id` foreign key is now `ON DELETE SET NULL`, and the guard trigger allows `parent_id` to become null only once the parent row is gone | **Design flaw found in Gate B.** Every used token has a child pointing at it, so the 7-day purge of section 2.2 always failed with `23503`. Covered by `refresh token purge` tests |
| `RefreshTokenRepository.lockFamily` returns `FamilyRow \| null` | Logout with an unknown `sid` must be a no-op without hiding real database errors behind a 204 |
| `withTransaction` checks that PostgreSQL answered `COMMIT` | If a statement error is swallowed inside the callback, PostgreSQL turns `COMMIT` into a silent `ROLLBACK`; that is now an error |
| `loadStoreConfig` next to `loadConfig` | The migrate, smoke and purge scripts need connection settings only, not the API's secrets |
| Group, member and invite routes share `routes/groups.ts`; `/me` lives in `routes/auth.ts`; `LoginThrottle` is its own service | Fewer, cohesive files; the route table and its guarantees are unchanged |
| Repositories are hand-written SQL through `pg`; Drizzle is the schema mirror and the migrator | The locking statements (`FOR UPDATE`, guarded `UPDATE`) stay visible in review |
| In-memory ceiling is 1200 requests per minute per IP | The design said only "generous" |

**Hardening pass (after the backend merged).** A full review with remote databases in mind found these; each has a test that failed first or was reproduced on the running server.

| Finding | Fix |
|---|---|
| The server closing an **idle** connection crashed the whole API process (`Pool` had no `error` listener). Hosted databases do this routinely | `createPool` listens, logs a warning and carries on. `withTransaction` also survives a connection lost mid-transaction and destroys it instead of returning it to the pool |
| Remote PostgreSQL connections were not encrypted; tables were open to Supabase's Data API | ADR-013, migration `0002` |
| An unreachable database gave 500, and could hang forever | 10 s connection timeout, then `503 DEPENDENCY_UNAVAILABLE` |
| NUL, control characters and lone surrogates in names, broken percent-encoding and corrupt compressed bodies gave 500 | `singleLineText` in shared; request errors map to `400 VALIDATION_FAILED` |
| Rate limits counted single IPv6 addresses, so one client could rotate through its own network and never be limited | `ipKey` counts the /56 network, for HTTP limits and failed logins |
| `INCR` then `EXPIRE` for failed logins was not atomic; a crash in between meant a permanent lockout. `Retry-After` was wrong when the per-email limit hit | One `MULTI` with `SET ... EX NX`; the wait comes from the counter that is full |

**zod 4 upgrade.** 118 inputs were run through the shared schemas with zod 3 and zod 4 and compared. Three behaviours changed, all accepted: string limits count code points instead of UTF-16 units (the same way PostgreSQL's `char_length` checks count), UUIDs must have a valid version and variant (ours come from `gen_random_uuid()`), and timestamps must include seconds (ours come from `toISOString()`).

**Known behaviour to remember for mobile.** Within the grace window one lost-response retry is forgiven. Three or more *simultaneous* refreshes with the same token are treated as reuse and sign the session out (test #56 shows exactly two succeed). That is why the client's single-flight interceptor (section 9.4) is required, not an optimization.

**Extra tests beyond section 10:** one user accepting the same invite twice at once; every membership writer blocks on the group lock before touching other rows (added after a mutation check showed that removing the lock went unnoticed); transaction runner retry limits; database failure during logout; token purge; production argon2 floor. Tests #60 to #65 are in `apps/mobile/test`.

**Mobile app: differences from section 9.**

| Difference | Why |
|---|---|
| No early refresh "60 s before expiry"; the app refreshes when the server says `TOKEN_EXPIRED` (or `UNAUTHENTICATED`) | A phone with a wrong clock would refresh on every request. The cost is one extra round trip every 15 minutes |
| A 401 that arrives after another request already refreshed only retries | The design would have refreshed again |
| A refresh without an answer is repeated once: the first attempt gives up after 8 s | That lands inside the server's 10 s grace window, so a lost response no longer signs the user out |
| Every sign-in and sign-out starts a new *epoch*; late answers and late refreshes from an older epoch are dropped | Signing out during a refresh would otherwise bring the session back, or a slow request of one user could act for the next |
| `VALIDATION_FAILED` on refresh also ends the session | A damaged stored token can never become valid |
| If the Keystore refuses a write twice, the session continues in memory | The server has already rotated; signing out now would be worse |
| "Sign out on all devices" fails visibly when the server cannot be reached; plain sign out always works | Claiming that other devices were signed out would be false |
| The query cache is emptied when the user changes | The next user must not see the previous user's groups |
| `localhost:3000` through `adb reverse` instead of `10.0.2.2` or a LAN address | One setting for emulators and phones |
| Not an npm workspace | ADR-014 |

`apps/api/test/integration/mobileClient.test.ts` runs the app's real API client against the real server, including parallel requests after expiry and a stolen token.
