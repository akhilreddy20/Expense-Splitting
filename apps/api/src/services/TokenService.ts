import { SignJWT, errors as joseErrors, jwtVerify } from 'jose';
import type { Clock } from '../lib/clock';
import { AppError } from '../lib/errors';
import { newOpaqueToken, sha256 } from '../lib/crypto';
import type { EventMeta } from '@splitledger/shared';
import type { Tx, TxRunner } from '../db/postgres/tx';
import type {
  FamilyRow,
  IRefreshTokenRepository,
  TokenRow,
} from '../repositories/RefreshTokenRepository';
import type { OutboxRepository } from '../repositories/OutboxRepository';
import type { UserRepository } from '../repositories/UserRepository';

export interface TokenConfig {
  accessSecret: string;
  accessTtlSeconds: number;
  refreshTtlDays: number;
  familyMaxDays: number;
  graceSeconds: number;
}

export interface IssuedSession {
  familyId: string;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
}
export type RotationOutcome =
  | { kind: 'rotated'; userId: string; session: IssuedSession; viaGrace: boolean }
  | { kind: 'reuse_detected'; userId: string; familyId: string; presentedTokenId: string }
  | { kind: 'invalid'; reason: 'unknown' | 'expired' | 'family_revoked' | 'user_disabled' };

export interface SignedAccess {
  accessToken: string;
  accessTokenExpiresAt: Date;
}
export interface AccessClaims {
  userId: string;
  sid: string;
  expiresAt: Date;
}

const ISSUER = 'splitledger';
const AUDIENCE = 'splitledger-api';
const DAY_MS = 86_400_000;

export class TokenService {
  private readonly key: Uint8Array;

  constructor(
    private readonly cfg: TokenConfig,
    private readonly refreshRepo: IRefreshTokenRepository,
    private readonly users: UserRepository,
    private readonly outbox: OutboxRepository,
    private readonly runTx: TxRunner,
    private readonly clock: Clock,
    private readonly onWarn: (msg: string, data: Record<string, unknown>) => void = () => undefined,
  ) {
    this.key = new TextEncoder().encode(cfg.accessSecret);
  }

  // ---------------------------------------------------------------- access tokens (stateless, HS256)

  async signAccess(userId: string, sid: string): Promise<SignedAccess> {
    const now = this.clock.now();
    const exp = new Date(now.getTime() + this.cfg.accessTtlSeconds * 1000);
    const accessToken = await new SignJWT({ sid })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(Math.floor(now.getTime() / 1000))
      .setExpirationTime(Math.floor(exp.getTime() / 1000))
      .sign(this.key);
    return { accessToken, accessTokenExpiresAt: exp };
  }

