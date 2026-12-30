import { useQuery } from '@tanstack/react-query';
import React from 'react';
import { RefreshControl } from 'react-native';
import {
  Amount,
  Body,
  Card,
  ErrorBanner,
  LoadError,
  Loading,
  PersonRow,
  Screen,
} from '../components/ui';
import { usePullToRefresh } from '../components/usePullToRefresh';
import { balanceText, toneOf } from '../expenses/words';
import type { AppScreen } from '../navigation/types';
import { balancesQuery } from '../queries';
import { useApi, useUserId } from '../services';

export function BalancesScreen({ route }: AppScreen<'Balances'>) {
  const api = useApi();
  const me = useUserId();
  const balances = useQuery(balancesQuery(api, route.params.groupId));
  const pull = usePullToRefresh(() => balances.refetch());

  if (balances.isPending) return <Loading />;
  if (!balances.data)
    return <LoadError error={balances.error} onRetry={() => void balances.refetch()} />;
  const { items, currency } = balances.data;
  return (
    <Screen refreshControl={<RefreshControl {...pull} />}>
      <ErrorBanner error={balances.error} />
      <Card>
        {items.map((b) => (
          <PersonRow
            key={b.userId}
            name={`${b.displayName}${b.userId === me ? ' (you)' : ''}`}
            note={b.active ? undefined : 'left the group'}
          >
            <Amount tone={toneOf(b.balanceMinor)}>
              {balanceText(b.balanceMinor, currency, 'other')}
            </Amount>
          </PersonRow>
        ))}
      </Card>
      <Body muted>
        Paid someone back in cash? Add an expense: paid by you, split only with the person who got
        the money.
      </Body>
    </Screen>
  );
}
