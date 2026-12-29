import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { Logger } from 'pino';
import { ERROR_STATUS, type ApiErrorBody, type ErrorCode } from '@splitledger/shared';
import { AppError } from '../../lib/errors';

interface Mapped {
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
}

function mapUnknown(err: unknown, log: Logger, requestId: string): Mapped {
  const e = err as { type?: string; code?: string; constraint?: string; message?: string };
  // body-parser errors
  if (e.type === 'entity.too.large')
    return { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' };
  if (
    e.type === 'entity.parse.failed' ||
    e.type === 'encoding.unsupported' ||
    e.type === 'charset.unsupported'
  ) {
    return { code: 'VALIDATION_FAILED', message: 'Request body is not valid JSON.' };
  }
  // PostgreSQL
  if (e.code === '23505' && e.constraint === 'users_email_unique') {
    return { code: 'EMAIL_TAKEN', message: 'An account with this email already exists.' };
  }
  if (e.code === '23514' && /must keep an active owner/.test(e.message ?? '')) {
    return { code: 'LAST_OWNER', message: 'A group must keep at least one owner.' };
  }
  log.error(
    { requestId, err: { name: (err as Error)?.name, code: e.code, message: e.message } },
    'unexpected error',
  );
  return { code: 'INTERNAL', message: 'Something went wrong.' };
}

/** One place maps every error to the response shape; internals are never returned. */
export function errorHandler(log: Logger): ErrorRequestHandler {
  return (err, req, res, _next) => {
    const mapped: Mapped =
      err instanceof AppError
        ? { code: err.code, message: err.message, details: err.details }
        : mapUnknown(err, log, req.id);
    const body: ApiErrorBody = {
      error: {
        code: mapped.code,
        message: mapped.message,
        requestId: req.id,
        ...(mapped.details ? { details: mapped.details } : {}),
      },
    };
    if (mapped.code === 'RATE_LIMITED') {
      log.warn({ requestId: req.id, ip: req.ip, route: req.route?.path }, 'rate limit hit');
    }
    if (mapped.code === 'RATE_LIMITED' && mapped.details?.retryAfterSeconds) {
      res.setHeader('Retry-After', String(mapped.details.retryAfterSeconds));
    }
    res.status(ERROR_STATUS[mapped.code]).json(body);
  };
}

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new AppError('NOT_FOUND', 'Route not found.'));
};
