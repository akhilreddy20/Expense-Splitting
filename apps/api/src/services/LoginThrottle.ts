import type Redis from 'ioredis';
import { sha256 } from '../lib/crypto';
import { AppError } from '../lib/errors';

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
    return { pair: `${this.prefix}lf:ei:${h}:${ip}`, email: `${this.prefix}lf:e:${h}` };
  }

  async assertAllowed(email: string, ip: string): Promise<void> {
    const k = this.keys(email, ip);
    let pair = 0;
    let em = 0;
    let ttl = WINDOW_SECONDS;
    try {
      const [p, e, t] = await Promise.all([
        this.redis.get(k.pair),
        this.redis.get(k.email),
        this.redis.ttl(k.pair),
      ]);
      pair = Number(p ?? 0);
      em = Number(e ?? 0);
      if (t > 0) ttl = t;
    } catch {
      this.onWarn('login throttle read failed, failing open');
      return;
    }
    if (pair >= PAIR_LIMIT || em >= EMAIL_LIMIT) {
      throw new AppError('RATE_LIMITED', 'Too many failed attempts. Try again later.', {
        retryAfterSeconds: ttl,
      });
    }
  }

  async recordFailure(email: string, ip: string): Promise<void> {
    const k = this.keys(email, ip);
    try {
      for (const key of [k.pair, k.email]) {
        const n = await this.redis.incr(key);
        if (n === 1) await this.redis.expire(key, WINDOW_SECONDS);
      }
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
