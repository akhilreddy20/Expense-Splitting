# Phase 1 HLD: Auth and groups (PostgreSQL)

Status: **Gate A approved (`APPROVED: design Phase 1`), decisions D1 to D8 accepted as recommended. Gate B: backend implemented and tested, mobile app (section 9) not started.** Companion: [`phase-1-lld.md`](phase-1-lld.md). System context: [`overall-hld.md`](overall-hld.md), [`../architecture.md`](../architecture.md) flow 2a.

## 1. Purpose and scope

Phase 1 lets a person create an account, stay signed in safely on a phone, create groups, invite others with a code, and manage membership and roles. It also builds the **security spine** every later phase relies on: token handling, rate limiting, request validation, a uniform error shape, and one central place that decides "may this user touch this group".

**In scope.** Register, login, silent token refresh with rotation and reuse detection, logout, logout-all, `GET /me`. Group create/list/read/rename/archive. Members list, role change, remove, leave. Invites (create, list, revoke, accept). `helmet`, strict CORS, body limits, Zod on every route, rate limiting, `/healthz` and `/readyz`. Security-relevant events written to the outbox (nothing consumes them until Phase 4). Mobile: auth screens, Keychain token storage, an API client with a single-flight silent-refresh interceptor, groups list, create and join screens, a group detail shell.

**Out of scope (deliberately).** Expenses, balances, ledger writes (Phase 2+; the tables exist). Email verification and password reset (needs an email provider; see section 7 for the consequence). Social login. Session management UI ("your devices"). Deep-link invites (code entry only). Idempotency keys (money endpoints only, Phase 5). Offline queue (Phase 5). Any MongoDB or FCM work. A background job that purges old refresh tokens runs as a CLI script, not a scheduled worker, until Phase 4.

## 2. Requirements

**Functional.** The phase scope above; exact endpoints in the LLD section 3.

**Non-functional (with the assumed numbers).**

| Quality | Target |
|---|---|
| Login latency | p95 under 400 ms (argon2id verify dominates, about 50 ms CPU) |
| Refresh latency | p95 under 100 ms (one short transaction) |
| Group read/write latency | p95 under 100 ms |
| Authorization cost | exactly one indexed primary-key lookup per group request |
| Availability | login and refresh depend only on PostgreSQL; Redis down must not block them |
| Consistency | every auth and membership change commits atomically with its outbox row |
| Security | no IDOR, no token leakage in logs, brute-force and replay resistance (section 7) |

**Capacity assumptions** (extends the system numbers: 100k users, 30k DAU).

| Quantity | Calculation | Result |
|---|---|---|
| Refreshes | about 6 per DAU per day (access token lives 15 min, app opened several times) | 180k/day, about 2/s average, about 20/s peak |
| Logins and registers | new devices and re-logins, about 2% of DAU plus signups | under 1k/day; an attacker is bounded by rate limits, not by organic load |
| argon2id cost | about 50 ms CPU and 19 MiB RAM per hash | one core handles about 20 logins/s; far above organic need |
| `refresh_tokens` rows | 180k rotations/day, used tokens kept 7 days, plus one live token per session (about 130k) | about 1.4M rows, about 300 MB with indexes |
| Group operations | creates about 1k/day, invite accepts about 3k/day, lists about 2/s | negligible |
| Membership checks | one PK lookup per group request, peak about 240/s | about 0.2 ms each; no cache needed |

## 3. Context and component diagram

```mermaid
flowchart LR
  subgraph Mobile["Mobile app (new in Phase 1)"]
    SCR["Auth + Groups screens"]
    API_C["API client\n(single-flight refresh interceptor)"]
    KC["Keychain/Keystore\nsession blob"]
    TQ["TanStack Query\n(groups, members)"]
  end

  subgraph API["API (new in Phase 1)"]
    MW["Middleware chain:\nrequestId, helmet, cors, body limit,\nIP rate limit, authenticate,\nvalidate, group authorize"]
    AUTH["AuthService + TokenService\n+ PasswordService"]
    GRP["GroupService + MembershipService\n+ InviteService"]
  end

  PG[("PostgreSQL\nusers, families, tokens,\ngroups, members, invites,\ngroup_sequences, group_changes,\nOUTBOX")]
  RD[("Redis\nrate-limit counters")]
  OB["outbox rows\n(consumed from Phase 4)"]

  SCR --> TQ --> API_C
  API_C <--> KC
  API_C -->|"HTTPS JSON, Bearer access JWT"| MW
  MW --> AUTH
  MW --> GRP
  MW -->|"counters"| RD
  AUTH -->|"one tx: business rows + outbox row"| PG
  GRP -->|"one tx: business rows + outbox row"| PG
  PG --- OB
```

