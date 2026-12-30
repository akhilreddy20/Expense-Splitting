import { Uuid } from '@splitledger/shared';
import type { RequestHandler } from 'express';
import { canonicalJson } from '../../lib/canonicalJson';
import { sha256 } from '../../lib/crypto';
import { AppError } from '../../lib/errors';

/**
 * Reads `Idempotency-Key` and fingerprints the request (phase-2-lld.md 6.4). Only the validated values count, so
 * spacing, key order and unknown letter case do not make a repeat look like another request.
 * The decision "repeat or new" is made later, by the insert inside the transaction (ADR-016).
 */
export function idempotencyKey(routePath: string): RequestHandler {
  return (req, _res, next) => {
    const key = Uuid.safeParse(req.header('idempotency-key'));
    if (!key.success) {
      return next(
        new AppError('VALIDATION_FAILED', 'Some fields are invalid.', {
          fields: { 'Idempotency-Key': 'This header is required and must be a UUID.' },
        }),
      );
    }
    const params = req.params as Record<string, string>;
    const path = routePath.replace(/:(\w+)/g, (_all, name: string) => params[name]!);
    const content = canonicalJson({ body: req.body as unknown, query: req.query });
    req.idempotency = {
      key: key.data,
      method: req.method,
      path,
      requestHash: sha256(`${req.method}\n${path}\n${content}`),
    };
    next();
  };
}
