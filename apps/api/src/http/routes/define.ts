import type { MemberRole } from '@splitledger/shared';
import type { ZodType, ZodTypeDef } from 'zod';
import type { AuthContext, Membership } from '../context';
import type { RateTier } from '../middleware/rateLimit';
import type { RequestContext } from '../../services/AuthService';

export interface Result {
  status: number;
  body?: unknown;
}

export interface HandlerArgs<P, Q, B> {
  params: P;
  query: Q;
  body: B;
  auth: AuthContext;
  membership: Membership | undefined;
  req: RequestContext;
}

/** One typed table entry per endpoint, so validation, typing, limits and authorization cannot drift apart. */
export interface RouteDef<P = unknown, Q = unknown, B = unknown> {
  method: 'get' | 'post' | 'patch' | 'delete';
  path: string;
  auth: 'none' | 'jwt';
  rateTier: RateTier;
  group?: { roles?: MemberRole[]; allowArchived?: boolean };
  schemas: {
    params?: ZodType<P, ZodTypeDef, unknown>;
    query?: ZodType<Q, ZodTypeDef, unknown>;
    body?: ZodType<B, ZodTypeDef, unknown>;
  };
  handler: (a: HandlerArgs<P, Q, B>) => Promise<Result>;
}

/** Lets each route file keep full typing for its own schemas while the table stores them uniformly. */
export function route<P, Q, B>(def: RouteDef<P, Q, B>): RouteDef {
  return def as unknown as RouteDef;
}