**Caption.** The phone talks only to the API; every request passes one middleware chain, then reaches an auth or group service that does its work in a single PostgreSQL transaction together with an outbox row. Redis is used only for rate-limit counters, so an auth outage never depends on it. Narrate it as "one door (the middleware chain), one database transaction per action, and the outbox row is the audit trail Phase 4 will project".

Changes to existing components: new migration `0001_auth_groups.sql`; new Zod schemas, error codes and four event types in `packages/shared`; new env vars (`JWT_ACCESS_SECRET`, `INVITE_CODE_PEPPER`, TTLs, CORS, proxy hops); the React Native app is generated in this phase.

## 4. Data flow

**Authentication architecture in one paragraph.** Two credentials. The **access token** is a short-lived (15 min) signed JWT carrying only `sub` (user id) and `sid` (session id = refresh-token family id). It is verified with the server secret and **no database read**. The **refresh token** is an opaque 256-bit random string, valid 30 days, **single-use**, stored only as a SHA-256 hash. Each use rotates it to a successor in the same family (a family is one login on one device). The client keeps both in the Keychain/Keystore, the access token also in memory.

| Flow | Path | Authoritative store | Transaction boundary |
|---|---|---|---|
| Register | validate, argon2id hash (outside tx), then tx: insert user, family, token, outbox `auth.registered` | PostgreSQL | one tx |
| Login | per-IP and per-email limits, verify password, then tx: family, token, outbox `auth.login` | PostgreSQL | one tx |
| Refresh | tx: lock family row, rotate or detect reuse | PostgreSQL | one tx; **reuse revocation commits even though the request returns 401** |
| Logout / logout-all | tx: revoke family (by `sid`) or all of the user's families, outbox | PostgreSQL | one tx |
| Group request | JWT verify (no DB), then membership lookup (one PK read) | PostgreSQL | read only |
| Create group | tx: group (trigger creates its sequence row), owner membership, change row, 2 outbox rows | PostgreSQL | one tx |
| Membership change (join, role, remove, leave) | tx: take the group lock, lock member rows, validate rules, write, allocate sequence, change row, outbox | PostgreSQL | one tx |
| Accept invite | tx: find invite, take the group lock, guarded invite update, member insert/reactivate, change row, outbox | PostgreSQL | one tx |

**Consistency model.** Everything is strongly consistent inside PostgreSQL. The only eventual piece is future consumption of outbox rows (Phase 4). **Phase 1 never writes MongoDB**, so the "no dual write" rule holds trivially.

**Token lifecycle (client view).**

```mermaid
stateDiagram-v2
  [*] --> Anonymous
  Anonymous --> Authenticated: register or login success
  Authenticated --> AccessExpired: access token reaches exp (or 401 TOKEN_EXPIRED)
  AccessExpired --> Refreshing: first caller starts single refresh
  Refreshing --> Authenticated: new access and refresh stored in Keychain first
  Refreshing --> Authenticated: network error, keep session and retry later
  Refreshing --> Anonymous: REFRESH_INVALID or REFRESH_REUSED, tokens cleared
  Authenticated --> Anonymous: logout or logout-all
  Anonymous --> [*]
```

**Caption.** The user is signed in as long as the refresh token keeps rotating; the access token is just a 15-minute pass derived from it. Only an explicit server rejection of the refresh token signs the user out; a flaky network never does. Narrate the two exits from `Refreshing`: "server says no means log out, network says nothing means stay and retry".

## 5. Key design decisions and alternatives

