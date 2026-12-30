import {
  acceptInviteResponseSchema,
  authResponseSchema,
  balancesResponseSchema,
  createInviteResponseSchema,
  expenseDetailResponseSchema,
  expenseDtoSchema,
  expenseListResponseSchema,
  groupDtoSchema,
  groupListResponseSchema,
  inviteListResponseSchema,
  memberDtoSchema,
  memberListResponseSchema,
  type CreateExpenseWire,
  type CreateGroupRequest,
  type EditExpenseWire,
  type LoginRequest,
  type MemberRole,
  type RegisterRequest,
} from '@splitledger/shared';
import type { SessionStore } from '../session/session';
import type { ApiClient } from './client';

const LOGOUT_WAIT_MS = 5_000;

/** Every server call the app makes, typed by the shared schemas. Screens never build a URL themselves. */
export function createApi(client: ApiClient, session: SessionStore) {
  const group = (id: string) => `/groups/${encodeURIComponent(id)}`;
  const expense = (id: string, key: string) => `${group(id)}/expenses/${encodeURIComponent(key)}`;
  return {
    async register(body: RegisterRequest) {
      const res = await client.request('/auth/register', {
        method: 'POST',
        body,
        schema: authResponseSchema,
        auth: false,
      });
      await session.signIn(res);
    },
    async login(body: LoginRequest) {
      const res = await client.request('/auth/login', {
        method: 'POST',
        body,
        schema: authResponseSchema,
        auth: false,
      });
      await session.signIn(res);
    },
    /** Signing out always works, also offline: the server is told if it answers in time. */
    async logout() {
      const told = client
        .request('/auth/logout', { method: 'POST', body: {} })
        .catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, LOGOUT_WAIT_MS);
      });
      await Promise.race([told, limit]);
      clearTimeout(timer);
      await session.signOut();
    },
    /** Must reach the server. If it does not, this throws and nothing changes: no false sense of safety. */
    async logoutEverywhere() {
      await client.request('/auth/logout-all', { method: 'POST', body: {} });
      await session.signOut('You were signed out on all devices.');
    },

    listGroups: async () =>
      (await client.request('/groups', { schema: groupListResponseSchema })).items,
    getGroup: (id: string) => client.request(group(id), { schema: groupDtoSchema }),
    createGroup: (body: CreateGroupRequest) =>
      client.request('/groups', { method: 'POST', body, schema: groupDtoSchema }),
    renameGroup: (id: string, name: string) =>
      client.request(group(id), { method: 'PATCH', body: { name }, schema: groupDtoSchema }),
    archiveGroup: (id: string) => client.request(group(id), { method: 'DELETE' }),

    listMembers: async (id: string) =>
      (await client.request(`${group(id)}/members`, { schema: memberListResponseSchema })).items,
    changeRole: (id: string, userId: string, role: MemberRole) =>
      client.request(`${group(id)}/members/${encodeURIComponent(userId)}`, {
        method: 'PATCH',
        body: { role },
        schema: memberDtoSchema,
      }),
    removeMember: (id: string, userId: string) =>
      client.request(`${group(id)}/members/${encodeURIComponent(userId)}`, { method: 'DELETE' }),

    listInvites: async (id: string) =>
      (await client.request(`${group(id)}/invites`, { schema: inviteListResponseSchema })).items,
    createInvite: (id: string) =>
      client.request(`${group(id)}/invites`, {
        method: 'POST',
        body: {},
        schema: createInviteResponseSchema,
      }),
    revokeInvite: (id: string, inviteId: string) =>
      client.request(`${group(id)}/invites/${encodeURIComponent(inviteId)}`, { method: 'DELETE' }),
    acceptInvite: async (code: string) =>
      (
        await client.request('/invites/accept', {
          method: 'POST',
          body: { code },
          schema: acceptInviteResponseSchema,
        })
      ).group,

    listExpenses: (id: string, cursor: string | null) =>
      client.request(
        `${group(id)}/expenses?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
        { schema: expenseListResponseSchema },
      ),
    getExpense: (id: string, key: string) =>
      client.request(expense(id, key), { schema: expenseDetailResponseSchema }),
    getBalances: (id: string) =>
      client.request(`${group(id)}/balances`, { schema: balancesResponseSchema }),
    /** The three writes take a key, so the same call can be repeated after a lost answer without doing it twice. */
    addExpense: (id: string, body: CreateExpenseWire, idempotencyKey: string) =>
      client.request(`${group(id)}/expenses`, {
        method: 'POST',
        body,
        schema: expenseDtoSchema,
        idempotencyKey,
      }),
    editExpense: (id: string, key: string, body: EditExpenseWire, idempotencyKey: string) =>
      client.request(expense(id, key), {
        method: 'PUT',
        body,
        schema: expenseDtoSchema,
        idempotencyKey,
      }),
    deleteExpense: (id: string, key: string, baseVersion: number, idempotencyKey: string) =>
      client.request(`${expense(id, key)}?baseVersion=${baseVersion}`, {
        method: 'DELETE',
        schema: expenseDtoSchema,
        idempotencyKey,
      }),
  };
}
export type Api = ReturnType<typeof createApi>;
