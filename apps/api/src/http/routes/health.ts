import type { RequestHandler } from 'express';

export interface HealthProbes {
  postgres(): Promise<void>;
  redis(): Promise<void>;
  mongo(): Promise<void>;
}

/** The timer is always cleared: a probe that answers fast must not leave a pending timeout behind. */
async function withTimeout(p: Promise<void>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      p,
      new Promise<void>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const probe = (fn: () => Promise<void>): Promise<'ok' | 'down'> =>
  withTimeout(fn(), 1000).then(
    () => 'ok' as const,
    () => 'down' as const,
  );

export const healthz: RequestHandler = (_req, res) => {
  res.status(200).json({ status: 'ok' });
};

/** 200 if PostgreSQL is up (Redis or Mongo down is "degraded": auth and groups still work), else 503. */
export function readyz(p: HealthProbes): RequestHandler {
  return async (_req, res) => {
    const [postgres, redis, mongo] = await Promise.all([
      probe(p.postgres),
      probe(p.redis),
      probe(p.mongo),
    ]);
    const status =
      postgres === 'down' ? 'down' : redis === 'down' || mongo === 'down' ? 'degraded' : 'ok';
    res.status(postgres === 'down' ? 503 : 200).json({ status, postgres, redis, mongo });
  };
}