| Decision | Alternatives considered | Why this one | ADR |
|---|---|---|---|
| Access JWT (HS256, 15 min) plus opaque rotating refresh token | session cookies; JWT refresh tokens; one long JWT | native app, no cookies; opaque refresh can be hashed and revoked in the DB; HS256 is enough because only this API verifies tokens | ADR-011 |
| Rotation with reuse detection and a **10 s grace window** | strict single-use (log out on any replay); no rotation | strict mode logs honest users out when a response is lost; grace allows exactly one retry, then replay still revokes the family | ADR-011 |
| Stateless access tokens (no per-request session lookup) | check family liveness on every request | zero DB cost on the hot path; cost is that a revoked session's access token works up to 15 min | ADR-011 |
| argon2id (m=19 MiB, t=2, p=1) | bcrypt; scrypt | OWASP-recommended memory-hard default; `needsRehash` allows raising cost later | ADR-011 |
| Authorization = one PostgreSQL membership lookup per request; **404** for non-members | cache in Redis; JWT-embedded group list; 403 | always current (removal is instant), no invalidation bugs; 404 hides which group ids exist | ADR-012 |
| "A group always has at least one active owner" enforced by a **deferred constraint trigger** | application check only | same philosophy as ADR-006: the database refuses the bad state even if code is wrong | ADR-012 |
| Invite codes: 60-bit random, stored as **HMAC-SHA256 with a server pepper**, expiring, use-limited, owner-created | plain SHA-256; magic links; email invites | a leaked table cannot be brute-forced offline without the pepper | ADR-012 |
| Group writers serialize on the `group_sequences` row (extends ADR-005 to member rows) | per-row optimistic checks | simple, deadlock-free by ordering, reuses the sequence lock the feed already needs | ADR-005 (amended) |

## 6. Failure modes and recovery

| What fails | Behavior | Recovery |
|---|---|---|
| API crashes mid-register | transaction rolls back; no partial user | client retries; if the first attempt actually committed the retry gets `EMAIL_TAKEN`, and the app then offers "log in instead" |
| API crashes after refresh commit, before response | client still holds the old token | grace window lets one retry succeed (section 5); outside the window the family is revoked and the user logs in again |
| Same refresh token sent twice concurrently | family row lock serializes them; both end in a linear chain (second takes the grace path) | none needed; test asserts at most one live token |
| Replayed (stolen) refresh token after grace | family revoked, `auth.refresh_reuse_detected` outbox row, 401 `REFRESH_REUSED` | both attacker and victim must log in; audit event kept |
| Redis down | auth routes keep working (per-instance in-memory limiter still bounds abuse); per-email limiter fails open with a warning log | restart Redis |
| PostgreSQL down | `503 DEPENDENCY_UNAVAILABLE`; `/readyz` fails | failover or restore |
| Slow or lost network (mobile) | refresh network errors never clear tokens; requests retry on next user action | automatic |
| Double-tap on create group | two groups created (create is not idempotent in Phase 1) | the button disables while pending; idempotency for money endpoints arrives in Phase 5 |
| Duplicate invite accept (double tap) | second call gets `ALREADY_MEMBER`; the use count is consumed once | none |
| Poison message | not applicable: nothing consumes outbox rows until Phase 4 | outbox rows accumulate (about 1 per auth/group event); the partial index keeps that cheap; Phase 4's relay drains the backlog in order |
| Two owners demote each other at once | group lock serializes them; second sees one owner and gets `LAST_OWNER`; the DB trigger is the backstop | none |

## 7. Security and trust boundaries

```mermaid
flowchart LR
  subgraph Untrusted["UNTRUSTED"]
    APP["Mobile app and anything on the network"]
    ATK["Attacker: stolen token, brute force,\nguessing ids and invite codes"]
  end
  subgraph Boundary["Trust boundary: the middleware chain"]
    RL["rate limit"] --> AU["authenticate JWT"] --> VA["Zod validate"] --> AZ["membership authorize"]
  end
  subgraph Trusted["TRUSTED (authoritative)"]
    SVC["services"]
    PGT[("PostgreSQL\n+ constraints/triggers")]
  end
  APP --> RL
  ATK --> RL
  AZ --> SVC --> PGT
```

