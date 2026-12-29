import type Redis from 'ioredis';
import { rateLimit, type RateLimitRequestHandler } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import type { RequestHandler } from 'express';
import { AppError } from '../../lib/errors';

export type RateTier = 'authStrict' | 'refresh' | 'write' | 'read' | 'health';

/** IP tiers (middleware step 5) and per-user tiers (step 8). Numbers per minute, from the LLD. */
const IP_LIMITS: Record<RateTier, number> = {
  authStrict: 10,
  refresh: 60,
  write: 600,
  read: 600,
  health: 600,
};
const USER_LIMITS: Partial<Record<RateTier, number>> = { write: 60, read: 300 };

export interface Limiters {
  ceiling: RequestHandler;
  ip(tier: RateTier): RequestHandler;
  user(tier: RateTier): RequestHandler;
}

function make(
  redis: Redis | null,
  prefix: string,
  name: string,
  limit: number,
  key: (r: Parameters<RequestHandler>[0]) => string,
) {
  const store = redis
    ? new RedisStore({
        prefix: `${prefix}rl:${name}:`,
        sendCommand: (...args: string[]) => redis.call(args[0]!, ...args.slice(1)) as never,
      })
    : undefined;
  return rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    store,
    // Redis down: let the request through. The in-memory ceiling still bounds abuse.
    passOnStoreError: true,
    keyGenerator: (req) => key(req),
    validate: { keyGeneratorIpFallback: false },
    handler: (req, _res, next, options) => {
      const reset = (req as { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
      const ms = reset ? reset.getTime() - Date.now() : options.windowMs;
      const retry = Math.max(1, Math.ceil(ms / 1000));
      next(
        new AppError('RATE_LIMITED', 'Too many requests. Slow down.', { retryAfterSeconds: retry }),
      );
    },
  });
}

export function createLimiters(redis: Redis, prefix: string): Limiters {
  const cache = new Map<string, RateLimitRequestHandler | RequestHandler>();
  const memo = (k: string, build: () => RequestHandler) => {
    let h = cache.get(k);
    if (!h) cache.set(k, (h = build()));
    return h as RequestHandler;
  };
  const ipKey = (req: Parameters<RequestHandler>[0]) => req.ip ?? 'unknown';
  return {
    // per-instance, in-memory, generous: still bounds abuse if Redis is down
    ceiling: make(null, prefix, 'ceiling', 1200, ipKey),
    ip: (tier) =>
      memo(`ip:${tier}`, () => make(redis, prefix, `ip:${tier}`, IP_LIMITS[tier], ipKey)),
    user: (tier) => {
      const limit = USER_LIMITS[tier];
      if (!limit) return (_req, _res, next) => next();
      return memo(`user:${tier}`, () =>
        make(redis, prefix, `user:${tier}`, limit, (req) => req.auth?.userId ?? ipKey(req)),
      );
    },
  };
}
