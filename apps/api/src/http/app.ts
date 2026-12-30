import cors from 'cors';
import express, { type Express, type RequestHandler } from 'express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import type { Container } from '../container';
import { AppError } from '../lib/errors';
import { authenticate } from './middleware/authenticate';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { createLimiters } from './middleware/rateLimit';
import { idempotencyKey } from './middleware/idempotencyKey';
import { requestId } from './middleware/requestId';
import { requireGroupMember } from './middleware/requireGroupMember';
import { validate } from './middleware/validate';
import { authRoutes } from './routes/auth';
import type { RouteDef } from './routes/define';
import { expenseRoutes } from './routes/expenses';
import { groupRoutes } from './routes/groups';
import { healthz, readyz } from './routes/health';

export interface BuiltApp {
  app: Express;
  /** The same table the app mounts, so tests can iterate it (every route declares its guards). */
  routes: RouteDef[];
}

/** Rejects a request that carries a body but is not JSON (step 6, before parsing). */
const requireJsonBody: RequestHandler = (req, _res, next) => {
  const hasBody =
    Number(req.headers['content-length'] ?? 0) > 0 ||
    req.headers['transfer-encoding'] !== undefined;
  if (hasBody && !req.is('application/json')) {
    return next(new AppError('VALIDATION_FAILED', 'Content-Type must be application/json.'));
  }
  next();
};

export function createApp(c: Container): BuiltApp {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', c.config.TRUST_PROXY);

  const limiters = createLimiters(c.redis, c.config.REDIS_KEY_PREFIX);
  const jsonParser = express.json({ limit: '100kb', strict: true });

  // 1 request id, 2 logging, 3 security headers and CORS, 4 in-memory ceiling
  app.use(requestId);
  app.use(
    pinoHttp({
      logger: c.logger,
      genReqId: (req) => (req as express.Request).id,
      serializers: { req: () => undefined, res: (res) => ({ statusCode: res.statusCode }) },
      // Called at start and at finish: only the finish call knows the route and user.
      customProps: (req, res) =>
        res.writableEnded
          ? {
              requestId: (req as express.Request).id,
              method: req.method,
              route: (req as express.Request).route?.path,
              userId: (req as express.Request).auth?.userId,
            }
          : {},
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : 'info'),
      customSuccessMessage: () => 'request completed',
      customErrorMessage: () => 'request failed',
    }),
  );
  app.use(helmet());
  app.use(cors({ origin: c.config.CORS_ORIGINS, credentials: false }));
  app.use(limiters.ceiling);

  app.get('/healthz', healthz);
  app.get('/readyz', readyz(c.probes));

  const routes: RouteDef[] = [
    ...authRoutes(c.auth),
    ...groupRoutes({ groups: c.groups, members: c.members, invites: c.invites }),
    ...expenseRoutes({ expenses: c.expenses, queries: c.expenseQueries }),
  ];

  const v1 = express.Router();
  for (const r of routes) {
    const chain: RequestHandler[] = [limiters.ip(r.rateTier), requireJsonBody, jsonParser];
    if (r.auth === 'jwt') chain.push(authenticate(c.tokens), limiters.user(r.rateTier));
    chain.push(validate(r.schemas));
    if (r.group) chain.push(requireGroupMember(c.pool, c.memberRepo, r.group));
    if (r.idempotent) chain.push(idempotencyKey(`/v1${r.path}`));
    chain.push(async (req, res, next) => {
      try {
        const result = await r.handler({
          params: req.params,
          query: req.query,
          body: req.body,
          auth: req.auth!,
          membership: req.membership,
          idempotency: req.idempotency,
          req: {
            requestId: req.id,
            ip: req.ip ?? 'unknown',
            userAgent: req.header('user-agent') ?? null,
          },
        });
        if (result.headers) res.set(result.headers);
        if (result.body === undefined) res.status(result.status).end();
        else res.status(result.status).json(result.body);
      } catch (err) {
        next(err);
      }
    });
    v1[r.method](r.path, ...chain);
  }
  app.use('/v1', v1);

  app.use(notFoundHandler);
  app.use(errorHandler(c.logger));
  return { app, routes };
}