**Caption.** Everything from the phone is untrusted input until it has passed rate limiting, token verification, schema validation and the membership check, in that order. PostgreSQL is the second line of defense: even if service code is wrong, constraints and triggers still reject impossible states. When narrating, say "four gates in front, the database behind".

**Threat model.**

| Threat | Mitigation | Residual risk (honest) |
|---|---|---|
| **Access token theft** | 15-minute life, carries no group data, HTTPS only, never logged, stored in memory plus Keychain | a stolen token works until expiry; no per-request revocation |
| **Refresh token theft / replay** | single-use rotation, SHA-256 at rest, family revocation on reuse plus audit event, Keychain storage | an attacker who replays within the 10 s grace window can win a race once; the victim's next call then triggers revocation of both |
| **Brute force and credential stuffing** | argon2id; limits of 10 requests/min/IP on auth routes; failed-login counters per (email, IP) at 10/hour and per email at 100/hour; identical error and a dummy hash for unknown emails | the per-email cap lets a botnet delay a victim's logins; no CAPTCHA or breach-password check |
| **IDOR** (guessing group, member or invite ids) | central `requireGroupMember` middleware on every `/groups/:groupId/**` route; non-members get **404**; invite ids are checked against the group in the URL; other members' emails are never returned | none known; a route-table meta-test fails if a group route lacks the middleware |
| **Invite abuse** | owner-only creation; 60-bit code; HMAC-hashed at rest; default 7-day expiry, max 20 uses; revocable; accept is rate limited; every invalid reason returns the same 404 | a leaked code works until expiry or revocation |
| **Privilege escalation** | role changes owner-only; target must be an active member; last-owner rule in service and DB | none known |
| **Mass assignment** | request bodies are Zod `.strict()`; unknown fields are rejected | none |
| **Account squatting / enumeration** | login never reveals which part was wrong | **register returns `EMAIL_TAKEN`** (reveals existence) and there is **no email verification**, so someone can register an address they do not own. No data leak results (invites are by code, not email), but it is a real limitation to state in interviews |
| **JWT algorithm confusion** | verifier pins `HS256`, issuer and audience | none |
| **Log leakage** | pino redaction plus a test that a login request never logs the password or tokens | developer discipline |
| **SQL injection** | parameterized queries only | none |
| **CSRF / XSS** | not applicable: bearer tokens in a header, no cookies, no HTML | none |

## 8. Scaling path

| Scale | What breaks first | Change |
|---|---|---|
| 10x (about 20 refreshes/s average) | `refresh_tokens` write volume and table size | PgBouncer; partition the table by month so purge is `DROP PARTITION`; keep used tokens 7 days |
| 10x logins | argon2 CPU on API nodes | scale API horizontally; consider a dedicated auth service pool |
| 100x | single-primary write load for refresh; membership lookups on the same primary | read replica for membership lookups with a short-TTL Redis cache plus invalidation on removal (accepting a few seconds of staleness is a policy decision); shard auth tables by user id |
| Any | JWT secret rotation | add a `kid` header and accept two secrets during rollover (cheap to add; not built in Phase 1) |

## 9. Interview narrative

**Two-minute version.** "Auth uses a short-lived access JWT and an opaque rotating refresh token. The access token is verified with no database hit, so requests stay fast. The refresh token is single-use and stored only as a hash; each use rotates it inside a transaction that locks the session's family row. If an old token ever shows up again outside a ten-second grace window, I assume theft, revoke the whole family, and write an audit event. Group access is decided by one membership lookup in PostgreSQL on every request, returning 404 to non-members so ids can't be probed, and the database itself guarantees every group keeps at least one owner. Invites are random 60-bit codes, stored as an HMAC so a leaked table is useless, with expiry and use limits. Every change commits together with an outbox row, so the audit trail is free later. On the phone, one in-flight refresh serves all parallel 401s, and only an explicit rejection signs the user out, never a network error."

**Whiteboard version (under 5 minutes).**

