import {
  acceptInviteRequestSchema,
  changeRoleRequestSchema,
  createGroupRequestSchema,
  createInviteRequestSchema,
  groupIdParamsSchema,
  inviteParamsSchema,
  memberParamsSchema,
  updateGroupRequestSchema,
  type AcceptInviteRequest,
  type ChangeRoleRequest,
  type CreateGroupRequest,
  type CreateInviteRequest,
  type UpdateGroupRequest,
} from '@splitledger/shared';
import type { GroupService } from '../../services/GroupService';
import type { InviteService } from '../../services/InviteService';
import type { MembershipService } from '../../services/MembershipService';
import { route, type RouteDef } from './define';

interface G {
  groupId: string;
}
interface GM extends G {
  userId: string;
}
interface GI extends G {
  inviteId: string;
}

export function groupRoutes(svc: {
  groups: GroupService;
  members: MembershipService;
  invites: InviteService;
}): RouteDef[] {
  const meta = (req: { requestId: string; ip: string; userAgent: string | null }) => ({
    requestId: req.requestId,
    ip: req.ip,
    userAgent: req.userAgent,
  });
  return [
    // ----------------------------------------------------------------------------- groups
    route<unknown, unknown, CreateGroupRequest>({
      method: 'post',
      path: '/groups',
      auth: 'jwt',
      rateTier: 'write',
      schemas: { body: createGroupRequestSchema },
      handler: async ({ auth, body, req }) => ({
        status: 201,
        body: await svc.groups.create(auth.userId, body, meta(req)),
      }),
    }),
    route({
      method: 'get',
      path: '/groups',
      auth: 'jwt',
      rateTier: 'read',
      schemas: {},
      handler: async ({ auth }) => ({
        status: 200,
        body: { items: await svc.groups.list(auth.userId) },
      }),
    }),
    route<G, unknown, unknown>({
      method: 'get',
      path: '/groups/:groupId',
      auth: 'jwt',
      rateTier: 'read',
      group: { allowArchived: true },
      schemas: { params: groupIdParamsSchema },
      handler: async ({ auth, params }) => ({
        status: 200,
        body: await svc.groups.get(params.groupId, auth.userId),
      }),
    }),
    route<G, unknown, UpdateGroupRequest>({
      method: 'patch',
      path: '/groups/:groupId',
      auth: 'jwt',
      rateTier: 'write',
      group: { roles: ['owner'] },
      schemas: { params: groupIdParamsSchema, body: updateGroupRequestSchema },
      handler: async ({ auth, params, body }) => ({
        status: 200,
        body: await svc.groups.rename(params.groupId, auth.userId, body.name),
      }),
    }),
    route<G, unknown, unknown>({
      method: 'delete',
      path: '/groups/:groupId',
      auth: 'jwt',
      rateTier: 'write',
      group: { roles: ['owner'], allowArchived: true },
      schemas: { params: groupIdParamsSchema },
      handler: async ({ auth, params, req }) => {
        await svc.groups.archive(params.groupId, auth.userId, meta(req));
        return { status: 204 };
      },
    }),
    // ----------------------------------------------------------------------------- members
    route<G, unknown, unknown>({
      method: 'get',
      path: '/groups/:groupId/members',
      auth: 'jwt',
      rateTier: 'read',
      group: { allowArchived: true },
      schemas: { params: groupIdParamsSchema },
      handler: async ({ params }) => ({
        status: 200,
        body: { items: await svc.members.list(params.groupId) },
      }),
    }),
    route<GM, unknown, ChangeRoleRequest>({
      method: 'patch',
      path: '/groups/:groupId/members/:userId',
      auth: 'jwt',
      rateTier: 'write',
      group: { roles: ['owner'] },
      schemas: { params: memberParamsSchema, body: changeRoleRequestSchema },
      handler: async ({ auth, params, body, req }) => ({
        status: 200,
        body: await svc.members.changeRole(
          params.groupId,
          auth.userId,
          params.userId,
          body.role,
          meta(req),
        ),
      }),
    }),
    route<GM, unknown, unknown>({
      method: 'delete',
      path: '/groups/:groupId/members/:userId',
      auth: 'jwt',
      rateTier: 'write',
      group: { allowArchived: true }, // self-leave is allowed in archived groups; the service rejects the rest
      schemas: { params: memberParamsSchema },
      handler: async ({ auth, params, req }) => {
        await svc.members.remove(params.groupId, auth.userId, params.userId, meta(req));
        return { status: 204 };
      },
    }),
    // ----------------------------------------------------------------------------- invites
    route<G, unknown, CreateInviteRequest>({
      method: 'post',
      path: '/groups/:groupId/invites',
      auth: 'jwt',
      rateTier: 'write',
      group: { roles: ['owner'] },
      schemas: { params: groupIdParamsSchema, body: createInviteRequestSchema },
      handler: async ({ auth, params, body, req }) => ({
        status: 201,
        body: await svc.invites.create(params.groupId, auth.userId, body, meta(req)),
      }),
    }),
    route<G, unknown, unknown>({
      method: 'get',
      path: '/groups/:groupId/invites',
      auth: 'jwt',
      rateTier: 'read',
      group: { roles: ['owner'], allowArchived: true },
      schemas: { params: groupIdParamsSchema },
      handler: async ({ params }) => {
        const items = await svc.invites.list(params.groupId);
        return {
          status: 200,
          body: {
            items: items.map((i) => ({
              id: i.id,
              createdAt: i.createdAt.toISOString(),
              expiresAt: i.expiresAt.toISOString(),
              maxUses: i.maxUses,
              useCount: i.useCount,
            })),
          },
        };
      },
    }),
    route<GI, unknown, unknown>({
      method: 'delete',
      path: '/groups/:groupId/invites/:inviteId',
      auth: 'jwt',
      rateTier: 'write',
      group: { roles: ['owner'], allowArchived: true },
      schemas: { params: inviteParamsSchema },
      handler: async ({ auth, params, req }) => {
        await svc.invites.revoke(params.groupId, params.inviteId, auth.userId, meta(req));
        return { status: 204 };
      },
    }),
    route<unknown, unknown, AcceptInviteRequest>({
      method: 'post',
      path: '/invites/accept',
      auth: 'jwt',
      rateTier: 'authStrict',
      schemas: { body: acceptInviteRequestSchema },
      handler: async ({ auth, body, req }) => ({
        status: 200,
        body: { group: await svc.invites.accept(auth.userId, body.code, meta(req)) },
      }),
    }),
  ];
}
