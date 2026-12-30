import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import type { Api } from './api/endpoints';

/**
 * One place for query keys. Everything of a group lives under ['groups', id], so invalidating that key after a write
 * refreshes the list, the balances and an open expense together.
 */
export const groupKey = (groupId: string) => ['groups', groupId] as const;

export const groupQuery = (api: Api, groupId: string) =>
  queryOptions({ queryKey: groupKey(groupId), queryFn: () => api.getGroup(groupId) });

export const balancesQuery = (api: Api, groupId: string) =>
  queryOptions({
    queryKey: [...groupKey(groupId), 'balances'],
    queryFn: () => api.getBalances(groupId),
  });

export const expenseQuery = (api: Api, groupId: string, expenseKey: string) =>
  queryOptions({
    queryKey: [...groupKey(groupId), 'expenses', expenseKey],
    queryFn: () => api.getExpense(groupId, expenseKey),
  });

export const expensesQuery = (api: Api, groupId: string) =>
  infiniteQueryOptions({
    queryKey: [...groupKey(groupId), 'expense-list'],
    queryFn: ({ pageParam }) => api.listExpenses(groupId, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