```mermaid
flowchart LR
  P["Phone\nKeychain: refresh + access"] -->|"Bearer JWT 15m"| A["API"]
  A -->|"expired?"| R["POST /auth/refresh"]
  R -->|"lock family, rotate token"| D[("Postgres\nfamilies, tokens (hashed)")]
  A -->|"group route"| M["membership\nlookup"] --> D
  R -.->|"old token replayed"| X["revoke family\n+ audit outbox row"]
```

**Caption.** Draw the phone and API first and say "short-lived token for speed". Then add the refresh path and its lock on the family row, and say "single-use, hashed, rotated". Finish with the dotted replay arrow and say "reuse means theft, so kill the family".

**The 5 questions an interviewer is most likely to ask.**

1. *Why an opaque refresh token instead of a JWT refresh token?* Because I need to revoke and rotate it. An opaque random value can be stored hashed, looked up by hash, marked used and chained to its successor; a JWT would need a deny-list that recreates the same table anyway, and it would leak claims. The access token is a JWT precisely because it needs no lookup.
2. *Your access tokens are stateless, so how does logout work?* Logout revokes the refresh family, so no new access tokens can be minted; the existing one works until it expires (at most 15 minutes). I chose that over a per-request session check to keep the hot path free of database reads. For sensitive operations I could add a family-liveness check; membership lookups already hit PostgreSQL, so adding it there is nearly free, and I would do so if the risk profile demanded it.
3. *What is the grace window and isn't it a hole?* If the server rotates but the response is lost, the honest client retries with the old token and looks like an attacker. The grace window (10 s, only if the successor is still unused) lets exactly one retry mint the next token. If anyone else presents the old token afterwards, the successor has already been used, so it counts as reuse and the family is revoked. The cost is a ten-second race window for an attacker holding a just-used token; the benefit is not logging out users on flaky mobile networks.
4. *Why 404 instead of 403 for non-members?* A 403 confirms the group exists. With 404, a non-member cannot distinguish "no such group" from "not yours", which blocks id probing. Members who lack a role (non-owner doing owner things) get 403 because they already know the group exists.
5. *How do you stop two owners from demoting each other simultaneously and orphaning the group?* Membership changes take the group's sequence row lock first, so they serialize. The second one sees only one active owner and gets `LAST_OWNER`. As a backstop a deferred constraint trigger refuses to commit any state with no active owner, and a test hits it directly with SQL.

## 10. Decisions (hard rule 10), confirmed at the Gate A approval

Each choice below was proposed as a recommended default and accepted at the gate ("approved all"). They are fixed inputs to Gate B.

| # | Decision | Recommended (designed) | Alternative | Consequence of switching |
|---|---|---|---|---|
| D1 | Lost-response tolerance on refresh | **10 s grace window**, one retry forgiven | strict single-use (any replay logs out) | simpler code and tests, more surprise logouts on flaky networks |
| D2 | Access-token revocation | **stateless**; a revoked session's access token lives up to 15 min | check family liveness on every request | one extra indexed read per request; immediate revocation |
| D3 | Leaving or being removed with a non-zero balance | **blocked** (`MEMBER_HAS_BALANCE`) | allowed (ghost debt stays in the ledger) | Phase 2 settle-up flow must clear balances before departure, which is the correct accounting behavior |
| D4 | Who can create invites, and how | **owners only, code entry only** | any member; deep links | member invites widen the abuse surface; deep links need a domain and app-link setup |
| D5 | Email verification and password reset | **deferred** (no email provider); register reveals `EMAIL_TAKEN` | add a provider now | two more endpoints, one provider integration, and a token table |
| D6 | Middleware order | **authenticate, then validate, then authorize** (differs from the order the brief listed) | rate limit, validate, authenticate, authorize | anonymous traffic could exercise validators; no functional gain |
| D7 | Supported currencies | **INR, USD, EUR, GBP, AED, SGD, AUD, CAD** (all have 2 minor-unit digits, so "paise" math is uniform) | any ISO code | JPY (0 digits) or KWD (3 digits) would need a per-currency exponent in every money path |
| D8 | Integration-test database | **Docker Compose / CI service container, dedicated test database** | Testcontainers | one more dependency and slower startup on Windows |

ADR-008 (SQLite offline queue) stays *Proposed*; Phase 1 does not touch it, but it needs your answer before the Phase 5 design.
