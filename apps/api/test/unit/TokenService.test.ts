import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import type { Tx, TxRunner } from '../../src/db/postgres/tx';
import { AppError } from '../../src/lib/errors';
import { sha256 } from '../../src/lib/crypto';
import type { OutboxRepository } from '../../src/repositories/OutboxRepository';
import type { UserRepository, UserRow } from '../../src/repositories/UserRepository';
import { TokenService, type TokenConfig } from '../../src/services/TokenService';
import { FakeClock } from '../helpers/fakeClock';
import { FakeRefreshTokenRepository } from '../helpers/fakeRefreshRepo';

const META = { requestId: 'req-1', ip: '1.2.3.4', userAgent: 'jest' };
const DAY = 86_400_000;
const tx = {} as Tx;
const runTx: TxRunner = (fn) => fn(tx);

interface Rig {
  clock: FakeClock;
  repo: FakeRefreshTokenRepository;
  svc: TokenService;
  events: { type: string; payload: Record<string, unknown> }[];
  user: UserRow;
  start(): Promise<{ familyId: string; refreshToken: string }>;
}

function rig(over: Partial<TokenConfig> = {}): Rig {
  const clock = new FakeClock();
  const repo = new FakeRefreshTokenRepository(clock);
  const user: UserRow = {
    id: randomUUID(),
    email: 'a@b.co',
    passwordHash: 'x',
    displayName: 'A',
    disabledAt: null,
  };
  const users = { findById: async () => user } as unknown as UserRepository;
  const events: Rig['events'] = [];
  const outbox = {
    append: async (_t: Tx, e: { type: string; payload: Record<string, unknown> }) =>
      void events.push(e),
  } as unknown as OutboxRepository;
  const cfg: TokenConfig = {
    accessSecret: 'unit-test-access-secret-unit-test-0123',
    accessTtlSeconds: 900,
    refreshTtlDays: 30,
    familyMaxDays: 90,
    graceSeconds: 10,
    ...over,
  };
  const svc = new TokenService(cfg, repo, users, outbox, runTx, clock);
  return { clock, repo, svc, events, user, start: () => svc.startSession(tx, user.id, null) };
}

describe('TokenService.rotate', () => {
  it('issues a successor linked by parent_id and marks the presented token used', async () => {
    const r = rig();
    const s = await r.start();
    const out = await r.svc.rotate(s.refreshToken, META);
    expect(out.kind).toBe('rotated');
    const first = await r.repo.findTokenByHash(tx, sha256(s.refreshToken));
    const parent = await r.repo.getToken(tx, first!.id);
    expect(parent.usedAt).not.toBeNull();
    if (out.kind !== 'rotated') throw new Error('unreachable');
    const child = await r.repo.findTokenByHash(tx, sha256(out.session.refreshToken));
    expect((await r.repo.getToken(tx, child!.id)).parentId).toBe(parent.id);
  });

  it('caps successor expiry at family start + 90 days', async () => {
    const r = rig();
    const s = await r.start();
    const familyStart = r.clock.now().getTime();
    let token = s.refreshToken;
    let lastExpiry = 0;
    for (let i = 0; i < 3; i++) {
      r.clock.advance(29 * DAY); // refresh before each 30 day expiry: 29, 58, 87 days in
      const out = await r.svc.rotate(token, META);
      if (out.kind !== 'rotated') throw new Error('expected rotation');
      token = out.session.refreshToken;
      lastExpiry = out.session.refreshTokenExpiresAt.getTime();
    }
    expect(lastExpiry).toBe(familyStart + 90 * DAY); // 87 + 30 = 117 days would exceed the cap
  });

  it('unknown token is invalid and writes nothing', async () => {
    const r = rig();
    const out = await r.svc.rotate('nope'.repeat(10), META);
    expect(out).toEqual({ kind: 'invalid', reason: 'unknown' });
    expect(r.repo.tokens.size).toBe(0);
    expect(r.events).toHaveLength(0);
  });

  it('expired token revokes the family with reason expired', async () => {
    const r = rig();
    const s = await r.start();
    r.clock.advance(31 * DAY);
    expect(await r.svc.rotate(s.refreshToken, META)).toEqual({
      kind: 'invalid',
      reason: 'expired',
    });
    const fam = r.repo.families.get(s.familyId)!;
    expect(fam.revokedAt).not.toBeNull();
    expect(fam.reason).toBe('expired');
  });

  it('reuse outside the grace window revokes the family and emits one reuse event', async () => {
    const r = rig();
    const s = await r.start();
    await r.svc.rotate(s.refreshToken, META);
    r.clock.advance(11_000);
    const out = await r.svc.rotate(s.refreshToken, META);
    expect(out.kind).toBe('reuse_detected');
    expect(r.repo.families.get(s.familyId)!.reason).toBe('reuse_detected');
    expect(r.events.filter((e) => e.type === 'auth.refresh_reuse_detected')).toHaveLength(1);
  });

  it('reuse event payload contains the token id and never the token', async () => {
    const r = rig();
    const s = await r.start();
    await r.svc.rotate(s.refreshToken, META);
    r.clock.advance(11_000);
    await r.svc.rotate(s.refreshToken, META);
    const json = JSON.stringify(r.events[0]!.payload);
    expect(json).not.toContain(s.refreshToken);
    expect(r.events[0]!.payload.presentedTokenId).toEqual(expect.any(String));
  });

  it('presenting a token of a revoked family returns invalid and emits no event', async () => {
    const r = rig();
    const s = await r.start();
    await r.svc.rotate(s.refreshToken, META);
    r.clock.advance(11_000);
    await r.svc.rotate(s.refreshToken, META); // reuse, revokes
    r.events.length = 0;
    expect(await r.svc.rotate(s.refreshToken, META)).toEqual({
      kind: 'invalid',
      reason: 'family_revoked',
    });
    expect(r.events).toHaveLength(0);
  });

  it('retry within grace rotates the live child exactly once', async () => {
    const r = rig();
    const s = await r.start();
    const first = await r.svc.rotate(s.refreshToken, META);
    r.clock.advance(2_000);
    const retry = await r.svc.rotate(s.refreshToken, META);
    expect(retry.kind).toBe('rotated');
    if (retry.kind !== 'rotated' || first.kind !== 'rotated') throw new Error('unreachable');
    expect(retry.viaGrace).toBe(true);
    expect(retry.session.refreshToken).not.toBe(first.session.refreshToken);
    expect(r.events).toHaveLength(0);
    // chain stays linear: every token has at most one child
    const parents = [...r.repo.tokens.values()].map((t) => t.parentId).filter(Boolean);
    expect(new Set(parents).size).toBe(parents.length);
  });

  it('old token presented after its child was used is reuse', async () => {
    const r = rig();
    const s = await r.start();
    await r.svc.rotate(s.refreshToken, META);
    r.clock.advance(2_000);
    await r.svc.rotate(s.refreshToken, META); // grace: rotates the child
    r.clock.advance(1_000);
    expect((await r.svc.rotate(s.refreshToken, META)).kind).toBe('reuse_detected');
  });

  it('grace 0 treats every replay as reuse', async () => {
    const r = rig({ graceSeconds: 0 });
    const s = await r.start();
    await r.svc.rotate(s.refreshToken, META);
    expect((await r.svc.rotate(s.refreshToken, META)).kind).toBe('reuse_detected');
  });

  it('disabled user is invalid', async () => {
    const r = rig();
    const s = await r.start();
    r.user.disabledAt = new Date();
    expect(await r.svc.rotate(s.refreshToken, META)).toEqual({
      kind: 'invalid',
      reason: 'user_disabled',
    });
  });
});

