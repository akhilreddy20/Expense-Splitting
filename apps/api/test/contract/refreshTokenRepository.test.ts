import { randomBytes, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { createTxRunner, type Tx } from '../../src/db/postgres/tx';
import type { IRefreshTokenRepository } from '../../src/repositories/RefreshTokenRepository';
import { RefreshTokenRepository } from '../../src/repositories/RefreshTokenRepository';
import { FakeClock } from '../helpers/fakeClock';
import { FakeRefreshTokenRepository } from '../helpers/fakeRefreshRepo';
import { TEST_DATABASE_URL } from '../helpers/env';

/** The same behavioural suite runs against the in-memory fake and PostgreSQL: they must agree. */
interface Harness {
  repo: IRefreshTokenRepository;
  userId: string;
  run<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}

function suite(name: string, make: () => Promise<Harness>, teardown?: () => Promise<void>) {
  describe(`RefreshTokenRepository contract › ${name}`, () => {
    let h: Harness;
    beforeAll(async () => void (h = await make()));
    afterAll(async () => void (await teardown?.()));
    const hash = () => randomBytes(32);
    const exp = () => new Date(Date.now() + 86_400_000);

    it('creates a family and a token, and finds the token by hash', async () => {
      await h.run(async (tx) => {
        const f = await h.repo.createFamily(tx, { userId: h.userId, deviceLabel: 'phone' });
        const tokenHash = hash();
        const t = await h.repo.insertToken(tx, {
          familyId: f.id,
          tokenHash,
          parentId: null,
          expiresAt: exp(),
        });
        expect(await h.repo.findTokenByHash(tx, tokenHash)).toEqual({ id: t.id, familyId: f.id });
        expect(await h.repo.findTokenByHash(tx, hash())).toBeNull();
      });
    });

    it('markUsed succeeds once and then reports false', async () => {
      await h.run(async (tx) => {
        const f = await h.repo.createFamily(tx, { userId: h.userId, deviceLabel: null });
        const t = await h.repo.insertToken(tx, {
          familyId: f.id,
          tokenHash: hash(),
          parentId: null,
          expiresAt: exp(),
        });
        expect(await h.repo.markUsed(tx, t.id, new Date())).toBe(true);
        expect(await h.repo.markUsed(tx, t.id, new Date())).toBe(false);
      });
    });

    it('rejects a second live token in one family', async () => {
      const attempt = h.run(async (tx) => {
        const f = await h.repo.createFamily(tx, { userId: h.userId, deviceLabel: null });
        const a = await h.repo.insertToken(tx, {
          familyId: f.id,
          tokenHash: hash(),
          parentId: null,
          expiresAt: exp(),
        });
        await h.repo.insertToken(tx, {
          familyId: f.id,
          tokenHash: hash(),
          parentId: a.id,
          expiresAt: exp(),
        });
      });
      await expect(attempt).rejects.toMatchObject({ code: '23505' });
    });

    it('findChild returns the successor', async () => {
      await h.run(async (tx) => {
        const f = await h.repo.createFamily(tx, { userId: h.userId, deviceLabel: null });
        const a = await h.repo.insertToken(tx, {
          familyId: f.id,
          tokenHash: hash(),
          parentId: null,
          expiresAt: exp(),
        });
        await h.repo.markUsed(tx, a.id, new Date());
        const b = await h.repo.insertToken(tx, {
          familyId: f.id,
          tokenHash: hash(),
          parentId: a.id,
          expiresAt: exp(),
        });
        expect((await h.repo.findChild(tx, a.id))?.id).toBe(b.id);
        expect(await h.repo.findChild(tx, b.id)).toBeNull();
      });
    });

    it('revokeFamily is true once, false after, and the family reads as revoked', async () => {
      await h.run(async (tx) => {
        const f = await h.repo.createFamily(tx, { userId: h.userId, deviceLabel: null });
        expect(await h.repo.revokeFamily(tx, f.id, 'logout', new Date())).toBe(true);
        expect(await h.repo.revokeFamily(tx, f.id, 'reuse_detected', new Date())).toBe(false);
        expect((await h.repo.lockFamily(tx, f.id))?.revokedAt).toBeInstanceOf(Date);
        expect(await h.repo.lockFamily(tx, randomUUID())).toBeNull();
      });
    });

    it('lockLiveFamiliesForUser lists only live families of that user, ordered by id', async () => {
      await h.run(async (tx) => {
        const other = h.userId; // same user, so we compare live vs revoked
        const a = await h.repo.createFamily(tx, { userId: other, deviceLabel: null });
        const b = await h.repo.createFamily(tx, { userId: other, deviceLabel: null });
        await h.repo.revokeFamily(tx, b.id, 'logout', new Date());
        const live = await h.repo.lockLiveFamiliesForUser(tx, other);
        expect(live).toContain(a.id);
        expect(live).not.toContain(b.id);
        expect([...live].sort()).toEqual(live);
      });
    });
  });
}

suite('fake', async () => {
  const repo = new FakeRefreshTokenRepository(new FakeClock());
  return { repo, userId: randomUUID(), run: (fn) => fn({} as Tx) };
});

let pool: Pool;
suite(
  'postgres',
  async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL, max: 2 });
    const userId = randomUUID();
    await pool.query(
      `INSERT INTO users (id, email, password_hash, display_name) VALUES ($1, $2, 'h', 'C')`,
      [userId, `${userId}@x.com`],
    );
    return {
      repo: new RefreshTokenRepository(),
      userId,
      run: (fn) => createTxRunner(pool)(fn),
    };
  },
  async () => void (await pool.end()),
);
