import type { IdempotencyRef } from '../repositories/IdempotencyRepository';
import type { AuthContext, Membership } from './context';

declare module 'express-serve-static-core' {
  interface Request {
    id: string;
    auth?: AuthContext;
    membership?: Membership;
    idempotency?: IdempotencyRef;
  }
}
