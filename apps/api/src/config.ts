import { z } from 'zod';

/** Validated environment. Fail fast at boot rather than at first use. Extended per phase. */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().url(),
  MONGO_URL: z.string().min(1),
  MONGO_DB: z.string().min(1).default('splitledger'),
  REDIS_URL: z.string().url(),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  JWT_ACCESS_SECRET: z.string().min(32),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(30),
  REFRESH_FAMILY_MAX_DAYS: z.coerce.number().int().positive().default(90),
  /** 0 disables the grace window: every replay is then treated as reuse. */
  REFRESH_GRACE_SECONDS: z.coerce.number().int().min(0).default(10),
  INVITE_CODE_PEPPER: z.string().min(32),
  ARGON2_MEMORY_KIB: z.coerce.number().int().positive().default(19456),
  ARGON2_TIME_COST: z.coerce.number().int().positive().default(2),
  /** Comma separated allowlist. Empty (the default) allows no cross-origin browser callers. */
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean),
    ),
  /** Number of reverse-proxy hops to trust for req.ip. */
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  /** Namespaces Redis rate-limit keys (tests use a per-run prefix). */
  REDIS_KEY_PREFIX: z.string().default('sl:'),
});

export type Config = z.infer<typeof envSchema>;

/** OWASP minimum for argon2id (m=19 MiB, t=2). Tests may go lower, production may not. */
const ARGON2_MIN = { memoryKib: 19456, timeCost: 2 };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (
    parsed.success &&
    parsed.data.NODE_ENV === 'production' &&
    (parsed.data.ARGON2_MEMORY_KIB < ARGON2_MIN.memoryKib ||
      parsed.data.ARGON2_TIME_COST < ARGON2_MIN.timeCost)
  ) {
    throw new Error('Invalid environment configuration: ARGON2_MEMORY_KIB, ARGON2_TIME_COST');
  }
  if (!parsed.success) {
    // Names only; never print values (they may be secrets).
    const fields = parsed.error.issues.map((i) => i.path.join('.')).join(', ');
    throw new Error(`Invalid environment configuration: ${fields}`);
  }
  return parsed.data;
}

/** Load .env for local scripts (Node >= 20.12). CI and production inject real env vars instead. */
export function loadDotEnvIfPresent(): void {
  try {
    process.loadEnvFile('../../.env');
  } catch {
    try {
      process.loadEnvFile('.env');
    } catch {
      /* no .env file: rely on the process environment */
    }
  }
}
