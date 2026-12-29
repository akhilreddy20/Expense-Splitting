import {
  emptyBodySchema,
  loginRequestSchema,
  refreshRequestSchema,
  registerRequestSchema,
  type LoginRequest,
  type MeResponse,
  type RefreshRequest,
  type RegisterRequest,
} from '@splitledger/shared';
import type { AuthService } from '../../services/AuthService';
import { route, type RouteDef } from './define';

export function authRoutes(auth: AuthService): RouteDef[] {
  return [
    route<unknown, unknown, RegisterRequest>({
      method: 'post',
      path: '/auth/register',
      auth: 'none',
      rateTier: 'authStrict',
      schemas: { body: registerRequestSchema },
      handler: async ({ body, req }) => ({ status: 201, body: await auth.register(body, req) }),
    }),
    route<unknown, unknown, LoginRequest>({
      method: 'post',
      path: '/auth/login',
      auth: 'none',
      rateTier: 'authStrict',
      schemas: { body: loginRequestSchema },
      handler: async ({ body, req }) => ({ status: 200, body: await auth.login(body, req) }),
    }),
    route<unknown, unknown, RefreshRequest>({
      method: 'post',
      path: '/auth/refresh',
      auth: 'none',
      rateTier: 'refresh',
      schemas: { body: refreshRequestSchema },
      handler: async ({ body, req }) => ({
        status: 200,
        body: await auth.refresh(body.refreshToken, req),
      }),
    }),
    route({
      method: 'post',
      path: '/auth/logout',
      auth: 'jwt',
      rateTier: 'write',
      schemas: { body: emptyBodySchema },
      handler: async ({ auth: a }) => {
        await auth.logout(a.userId, a.sid);
        return { status: 204 };
      },
    }),
    route({
      method: 'post',
      path: '/auth/logout-all',
      auth: 'jwt',
      rateTier: 'write',
      schemas: { body: emptyBodySchema },
      handler: async ({ auth: a, req }) => {
        await auth.logoutAll(a.userId, req);
        return { status: 204 };
      },
    }),
    route({
      method: 'get',
      path: '/me',
      auth: 'jwt',
      rateTier: 'read',
      schemas: {},
      handler: async ({ auth: a }): Promise<{ status: number; body: MeResponse }> => ({
        status: 200,
        body: { user: await auth.me(a.userId) },
      }),
    }),
  ];
}
