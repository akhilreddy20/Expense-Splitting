import { formatMoney, type Balances, type ExpenseDetail } from '@splitledger/shared';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useMemo, useRef, useState } from 'react';
import { ApiError, NetworkError } from '../../api/errors';
import { LoadError, Loading } from '../../components/ui';
import { toDay } from '../../expenses/days';
import { draftFrom, evaluate, newDraft, type Draft } from '../../expenses/draft';
import { serverFieldErrors, useAction, type FieldErrors } from '../../forms/forms';
import { newId } from '../../ids';
import type { AppScreen, FormStackParams } from '../../navigation/types';
import { balancesQuery, expenseQuery, groupKey } from '../../queries';
import { useApi, useUserId } from '../../services';
import { ExpenseFormContext, type ExpenseForm, type FormPerson } from './ExpenseFormContext';
import { FormScreen } from './FormScreen';
import { PayersScreen } from './PayersScreen';
import { SplitScreen } from './SplitScreen';

const Stack = createNativeStackNavigator<FormStackParams>();
type Props = AppScreen<'ExpenseForm'>;

/** Add or edit. Loads what the form needs, then keeps one draft for all its pages. */
export function ExpenseFormNavigator({ route, navigation }: Props) {
  const { groupId, expenseKey } = route.params;
  const api = useApi();
  // The balances list every active member by name, and the group page has already loaded them.
  const balances = useQuery(balancesQuery(api, groupId));
  const detail = useQuery({
    ...expenseQuery(api, groupId, expenseKey ?? ''),
    enabled: expenseKey !== undefined,
  });

  const failed = [balances, detail].find((q) => q.isError && !q.data);
  if (failed) return <LoadError error={failed.error} onRetry={() => void failed.refetch()} />;
  if (!balances.data || (expenseKey !== undefined && !detail.data)) return <Loading />;
  return (
    <LoadedForm
      groupId={groupId}
      balances={balances.data}
      original={detail.data ?? null}
      navigation={navigation}
    />
  );
}

/** Who can be chosen: active members, me first. When editing, also people who left but are part of the expense. */
function formPeople(balances: Balances, original: ExpenseDetail | null, me: string): FormPerson[] {
  const active = balances.items.filter((b) => b.active);
  const known = new Set(active.map((b) => b.userId));
  const former = new Map(
    [...(original?.expense.payers ?? []), ...(original?.expense.split.shares ?? [])]
      .filter((p) => !known.has(p.userId))
      .map((p) => [p.userId, `${p.displayName} (left)`]),
  );
  return [
    ...active.filter((b) => b.userId === me).map((b) => ({ ...b, name: `${b.displayName} (you)` })),
    ...active.filter((b) => b.userId !== me).map((b) => ({ ...b, name: b.displayName })),
    ...[...former].map(([userId, name]) => ({ userId, name })),
  ].map(({ userId, name }) => ({ userId, name }));
}

