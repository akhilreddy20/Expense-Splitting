import type { RequestHandler } from 'express';
import { AppError } from '../../lib/errors';
import type { TokenService } from '../../services/TokenService';

/** Anonymous traffic never reaches validators or the database: this runs before both. */
export function authenticate(tokens: TokenService): RequestHandler {
  return async (req, _res, next) => {
    try {
      const header = req.header('authorization');
      const match = header ? /^Bearer ([^\s]+)$/.exec(header) : null;
      if (!match) throw new AppError('UNAUTHENTICATED', 'Authentication required.');
      const claims = await tokens.verifyAccess(match[1]!);
      req.auth = { userId: claims.userId, sid: claims.sid };
      next();
    } catch (err) {
      next(err);
    }
  };
}
