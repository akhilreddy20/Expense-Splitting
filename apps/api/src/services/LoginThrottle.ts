import type Redis from 'ioredis';
import { sha256 } from '../lib/crypto';
import { AppError } from '../lib/errors';
import { ipKey } from '../lib/ipKey';

const WINDOW_SECONDS = 3600;
const PAIR_LIMIT = 10; // per email + ip per hour
const EMAIL_LIMIT = 100; // per email per hour

/**
 * Counts failed logins only (docs/design/phase-1-lld.md section 6.2). Keys hold a hash of the email, never the
 * address. Every Redis call fails open: an outage must not lock everyone out (the IP limiters still apply).
 */
export class LoginThrottle {
  constructor(
    private readonly redis: Redis,
    private readonly prefix: string,
    private readonly onWarn: (msg: string) => void = () => undefined,
  ) {}

  private keys(email: string, ip: string) {
    const h = sha256(email).toString('hex');
    return { pair: `${this.prefix}lf:ei:${h}:${ipKey(ip)}`, email: `${this.prefix}lf:e:${h}` };
  }

  async assertAllowed(email: string, ip: string): Promise<void> {
    const k = this.keys(email, ip);
    let counters: [string | null, string | null, number, number];
    try {
      counters = await Promise.all([
        this.redis.get(k.pair),
        this.redis.get(k.email),
        this.redis.ttl(k.pair),
        this.redis.ttl(k.email),
      ]);
    } catch {
      this.onWarn('login throttle read failed, failing open');
      return;
    }
    const [pair, em, pairTtl, emailTtl] = counters;
    const waits: number[] = [];
    if (Number(pair ?? 0) >= PAIR_LIMIT) waits.push(pairTtl);
    if (Number(em ?? 0) >= EMAIL_LIMIT) waits.push(emailTtl);
    if (waits.length > 0) {
      throw new AppError('RATE_LIMITED', 'Too many failed attempts. Try again later.', {
        retryAfterSeconds: Math.max(1, ...waits),
      });
    }
  }

  async recordFailure(email: string, ip: string): Promise<void> {
    const k = this.keys(email, ip);
    try {
      // One atomic step. INCR followed by a separate EXPIRE could leave a counter that never expires (a permanent
      // lockout) if the process died in between.
      const multi = this.redis.multi();
      for (const key of [k.pair, k.email]) multi.set(key, 0, 'EX', WINDOW_SECONDS, 'NX').incr(key);
      await multi.exec();
    } catch {
      this.onWarn('login throttle write failed, failing open');
    }
  }

  async recordSuccess(email: string, ip: string): Promise<void> {
    try {
      await this.redis.del(this.keys(email, ip).pair);
    } catch {
      this.onWarn('login throttle reset failed');
    }
  }
}