  async verifyAccess(token: string): Promise<AccessClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: ['HS256'],
        issuer: ISSUER,
        audience: AUDIENCE,
        clockTolerance: 5,
        currentDate: this.clock.now(),
      });
      if (
        typeof payload.sub !== 'string' ||
        typeof payload.sid !== 'string' ||
        payload.exp === undefined
      ) {
        throw new AppError('UNAUTHENTICATED', 'Invalid access token.');
      }
      return { userId: payload.sub, sid: payload.sid, expiresAt: new Date(payload.exp * 1000) };
    } catch (err) {
      if (err instanceof AppError) throw err;
      if (err instanceof joseErrors.JWTExpired)
        throw new AppError('TOKEN_EXPIRED', 'Access token expired.');
      throw new AppError('UNAUTHENTICATED', 'Invalid access token.');
    }
  }

  // ---------------------------------------------------------------- refresh tokens (opaque, rotating)

  /** Starts a new session family inside the caller's transaction (register, login). */
  async startSession(tx: Tx, userId: string, deviceLabel: string | null): Promise<IssuedSession> {
    const now = this.clock.now();
    const family = await this.refreshRepo.createFamily(tx, { userId, deviceLabel });
    return this.issue(tx, {
      familyId: family.id,
      familyCreatedAt: family.createdAt,
      parentId: null,
      now,
    });
  }

  private async issue(
    tx: Tx,
    p: { familyId: string; familyCreatedAt: Date; parentId: string | null; now: Date },
  ): Promise<IssuedSession> {
    const raw = newOpaqueToken();
    const ttlEnd = p.now.getTime() + this.cfg.refreshTtlDays * DAY_MS;
    const capEnd = p.familyCreatedAt.getTime() + this.cfg.familyMaxDays * DAY_MS;
    const expiresAt = new Date(Math.min(ttlEnd, capEnd));
    await this.refreshRepo.insertToken(tx, {
      familyId: p.familyId,
      tokenHash: sha256(raw),
      parentId: p.parentId,
      expiresAt,
    });
    return { familyId: p.familyId, refreshToken: raw, refreshTokenExpiresAt: expiresAt };
  }

  /** docs/design/phase-1-lld.md section 6.1. The transaction commits before the outcome is mapped to HTTP. */
  async rotate(presented: string, meta: EventMeta): Promise<RotationOutcome> {
    const hash = sha256(presented);
    const outcome = await this.runTx<RotationOutcome>(async (tx) => {
      const found = await this.refreshRepo.findTokenByHash(tx, hash);
      if (!found) return { kind: 'invalid', reason: 'unknown' };

      const fam = await this.refreshRepo.lockFamily(tx, found.familyId);
      if (!fam) return { kind: 'invalid', reason: 'unknown' };
      const tok = await this.refreshRepo.getToken(tx, found.id);
      const user = await this.users.findById(tx, fam.userId);
      if (!user || user.disabledAt) return { kind: 'invalid', reason: 'user_disabled' };
      if (fam.revokedAt) return { kind: 'invalid', reason: 'family_revoked' };

      const now = this.clock.now();
      const familyEnd = fam.createdAt.getTime() + this.cfg.familyMaxDays * DAY_MS;
      if (now >= tok.expiresAt || now.getTime() >= familyEnd) {
        await this.refreshRepo.revokeFamily(tx, fam.id, 'expired', now);
        return { kind: 'invalid', reason: 'expired' };
      }

      if (tok.usedAt === null) return this.rotateFrom(tx, tok, fam, now, false);

      // Already used: one lost-response retry is forgiven if the live child has not been used yet.
      const child = await this.refreshRepo.findChild(tx, tok.id);
      const sinceUse = now.getTime() - tok.usedAt.getTime();
      if (
        this.cfg.graceSeconds > 0 &&
        sinceUse <= this.cfg.graceSeconds * 1000 &&
        child &&
        child.usedAt === null &&
        child.expiresAt > now
      ) {
        return this.rotateFrom(tx, child, fam, now, true);
      }

      await this.refreshRepo.revokeFamily(tx, fam.id, 'reuse_detected', now);
      await this.outbox.append(tx, {
        type: 'auth.refresh_reuse_detected',
        aggregateType: 'user',
        aggregateId: fam.userId,
        groupId: null,
        actorId: fam.userId,
        payload: { userId: fam.userId, familyId: fam.id, presentedTokenId: tok.id },
        meta,
      });
      return {
        kind: 'reuse_detected',
        userId: fam.userId,
        familyId: fam.id,
        presentedTokenId: tok.id,
      };
    });

    if (outcome.kind === 'reuse_detected') {
      this.onWarn('refresh token reuse detected, session family revoked', {
        userId: outcome.userId,
        familyId: outcome.familyId,
      });
    } else if (outcome.kind === 'rotated' && outcome.viaGrace) {
      this.onWarn('refresh retry forgiven inside grace window', { userId: outcome.userId });
    }
    return outcome;
  }

  private async rotateFrom(
    tx: Tx,
    from: TokenRow,
    fam: FamilyRow,
    now: Date,
    viaGrace: boolean,
  ): Promise<RotationOutcome> {
    // Must precede the insert: the partial unique index allows one live token per family.
    const ok = await this.refreshRepo.markUsed(tx, from.id, now);
    if (!ok) throw new Error('refresh token was already used inside a locked family');
    const session = await this.issue(tx, {
      familyId: fam.id,
      familyCreatedAt: fam.createdAt,
      parentId: from.id,
      now,
    });
    await this.refreshRepo.touchFamily(tx, fam.id, now);
    return { kind: 'rotated', userId: fam.userId, session, viaGrace };
  }

  /** Revokes the session family of the access token. Idempotent. */
  async revokeSession(userId: string, familyId: string): Promise<void> {
    await this.runTx(async (tx) => {
      const fam = await this.refreshRepo.lockFamily(tx, familyId);
      if (fam && fam.userId === userId && !fam.revokedAt) {
        await this.refreshRepo.revokeFamily(tx, familyId, 'logout', this.clock.now());
      }
    });
  }

  /** Revokes every live family of the user inside the caller's transaction; returns how many. */
  async revokeAllFor(tx: Tx, userId: string): Promise<number> {
    const ids = await this.refreshRepo.lockLiveFamiliesForUser(tx, userId);
    const now = this.clock.now();
    for (const id of ids) await this.refreshRepo.revokeFamily(tx, id, 'logout_all', now);
    return ids.length;
  }
}
