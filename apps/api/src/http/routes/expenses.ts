import {
  createExpenseRequestSchema,
  deleteExpenseQuerySchema,
  editExpenseRequestSchema,
  expenseParamsSchema,
  groupIdParamsSchema,
  listExpensesQuerySchema,
  type CreateExpenseRequest,
  type EditExpenseRequest,
} from '@splitledger/shared';
import type { ExpenseQueryService } from '../../services/ExpenseQueryService';
import type { ExpenseService, Outcome, WriteContext } from '../../services/ExpenseService';
import { route, type HandlerArgs, type Result, type RouteDef } from './define';

interface G {
  groupId: string;
}
interface GE extends G {
  expenseKey: string;
}

const context = (a: HandlerArgs<unknown, unknown, unknown>): WriteContext => ({
  userId: a.auth.userId,
  idempotency: a.idempotency!,
  meta: a.req,
});
const answer = (o: Outcome): Result => ({
  status: o.status,
  body: o.body,
  ...(o.replayed ? { headers: { 'Idempotent-Replay': 'true' } } : {}),
});

/**
 * Any active member may write (D2). Writes pass the guard in archived groups on purpose: the service refuses them
 * under the group lock, after a repeated request has got its original answer.
 */
const writable = {
  auth: 'jwt',
  rateTier: 'write',
  group: { allowArchived: true },
  idempotent: true,
} as const;
const readable = { auth: 'jwt', rateTier: 'read', group: { allowArchived: true } } as const;

export function expenseRoutes(svc: {
  expenses: ExpenseService;
  queries: ExpenseQueryService;
}): RouteDef[] {
  return [
    route<G, unknown, CreateExpenseRequest>({
      ...writable,
      method: 'post',
      path: '/groups/:groupId/expenses',
      schemas: { params: groupIdParamsSchema, body: createExpenseRequestSchema },
      handler: async (a) => answer(await svc.expenses.create(context(a), a.params.groupId, a.body)),
    }),
    route<GE, unknown, EditExpenseRequest>({
      ...writable,
      method: 'put',
      path: '/groups/:groupId/expenses/:expenseKey',
      schemas: { params: expenseParamsSchema, body: editExpenseRequestSchema },
      handler: async (a) =>
        answer(await svc.expenses.edit(context(a), a.params.groupId, a.params.expenseKey, a.body)),
    }),
    route<GE, { baseVersion: number }, unknown>({
      ...writable,
      method: 'delete',
      path: '/groups/:groupId/expenses/:expenseKey',
      schemas: { params: expenseParamsSchema, query: deleteExpenseQuerySchema },
      handler: async (a) =>
        answer(
          await svc.expenses.remove(
            context(a),
            a.params.groupId,
            a.params.expenseKey,
            a.query.baseVersion,
          ),
        ),
    }),
    route<G, { cursor?: string; limit: number }, unknown>({
      ...readable,
      method: 'get',
      path: '/groups/:groupId/expenses',
      schemas: { params: groupIdParamsSchema, query: listExpensesQuerySchema },
      handler: async ({ auth, params, query }) => ({
        status: 200,
        body: await svc.queries.list(params.groupId, auth.userId, query.cursor, query.limit),
      }),
    }),
    route<GE, unknown, unknown>({
      ...readable,
      method: 'get',
      path: '/groups/:groupId/expenses/:expenseKey',
      schemas: { params: expenseParamsSchema },
      handler: async ({ params }) => ({
        status: 200,
        body: await svc.queries.detail(params.groupId, params.expenseKey),
      }),
    }),
    route<G, unknown, unknown>({
      ...readable,
      method: 'get',
      path: '/groups/:groupId/balances',
      schemas: { params: groupIdParamsSchema },
      handler: async ({ params }) => ({
        status: 200,
        body: await svc.queries.balances(params.groupId),
      }),
    }),
  ];
}
