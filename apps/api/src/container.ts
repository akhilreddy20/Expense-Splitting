import type Redis from 'ioredis';
import type { Logger } from 'pino';
import type { Pool } from 'pg';
import type { Config } from './config';
import { createTxRunner, poolTx, type TxRunner } from './db/postgres/tx';
import type { HealthProbes } from './http/routes/health';
import { systemClock, type Clock } from './lib/clock';
import { BalanceRepository } from './repositories/BalanceRepository';
import { ExpenseRepository } from './repositories/ExpenseRepository';
import { GroupRepository } from './repositories/GroupRepository';
import { GroupSequenceRepository } from './repositories/GroupSequenceRepository';
import { IdempotencyRepository } from './repositories/IdempotencyRepository';
import { InviteRepository } from './repositories/InviteRepository';
import { LedgerRepository } from './repositories/LedgerRepository';
import { MemberRepository } from './repositories/MemberRepository';
import { OutboxRepository } from './repositories/OutboxRepository';
import {
  RefreshTokenRepository,
  type IRefreshTokenRepository,
} from './repositories/RefreshTokenRepository';
import { UserRepository } from './repositories/UserRepository';
import { AuthService } from './services/AuthService';
import { ExpenseQueryService } from './services/ExpenseQueryService';
import { ExpenseService } from './services/ExpenseService';
import { GroupService } from './services/GroupService';
import { InviteService } from './services/InviteService';
import { LoginThrottle } from './services/LoginThrottle';
import { MembershipService } from './services/MembershipService';
import { PasswordService } from './services/PasswordService';
import { TokenService } from './services/TokenService';

export interface ContainerInput {
  config: Config;
  pool: Pool;
  redis: Redis;
  logger: Logger;
  probes: HealthProbes;
  clock?: Clock;
  /** Test seam: swap in a failing outbox to prove atomicity. */
  outbox?: OutboxRepository;
  refreshRepo?: IRefreshTokenRepository;
}

export interface Container {
  config: Config;
  pool: Pool;
  redis: Redis;
  logger: Logger;
  probes: HealthProbes;
  runTx: TxRunner;
  tokens: TokenService;
  auth: AuthService;
  groups: GroupService;
  members: MembershipService;
  invites: InviteService;
  expenses: ExpenseService;
  expenseQueries: ExpenseQueryService;
  memberRepo: MemberRepository;
}

/** The composition root: the only place concrete classes are wired together. */
export function buildContainer(i: ContainerInput): Container {
  const { config: c, logger } = i;
  const clock = i.clock ?? systemClock;
  const runTx = createTxRunner(i.pool, {
    onRetry: (code, attempt) =>
      logger.warn({ code, attempt }, 'transaction retried: lock hierarchy violation?'),
  });

  const db = poolTx(i.pool);

  const users = new UserRepository();
  const refreshRepo = i.refreshRepo ?? new RefreshTokenRepository();
  const groupRepo = new GroupRepository();
  const memberRepo = new MemberRepository();
  const inviteRepo = new InviteRepository();
  const seqs = new GroupSequenceRepository();
  const balances = new BalanceRepository();
  const expenseRepo = new ExpenseRepository();
  const outbox = i.outbox ?? new OutboxRepository();

  const passwords = new PasswordService({
    memoryKib: c.ARGON2_MEMORY_KIB,
    timeCost: c.ARGON2_TIME_COST,
  });
  const tokens = new TokenService(
    {
      accessSecret: c.JWT_ACCESS_SECRET,
      accessTtlSeconds: c.ACCESS_TOKEN_TTL_SECONDS,
      refreshTtlDays: c.REFRESH_TOKEN_TTL_DAYS,
      familyMaxDays: c.REFRESH_FAMILY_MAX_DAYS,
      graceSeconds: c.REFRESH_GRACE_SECONDS,
    },
    refreshRepo,
    users,
    outbox,
    runTx,
    clock,
    (msg, data) => logger.warn(data, msg),
  );
  const throttle = new LoginThrottle(i.redis, c.REDIS_KEY_PREFIX, (m) => logger.warn(m));

  return {
    config: c,
    pool: i.pool,
    redis: i.redis,
    logger,
    probes: i.probes,
    runTx,
    tokens,
    auth: new AuthService(runTx, db, users, passwords, tokens, outbox, throttle, (msg, data) =>
      logger.warn(data, msg),
    ),
    groups: new GroupService(runTx, db, groupRepo, memberRepo, seqs, balances, outbox),
    members: new MembershipService(runTx, db, groupRepo, memberRepo, seqs, balances, outbox),
    invites: new InviteService(
      runTx,
      db,
      c.INVITE_CODE_PEPPER,
      clock,
      inviteRepo,
      groupRepo,
      memberRepo,
      seqs,
      outbox,
    ),
    expenses: new ExpenseService(
      runTx,
      clock,
      new IdempotencyRepository(),
      expenseRepo,
      new LedgerRepository(),
      balances,
      seqs,
      outbox,
      logger,
    ),
    expenseQueries: new ExpenseQueryService(db, expenseRepo, balances),
    memberRepo,
  };
}