function LoadedForm(props: {
  groupId: string;
  balances: Balances;
  original: ExpenseDetail | null;
  navigation: Props['navigation'];
}) {
  const { groupId, balances, navigation } = props;
  const api = useApi();
  const me = useUserId();
  const queryClient = useQueryClient();

  // Fixed when the form opens: a refresh in the background must not change what the user is editing.
  const [original] = useState(props.original);
  const editing = original !== null;
  /** Never changes, so a repeated "add" can always be recognised as the same expense. */
  const [expenseKey] = useState(() => original?.expense.expenseKey ?? newId());
  const [baseVersion, setBaseVersion] = useState(original?.expense.version ?? 0);
  const people = useMemo(() => formPeople(balances, original, me), [balances, original, me]);
  const ids = useMemo(() => people.map((p) => p.userId), [people]);
  const [draft, setDraft] = useState<Draft>(() =>
    original ? draftFrom(original.expense) : newDraft(me, ids, toDay(new Date())),
  );
  const result = useMemo(() => evaluate(draft, ids, expenseKey), [draft, ids, expenseKey]);

  const [showErrors, setShowErrors] = useState(false);
  const [serverErrors, setServerErrors] = useState<FieldErrors>({});
  const [conflict, setConflict] = useState<string | null>(null);
  /** The request that got no answer, as text. */
  const [unanswered, setUnanswered] = useState<string | null>(null);
  /** The key belongs to one exact content: the same content repeats the request, any change is a new one. */
  const operation = useRef<{ request: string; key: string } | null>(null);

  const request = useMemo(
    () =>
      result.content && {
        text: JSON.stringify([baseVersion, result.content]),
        content: result.content,
      },
    [baseVersion, result.content],
  );

  const showConflict = async () => {
    const now = await queryClient.fetchQuery({
      ...expenseQuery(api, groupId, expenseKey),
      staleTime: 0,
    });
    const e = now.expense;
    if (e.deleted) throw new ApiError('EXPENSE_DELETED', 409); // the page below shows it as deleted now
    const by = e.editedBy ?? e.createdBy;
    const who = by.userId === me ? 'you' : by.displayName;
    setBaseVersion(e.version);
    setConflict(
      `This expense was changed since you opened it. Saved now, by ${who}: “${e.description}”, ${formatMoney(e.totalMinor, e.currency)}. Your input is still here. Save again to replace the saved version with it.`,
    );
  };

  const save = useAction(async () => {
    setShowErrors(true);
    setServerErrors({});
    if (!request) return;
    if (operation.current?.request !== request.text)
      operation.current = { request: request.text, key: newId() };
    const { key } = operation.current;
    const { content } = request;
    try {
      if (editing) await api.editExpense(groupId, expenseKey, { ...content, baseVersion }, key);
      else await api.addExpense(groupId, { ...content, expenseKey }, key);
    } catch (err) {
      setUnanswered(null);
      if (err instanceof NetworkError) return setUnanswered(request.text);
      if (!(err instanceof ApiError)) throw err;
      const refresh = () => queryClient.invalidateQueries({ queryKey: groupKey(groupId) });
      switch (err.code) {
        case 'EXPENSE_EXISTS':
          // An earlier attempt had arrived, and the input was changed since. Never add it a second time.
          void refresh();
          return navigation.replace('ExpenseDetail', { groupId, expenseKey, alreadySaved: true });
        case 'EXPENSE_VERSION_CONFLICT':
          return showConflict();
        case 'IDEMPOTENCY_KEY_REUSED':
          operation.current = null;
          throw err;
        case 'VALIDATION_FAILED':
          setServerErrors(serverFieldErrors(err));
          throw err;
        case 'PARTICIPANT_NOT_MEMBER': // someone just left: they disappear from the form
        case 'GROUP_ARCHIVED':
        case 'EXPENSE_DELETED':
          void refresh();
          throw err;
        default:
          throw err;
      }
    }
    void queryClient.invalidateQueries({ queryKey: groupKey(groupId) });
    navigation.goBack();
  });

  const form: ExpenseForm = {
    editing,
    currency: balances.currency,
    people,
    draft,
    update: (patch) => setDraft((d) => ({ ...d, ...patch })),
    result,
    showErrors,
    dateError: serverErrors.expenseDate,
    unknown: unanswered !== null && unanswered === request?.text,
    conflict,
    busy: save.busy,
    error: save.error,
    save: () => void save.run(),
  };
  return (
    <ExpenseFormContext.Provider value={form}>
      <Stack.Navigator>
        <Stack.Screen
          name="Form"
          component={FormScreen}
          options={{ title: editing ? 'Edit expense' : 'Add expense' }}
        />
        <Stack.Screen name="Payers" component={PayersScreen} options={{ title: 'Paid by' }} />
        <Stack.Screen name="Split" component={SplitScreen} options={{ title: 'Split' }} />
      </Stack.Navigator>
    </ExpenseFormContext.Provider>
  );
}
