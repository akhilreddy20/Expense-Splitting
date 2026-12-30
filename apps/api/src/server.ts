import Redis from 'ioredis';
import { MongoClient } from 'mongodb';
import { createApp } from './http/app';
import { buildContainer } from './container';
import { loadConfig, loadDotEnvIfPresent } from './config';
import { databaseLink } from './db/postgres/connection';
import { createPool } from './db/postgres/pool';
import { createLogger } from './lib/logger';
import { sql, poolTx } from './db/postgres/tx';

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const config = loadConfig();
  const logger = createLogger(config.LOG_LEVEL);
  const pool = createPool(config, {
    onError: (e) => logger.warn({ reason: e.message }, 'idle postgres connection dropped'),
  });
  const link = databaseLink(config);
  if (link === 'unverified' || link === 'plaintext') {
    logger.warn({ link }, 'database connection is not verified: set DATABASE_CA_CERT (see README)');
  }
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1, enableOfflineQueue: false });
  redis.on('error', (e: Error) => logger.warn({ reason: e.message }, 'redis error'));
  // The limiter store uploads its script on creation, so give Redis a moment. If it is down, start anyway (fail open).
  await Promise.race([
    new Promise<void>((resolve) => redis.once('ready', () => resolve())),
    new Promise<void>((resolve) => setTimeout(resolve, 2000)),
  ]);
  const mongo = new MongoClient(config.MONGO_URL, { serverSelectionTimeoutMS: 1000 });
  mongo
    .connect()
    .catch((e: Error) =>
      logger.warn({ reason: e.message }, 'mongo not connected (readiness will report degraded)'),
    );

  const container = buildContainer({
    config,
    pool,
    redis,
    logger,
    probes: {
      postgres: async () => void (await sql(poolTx(pool)).query('SELECT 1')),
      redis: async () => void (await redis.ping()),
      mongo: async () => void (await mongo.db(config.MONGO_DB).command({ ping: 1 })),
    },
  });
  const { app } = createApp(container);
  const server = app.listen(config.PORT, () => logger.info({ port: config.PORT }, 'api listening'));

  const shutdown = (signal: string) => {
    logger.info({ signal }, 'shutting down');
    server.close(async () => {
      await Promise.allSettled([pool.end(), redis.quit(), mongo.close()]);
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  // The logger needs a valid config, which may be what failed. loadConfig errors name fields, never values.
  process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.exit(1);
});
