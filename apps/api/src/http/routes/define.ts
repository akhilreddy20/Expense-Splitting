import type { MemberRole } from '@splitledger/shared';
import type { ZodType } from 'zod';
import type { AuthContext, Membership } from '../context';
import type { RateTier } from '../middleware/rateLimit';
import type { RequestContext } from '../../services/AuthService';
import type { WriteContext } from '../../services/ExpenseService';

export interface Result {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export interface HandlerArgs<P, Q, B> {
  params: P;
  query: Q;
  body: B;
  auth: AuthContext;
  membership: Membership | undefined;
  /** Set on routes that declare `idempotent`. */
  idempotency: WriteContext['idempotency'] | undefined;
  req: RequestContext;
}

/** One typed table entry per endpoint, so validation, typing, limits and authorization cannot drift apart. */
export interface RouteDef<P = unknown, Q = unknown, B = unknown> {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  auth: 'none' | 'jwt';
  rateTier: RateTier;
  /** Requires an `Idempotency-Key` header, so repeating the request is safe (ADR-016). */
  idempotent?: boolean;
  group?: { roles?: MemberRole[]; allowArchived?: boolean };
  schemas: {
    params?: ZodType<P>;
    query?: ZodType<Q>;
    body?: ZodType<B>;
  };
  handler: (a: HandlerArgs<P, Q, B>) => Promise<Result>;
}

/** Lets each route file keep full typing for its own schemas while the table stores them uniformly. */
export function route<P, Q, B>(def: RouteDef<P, Q, B>): RouteDef {
  return def as unknown as RouteDef;
}
