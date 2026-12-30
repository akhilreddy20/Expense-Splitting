import type { AuthResponse, EventMeta, UserDto } from '@splitledger/shared';
import type { Tx, TxRunner } from '../db/postgres/tx';
import { sha256 } from '../lib/crypto';
import { AppError } from '../lib/errors';
import type { OutboxRepository } from '../repositories/OutboxRepository';
import type { UserRepository, UserRow } from '../repositories/UserRepository';
import type { LoginThrottle } from './LoginThrottle';
import type { PasswordService } from './PasswordService';
import type { IssuedSession, TokenService } from './TokenService';

export interface RequestContext {
  requestId: string;
  ip: string;
  userAgent: string | null;
}

const meta = (ctx: RequestContext): EventMeta => ({
  requestId: ctx.requestId,
  ip: ctx.ip,
  userAgent: ctx.userAgent,
});
const toDto = (u: UserRow): UserDto => ({ id: u.id, email: u.email, displayName: u.displayName });

export class AuthService {
  constructor(
    private readonly runTx: TxRunner,
    /** For single reads: one round trip instead of three (no BEGIN and COMMIT). */
    private readonly db: Tx,
    private readonly users: UserRepository,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
    private readonly outbox: OutboxRepository,
    private readonly throttle: LoginThrottle,
    private readonly onWarn: (msg: string, data: Record<string, unknown>) => void = () => undefined,
  ) {}

  private async respond(user: UserRow, session: IssuedSession): Promise<AuthResponse> {
    const access = await this.tokens.signAccess(user.id, session.familyId);
    return {
      user: toDto(user),
      accessToken: access.accessToken,
      accessTokenExpiresAt: access.accessTokenExpiresAt.toISOString(),
      refreshToken: session.refreshToken,
      refreshTokenExpiresAt: session.refreshTokenExpiresAt.toISOString(),
    };
  }

  async register(
    input: { email: string; password: string; displayName: string; deviceLabel?: string },
    ctx: RequestContext,
  ): Promise<AuthResponse> {
    const passwordHash = await this.passwords.hash(input.password); // CPU work, outside any transaction
    const { user, session } = await this.runTx(async (tx) => {
      const u = await this.users.insert(tx, {
        email: input.email,
        passwordHash,
        displayName: input.displayName,
      });
      const s = await this.tokens.startSession(tx, u.id, input.deviceLabel ?? null);
      await this.outbox.append(tx, {
        type: 'auth.registered',
        aggregateType: 'user',
        aggregateId: u.id,
        groupId: null,
        actorId: u.id,
        payload: { userId: u.id },
        meta: meta(ctx),
      });
      return { user: u, session: s };
    });
    return this.respond(user, session);
  }

  /** Logged, not written to the outbox: attackers must not get a free PostgreSQL write amplifier. */
  private async loginFailed(email: string, ctx: RequestContext): Promise<void> {
    await this.throttle.recordFailure(email, ctx.ip);
    const emailHash = sha256(email).toString('hex').slice(0, 16);
    this.onWarn('failed login', { emailHash, ip: ctx.ip, requestId: ctx.requestId });
  }

  async login(
    input: { email: string; password: string; deviceLabel?: string },
    ctx: RequestContext,
  ): Promise<AuthResponse> {
    await this.throttle.assertAllowed(input.email, ctx.ip);

    const found = await this.users.findByEmail(this.db, input.email);
    const invalid = new AppError('INVALID_CREDENTIALS', 'Email or password is incorrect.');
    if (!found || found.disabledAt) {
      await this.passwords.burn(input.password);
      await this.loginFailed(input.email, ctx);
      throw invalid;
    }
    if (!(await this.passwords.verify(found.passwordHash, input.password))) {
      await this.loginFailed(input.email, ctx);
      throw invalid;
    }

    const session = await this.runTx(async (tx) => {
      const s = await this.tokens.startSession(tx, found.id, input.deviceLabel ?? null);
      await this.outbox.append(tx, {
        type: 'auth.login',
        aggregateType: 'user',
        aggregateId: found.id,
        groupId: null,
        actorId: found.id,
        payload: { userId: found.id, familyId: s.familyId, deviceLabel: input.deviceLabel ?? null },
        meta: meta(ctx),
      });
      return s;
    });
    await this.throttle.recordSuccess(input.email, ctx.ip);

    if (this.passwords.needsRehash(found.passwordHash)) {
      const newHash = await this.passwords.hash(input.password);
      await this.runTx((tx) => this.users.updatePasswordHash(tx, found.id, newHash));
    }
    return this.respond(found, session);
  }

  async refresh(presented: string, ctx: RequestContext): Promise<AuthResponse> {
    const outcome = await this.tokens.rotate(presented, meta(ctx));
    if (outcome.kind === 'invalid')
      throw new AppError('REFRESH_INVALID', 'Session expired. Sign in again.');
    if (outcome.kind === 'reuse_detected') {
      throw new AppError(
        'REFRESH_REUSED',
        'This session was signed out for your security. Sign in again.',
      );
    }
    const user = await this.users.findById(this.db, outcome.userId);
    if (!user) throw new AppError('REFRESH_INVALID', 'Session expired. Sign in again.');
    return this.respond(user, outcome.session);
  }

  async logout(userId: string, sid: string): Promise<void> {
    await this.tokens.revokeSession(userId, sid);
  }

  async logoutAll(userId: string, ctx: RequestContext): Promise<void> {
    await this.runTx(async (tx) => {
      const revokedFamilies = await this.tokens.revokeAllFor(tx, userId);
      await this.outbox.append(tx, {
        type: 'auth.logout_all',
        aggregateType: 'user',
        aggregateId: userId,
        groupId: null,
        actorId: userId,
        payload: { userId, revokedFamilies },
        meta: meta(ctx),
      });
    });
  }

  async me(userId: string): Promise<UserDto> {
    const user = await this.users.findById(this.db, userId);
    if (!user || user.disabledAt) throw new AppError('UNAUTHENTICATED', 'Invalid access token.');
    return toDto(user);
  }
}
