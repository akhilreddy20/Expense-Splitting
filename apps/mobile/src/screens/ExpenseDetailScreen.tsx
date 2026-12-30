import { formatMoney } from '@splitledger/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useRef } from 'react';
import { Alert, RefreshControl } from 'react-native';
import { ApiError } from '../api/errors';
import {
  Amount,
  Body,
  Button,
  Card,
  ErrorBanner,
  Heading,
  LoadError,
  Loading,
  Notice,
  PersonRow,
  Screen,
} from '../components/ui';
import { usePullToRefresh } from '../components/usePullToRefresh';
import { dayText, momentText } from '../expenses/days';
import { CATEGORY, changedText, SPLIT_NAME } from '../expenses/words';
import { useAction } from '../forms/forms';
import { newId } from '../ids';
import type { AppScreen } from '../navigation/types';
import { expenseQuery, groupKey, groupQuery } from '../queries';
import { useApi, useUserId } from '../services';

/** One expense: who paid, who owes what, and everything that ever happened to it. */
export function ExpenseDetailScreen({ route, navigation }: AppScreen<'ExpenseDetail'>) {
  const { groupId, expenseKey, alreadySaved } = route.params;
  const api = useApi();
  const me = useUserId();
  const queryClient = useQueryClient();
  const group = useQuery(groupQuery(api, groupId));
  const detail = useQuery(expenseQuery(api, groupId, expenseKey));
  const refresh = () => queryClient.invalidateQueries({ queryKey: groupKey(groupId) });
  const pull = usePullToRefresh(refresh);

  // One key per version: pressing Delete again after a lost answer repeats the same request.
  const operation = useRef<{ version: number; key: string } | null>(null);
  const remove = useAction(async (version: number) => {
    if (operation.current?.version !== version) operation.current = { version, key: newId() };
    try {
      await api.deleteExpense(groupId, expenseKey, version, operation.current.key);
    } catch (err) {
      // Somebody was faster. Show what is there now, next to the explanation.
      if (err instanceof ApiError && err.status === 409) void refresh();
      throw err;
    }
    void refresh();
    navigation.goBack();
  });

  if (detail.isPending || group.isPending) return <Loading />;
  if (!detail.data || !group.data) {
    const again = () => [detail, group].forEach((q) => q.isError && void q.refetch());
    return <LoadError error={detail.error ?? group.error} onRetry={again} />;
  }
  const { expense: e, history } = detail.data;
  const money = (minor: bigint) => formatMoney(minor, e.currency);
  const name = (p: { userId: string; displayName: string }) =>
    p.userId === me ? 'You' : p.displayName;
  const active = group.data.archivedAt === null;
  return (
    <Screen refreshControl={<RefreshControl {...pull} />}>
      <ErrorBanner error={detail.error} />
      {alreadySaved ? (
        <Notice>
          Your first attempt had worked: the expense was already saved. Check it, and edit it if you
          changed something since.
        </Notice>
      ) : null}
      {e.deleted ? (
        <Notice>{`${name(e.editedBy ?? e.createdBy)} deleted this expense.`}</Notice>
      ) : null}
      <Card>
        <Heading>{e.description}</Heading>
        <Amount>{money(e.totalMinor)}</Amount>
        <Body muted>
          {[dayText(e.expenseDate), e.category ? CATEGORY[e.category].name : null]
            .filter(Boolean)
            .join(' · ')}
        </Body>
        <Body
          muted
        >{`Added by ${e.createdBy.userId === me ? 'you' : e.createdBy.displayName}, ${momentText(e.createdAt)}`}</Body>
      </Card>
      {e.deleted ? null : (
        <>
          <Card>
            <Heading>Paid by</Heading>
            {e.payers.map((p) => (
              <PersonRow key={p.userId} name={name(p)}>
                <Amount>{money(p.paidMinor)}</Amount>
              </PersonRow>
            ))}
          </Card>
          <Card>
            <Heading>{`Split: ${SPLIT_NAME[e.split.type].toLowerCase()}`}</Heading>
            {e.split.shares.map((s) => (
              <PersonRow key={s.userId} name={name(s)}>
                <Amount>{money(s.owedMinor)}</Amount>
              </PersonRow>
            ))}
          </Card>
        </>
      )}
      <ErrorBanner error={remove.error} />
      {active && !e.deleted ? (
        <>
          <Button
            title="Edit"
            variant="secondary"
            disabled={remove.busy}
            onPress={() => navigation.navigate('ExpenseForm', { groupId, expenseKey })}
          />
          <Button
            title="Delete"
            variant="danger"
            busy={remove.busy}
            onPress={() =>
              Alert.alert(
                'Delete this expense?',
                'Everyone’s balance goes back to what it was without it. The history stays.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  {
                    text: 'Delete',
                    style: 'destructive',
                    onPress: () => remove.run(e.version),
                  },
                ],
              )
            }
          />
        </>
      ) : null}
      <Card>
        <Heading>History</Heading>
        {[...history].reverse().map((h) => (
          <PersonRow
            key={h.version}
            name={
              h.kind === 'create'
                ? `${name(h.by)} added it: ${money(h.totalMinor)}`
                : h.kind === 'delete'
                  ? `${name(h.by)} deleted it`
                  : `${name(h.by)} changed ${changedText(h.changed)}: ${money(h.totalMinor)}`
            }
            note={momentText(h.at)}
          />
        ))}
      </Card>
    </Screen>
  );
}
