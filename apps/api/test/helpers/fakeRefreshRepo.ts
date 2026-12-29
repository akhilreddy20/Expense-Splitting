import { randomUUID } from 'node:crypto';
import type { Tx } from '../../src/db/postgres/tx';
import type {
  FamilyRow,
  IRefreshTokenRepository,
  RevokeReason,
  TokenRow,
} from '../../src/repositories/RefreshTokenRepository';
import type { Clock } from '../../src/lib/clock';

interface Fam extends FamilyRow {
  reason: RevokeReason | null;
  lastUsedAt: Date;
}
interface Tok extends TokenRow {
  hash: string;
}

const toRow = (t: Tok): TokenRow => ({
  id: t.id,
  familyId: t.familyId,
  parentId: t.parentId,
  expiresAt: t.expiresAt,
  usedAt: t.usedAt,
});

/** In-memory twin of the PostgreSQL repository. The contract suite proves both behave the same. */
export class FakeRefreshTokenRepository implements IRefreshTokenRepository {
  families = new Map<string, Fam>();
  tokens = new Map<string, Tok>();
  constructor(private readonly clock: Clock) {}

  async createFamily(_tx: Tx, p: { userId: string; deviceLabel: string | null }) {
    const f: Fam = {
      id: randomUUID(),
      userId: p.userId,
      createdAt: this.clock.now(),
      revokedAt: null,
      reason: null,
      lastUsedAt: this.clock.now(),
    };
    this.families.set(f.id, f);
    return { id: f.id, createdAt: f.createdAt };
  }
  async insertToken(
    _tx: Tx,
    p: { familyId: string; tokenHash: Buffer; parentId: string | null; expiresAt: Date },
  ) {
    const live = [...this.tokens.values()].filter(
      (t) => t.familyId === p.familyId && t.usedAt === null,
    );
    if (live.length) throw Object.assign(new Error('one live token per family'), { code: '23505' });
    if (p.parentId && [...this.tokens.values()].some((t) => t.parentId === p.parentId)) {
      throw Object.assign(new Error('one child per token'), { code: '23505' });
    }
    const t: Tok = {
      id: randomUUID(),
      familyId: p.familyId,
      parentId: p.parentId,
      expiresAt: p.expiresAt,
      usedAt: null,
      hash: p.tokenHash.toString('hex'),
    };
    this.tokens.set(t.id, t);
    return { id: t.id };
  }
  async findTokenByHash(_tx: Tx, hash: Buffer) {
    const t = [...this.tokens.values()].find((x) => x.hash === hash.toString('hex'));
    return t ? { id: t.id, familyId: t.familyId } : null;
  }
  async lockFamily(_tx: Tx, familyId: string): Promise<FamilyRow | null> {
    const f = this.families.get(familyId);
    if (!f) return null;
    return { id: f.id, userId: f.userId, createdAt: f.createdAt, revokedAt: f.revokedAt };
  }
  async getToken(_tx: Tx, id: string): Promise<TokenRow> {
    return toRow(this.tokens.get(id)!);
  }
  async findChild(_tx: Tx, parentId: string): Promise<TokenRow | null> {
    const t = [...this.tokens.values()].find((x) => x.parentId === parentId);
    if (!t) return null;
    return toRow(t);
  }
  async markUsed(_tx: Tx, id: string, at: Date) {
    const t = this.tokens.get(id)!;
    if (t.usedAt) return false;
    t.usedAt = at;
    return true;
  }
  async touchFamily(_tx: Tx, familyId: string, at: Date) {
    this.families.get(familyId)!.lastUsedAt = at;
  }
  async revokeFamily(_tx: Tx, familyId: string, reason: RevokeReason, at: Date) {
    const f = this.families.get(familyId)!;
    if (f.revokedAt) return false;
    f.revokedAt = at;
    f.reason = reason;
    return true;
  }
  async lockLiveFamiliesForUser(_tx: Tx, userId: string) {
    return [...this.families.values()]
      .filter((f) => f.userId === userId && !f.revokedAt)
      .map((f) => f.id)
      .sort();
  }
}
