import { RefreshTokenRepository } from '../../src/repositories/RefreshTokenRepository';
import { createTestApp, registerUser, type TestApp } from '../helpers/testApp';

const META = { requestId: 'purge', ip: '127.0.0.1', userAgent: null };
let t: TestApp;
beforeAll(async () => {
  t = await createTestApp();
});
afterAll(() => t.close());

describe('refresh token purge', () => {
  it('deletes tokens used over 7 days ago, keeps recent ones, and the live session still refreshes', async () => {
    const u = await registerUser(t);
    const s1 = await t.container.auth.refresh(u.refreshToken, META);
    const s2 = await t.container.auth.refresh(s1.refreshToken, META);
    const rows = async () =>
      (
        await t.pool.query(
          `SELECT rt.id, rt.parent_id, rt.used_at FROM refresh_tokens rt JOIN refresh_token_families f ON f.id = rt.family_id
           WHERE f.user_id = $1 ORDER BY rt.issued_at`,
          [u.id],
        )
      ).rows;
    const before = await rows();
    expect(before).toHaveLength(3);

    // "8 days from now": both used tokens are past retention, the live one is not
    const now = new Date(Date.now() + 8 * 86_400_000);
    await t.container.runTx((tx) => new RefreshTokenRepository().purge(tx, now));
    const after = await rows();
    expect(after.map((r) => r.id)).toEqual([before[2].id]);
    expect(after[0].parent_id).toBeNull();
    expect((await t.container.auth.refresh(s2.refreshToken, META)).user.id).toBe(u.id);
  });

  it('parent_id still cannot be cleared by hand while the parent exists', async () => {
    const u = await registerUser(t);
    await t.container.auth.refresh(u.refreshToken, META);
    await expect(
      t.pool.query(
        `UPDATE refresh_tokens SET parent_id = NULL WHERE parent_id IS NOT NULL AND family_id IN (SELECT id FROM refresh_token_families WHERE user_id = $1)`,
        [u.id],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
