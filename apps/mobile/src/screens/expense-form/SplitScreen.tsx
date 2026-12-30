import { formatMoney, SPLIT_TYPES } from '@splitledger/shared';
import React from 'react';
import { Body, Button, Card, Choices, Screen } from '../../components/ui';
import { leftText, SPLIT_NAME } from '../../expenses/words';
import type { FormScreenProps } from '../../navigation/types';
import { useExpenseForm } from './ExpenseFormContext';
import { AmountRow, ChoiceRow } from './rows';

const TYPES = SPLIT_TYPES.map((value) => ({ value, title: SPLIT_NAME[value] }));
const HINT = {
  equal: 'Everyone who is ticked pays the same.',
  exact: 'Enter what each person owes. Leave out who is not part of it.',
  percentage: 'Enter percentages that add up to 100.',
  shares: 'Enter shares: 2 pays twice as much as 1. For example for couples, or nights stayed.',
};

export function SplitScreen({ navigation }: FormScreenProps<'Split'>) {
  const { draft, update, people, result, currency } = useExpenseForm();
  const type = draft.splitType;
  const toggle = (id: string) =>
    update({
      equal: draft.equal.includes(id) ? draft.equal.filter((x) => x !== id) : [...draft.equal, id],
    });
  const shareOf = (id: string) => {
    const share = result.preview?.find((s) => s.userId === id);
    return share ? formatMoney(share.owedMinor, currency) : undefined;
  };

  return (
    <Screen>
      <Choices
        label="How to split"
        options={TYPES}
        value={type}
        onChange={(t) => t && update({ splitType: t })}
      />
      <Body muted>{HINT[type]}</Body>
      <Card>
        {people.map((p) =>
          type === 'equal' ? (
            <ChoiceRow
              key={p.userId}
              role="checkbox"
              name={p.name}
              note={shareOf(p.userId)}
              on={draft.equal.includes(p.userId)}
              onPress={() => toggle(p.userId)}
            />
          ) : (
            <AmountRow
              key={p.userId}
              name={p.name}
              label={`${p.name}: ${SPLIT_NAME[type].toLowerCase()}`}
              note={type === 'exact' ? undefined : shareOf(p.userId)}
              unit={type === 'percentage' ? '%' : undefined}
              whole={type === 'shares'}
              value={draft[type][p.userId] ?? ''}
              bad={result.unreadableShare.includes(p.userId)}
              onChange={(text) => update({ [type]: { ...draft[type], [p.userId]: text } })}
            />
          ),
        )}
      </Card>
      {type === 'exact' || type === 'percentage' ? (
        <Body>{leftText(result.splitLeft, type === 'percentage' ? '%' : currency)}</Body>
      ) : null}
      <Button title="Done" onPress={() => navigation.goBack()} />
    </Screen>
  );
}