describe('TokenService.access', () => {
  it('HS256 token carries sub, sid, iss, aud and a 15 minute exp', async () => {
    const r = rig();
    const { accessToken, accessTokenExpiresAt } = await r.svc.signAccess('user-1', 'sid-1');
    const [h, p] = accessToken.split('.');
    expect(JSON.parse(Buffer.from(h!, 'base64url').toString()).alg).toBe('HS256');
    const claims = JSON.parse(Buffer.from(p!, 'base64url').toString());
    expect(claims).toMatchObject({
      sub: 'user-1',
      sid: 'sid-1',
      iss: 'splitledger',
      aud: 'splitledger-api',
    });
    expect(claims.exp - claims.iat).toBe(900);
    expect(accessTokenExpiresAt.getTime()).toBe(claims.exp * 1000);
    expect(await r.svc.verifyAccess(accessToken)).toMatchObject({ userId: 'user-1', sid: 'sid-1' });
  });

  it('rejects alg none, wrong secret, wrong audience, tampered payload; expired maps to TOKEN_EXPIRED', async () => {
    const r = rig();
    const code = async (t: string) =>
      r.svc.verifyAccess(t).then(
        () => 'ok',
        (e: AppError) => e.code,
      );

    const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: 'u', sid: 's', iss: 'splitledger', aud: 'splitledger-api', exp: 9999999999 })).toString('base64url')}.`;
    expect(await code(none)).toBe('UNAUTHENTICATED');

    const wrongSecret = await new SignJWT({ sid: 's' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('u')
      .setIssuer('splitledger')
      .setAudience('splitledger-api')
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('x'.repeat(40)));
    expect(await code(wrongSecret)).toBe('UNAUTHENTICATED');

    const key = new TextEncoder().encode('unit-test-access-secret-unit-test-0123');
    const wrongAud = await new SignJWT({ sid: 's' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('u')
      .setIssuer('splitledger')
      .setAudience('other')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(key);
    expect(await code(wrongAud)).toBe('UNAUTHENTICATED');

    const good = (await r.svc.signAccess('user-1', 'sid-1')).accessToken;
    const [h, , s] = good.split('.');
    const forged = `${h}.${Buffer.from(JSON.stringify({ sub: 'admin', sid: 's', iss: 'splitledger', aud: 'splitledger-api', exp: 9999999999 })).toString('base64url')}.${s}`;
    expect(await code(forged)).toBe('UNAUTHENTICATED');
    expect(await code('garbage')).toBe('UNAUTHENTICATED');

    r.clock.advance(901_000 + 6_000); // past exp plus the 5 s tolerance
    expect(await code(good)).toBe('TOKEN_EXPIRED');
  });
});
