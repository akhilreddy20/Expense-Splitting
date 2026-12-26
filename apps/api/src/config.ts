import { z } from 'zod';

/** Validated environment. Fail fast at boot rather than at first use. Extended per phase. */
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().url(),
  MONGO_URL: z.string().min(1),
  MONGO_DB: z.string().min(1).default('splitledger'),
  REDIS_URL: z.string().url(),
});

export type Config = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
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
