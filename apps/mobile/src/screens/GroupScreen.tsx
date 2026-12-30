import type { ExpenseListItem, SupportedCurrency } from '@splitledger/shared';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import React, { memo, useCallback, useLayoutEffect, useMemo } from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  Amount,
  Body,
  Button,
  Card,
  ErrorBanner,
  LoadError,
  Loading,
  Notice,
} from '../components/ui';
import { usePullToRefresh } from '../components/usePullToRefresh';
import { dayText } from '../expenses/days';
import { mergePages } from '../expenses/mergePages';
import {
  balanceText,
  CATEGORY,
  myPart,
  NO_CATEGORY_ICON,
  paidText,
  toneOf,
} from '../expenses/words';
import type { AppScreen } from '../navigation/types';
import { balancesQuery, expensesQuery, groupKey, groupQuery } from '../queries';
import { useApi, useUserId } from '../services';
import { colors, space } from '../theme';

const keyOf = (item: ExpenseListItem) => item.expenseKey;

/** The group: my balance on top, then what was spent, newest first. */
export function GroupScreen({ route, navigation }: AppScreen<'Group'>) {
  const { groupId } = route.params;
  const api = useApi();
  const me = useUserId();
  const queryClient = useQueryClient();
  const group = useQuery(groupQuery(api, groupId));
  const balances = useQuery(balancesQuery(api, groupId));
  const expenses = useInfiniteQuery(expensesQuery(api, groupId));
  const pull = usePullToRefresh(() =>
    queryClient.invalidateQueries({ queryKey: groupKey(groupId) }),
  );

  const name = group.data?.name;
  useLayoutEffect(() => {
    if (name) navigation.setOptions({ title: name });
  }, [navigation, name]);

  const currency = group.data?.currency ?? 'INR';
  const items = useMemo(() => mergePages(expenses.data?.pages ?? []), [expenses.data]);
  const open = useCallback(
    (expenseKey: string) => navigation.navigate('ExpenseDetail', { groupId, expenseKey }),
    [navigation, groupId],
  );
  const renderItem = useCallback(
    ({ item }: { item: ExpenseListItem }) => (
      <ExpenseRow item={item} currency={currency} onOpen={open} />
    ),
    [currency, open],
  );

  const parts = [group, balances, expenses];
  const failed = parts.find((q) => q.isError && !q.data);
  if (failed) {
    const again = () => parts.forEach((q) => q.isError && void q.refetch());
    return <LoadError error={failed.error} onRetry={again} />;
  }
  if (!group.data || !balances.data || !expenses.data) return <Loading />;

  const active = group.data.archivedAt === null;
  const alone = group.data.memberCount === 1;
  return (
    <SafeAreaView style={styles.fill} edges={['bottom', 'left', 'right']}>
      <FlatList
        testID="expenses"
        data={items}
        keyExtractor={keyOf}
        renderItem={renderItem}
        contentContainerStyle={styles.list}
        refreshControl={<RefreshControl {...pull} />}
        onEndReachedThreshold={0.5}
        onEndReached={() => {
          // The event can fire twice before the next drawing. cancelRefetch: false ignores the second one.
          if (expenses.hasNextPage) void expenses.fetchNextPage({ cancelRefetch: false });
        }}
        ListHeaderComponent={
          <View style={styles.header}>
            <ErrorBanner
              error={
                group.error ??
                balances.error ??
                (expenses.isFetchNextPageError ? null : expenses.error)
              }
            />
            {active ? null : <Notice>This group is archived. You can still see everything.</Notice>}
            <MyBalance
              minor={balances.data.items.find((b) => b.userId === me)?.balanceMinor ?? 0n}
              currency={currency}
              onPress={() => navigation.navigate('Balances', { groupId })}
            />
            {alone && active ? (
              <Card>
                <Body>You are the only one here so far.</Body>
                <Button
                  title="Invite people"
                  variant="secondary"
                  onPress={() => navigation.navigate('GroupInfo', { groupId })}
                />
              </Card>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          <View style={styles.empty}>
            <Body>No expenses yet.</Body>
            {active ? <Body muted>Add the first one, for example a dinner or a taxi.</Body> : null}
          </View>
        }
        ListFooterComponent={
          <Footer
            loading={expenses.isFetchingNextPage}
            error={expenses.isFetchNextPageError ? expenses.error : null}
            onRetry={() => void expenses.fetchNextPage()}
          />
        }
      />
      {active ? (
        <View style={styles.actions}>
          <Button
            title="Add expense"
            onPress={() => navigation.navigate('ExpenseForm', { groupId })}
          />
        </View>
      ) : null}
    </SafeAreaView>
  );
}

function MyBalance(props: { minor: bigint; currency: SupportedCurrency; onPress: () => void }) {
  const text = balanceText(props.minor, props.currency, 'you');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${text}. Show all balances`}
      onPress={props.onPress}
      style={({ pressed }) => [styles.balance, pressed && styles.pressed]}
    >
      <Amount tone={toneOf(props.minor)}>{text}</Amount>
      <Body muted>Show all balances</Body>
    </Pressable>
  );
}

function Footer(props: { loading: boolean; error: unknown; onRetry: () => void }) {
  if (props.loading) return <Loading />;
  if (props.error) return <LoadError error={props.error} onRetry={props.onRetry} />;
  return null;
}

/** Drawn again only when its own data changes, not whenever a page arrives. */
const ExpenseRow = memo(function ExpenseRow(props: {
  item: ExpenseListItem;
  currency: SupportedCurrency;
  onOpen: (expenseKey: string) => void;
}) {
  const { item, currency } = props;
  const mine = myPart(item, currency);
  const paid = paidText(item, currency);
  const day = dayText(item.expenseDate);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${item.description}, ${day}, ${paid}, ${mine.text}`}
      onPress={() => props.onOpen(item.expenseKey)}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <Text style={styles.icon}>
        {item.category ? CATEGORY[item.category].icon : NO_CATEGORY_ICON}
      </Text>
      <View style={styles.middle}>
        <Text style={styles.title} numberOfLines={2}>
          {item.description}
        </Text>
        <Body muted>{paid}</Body>
        <Body muted>{day}</Body>
      </View>
      <Amount tone={mine.tone}>{mine.text}</Amount>
    </Pressable>
  );
});

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.background },
  list: { padding: space.m, gap: space.s, flexGrow: 1 },
  header: { gap: space.m, marginBottom: space.s },
  balance: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.m,
    gap: space.xs,
  },
  empty: { alignItems: 'center', gap: space.s, paddingVertical: space.l * 2 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: 12,
  },
  pressed: { opacity: 0.6 },
  icon: { fontSize: 22 },
  middle: { flex: 1, gap: 2 },
  title: { fontSize: 16, fontWeight: '600', color: colors.text },
  actions: { padding: space.m },
});
