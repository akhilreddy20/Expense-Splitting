import React from 'react';
import { Body, Button, Card, Choices, Screen } from '../../components/ui';
import { leftText } from '../../expenses/words';
import type { FormScreenProps } from '../../navigation/types';
import { useExpenseForm } from './ExpenseFormContext';
import { AmountRow, ChoiceRow } from './rows';

const MODES = [
  { value: 'one', title: 'One person' },
  { value: 'several', title: 'Several people' },
] as const;

export function PayersScreen({ navigation }: FormScreenProps<'Payers'>) {
  const { draft, update, people, result, currency } = useExpenseForm();
  return (
    <Screen>
      <Choices
        label="Who paid?"
        options={MODES}
        value={draft.severalPayers ? 'several' : 'one'}
        onChange={(mode) => update({ severalPayers: mode === 'several' })}
      />
      <Card>
        {people.map((p) =>
          draft.severalPayers ? (
            <AmountRow
              key={p.userId}
              name={p.name}
              label={`${p.name} paid`}
              value={draft.paid[p.userId] ?? ''}
              bad={result.unreadablePaid.includes(p.userId)}
              onChange={(text) => update({ paid: { ...draft.paid, [p.userId]: text } })}
            />
          ) : (
            <ChoiceRow
              key={p.userId}
              role="radio"
              name={p.name}
              on={draft.payer === p.userId}
              onPress={() => update({ payer: p.userId })}
            />
          ),
        )}
      </Card>
      {draft.severalPayers ? <Body>{leftText(result.payersLeft, currency)}</Body> : null}
      <Button title="Done" onPress={() => navigation.goBack()} />
    </Screen>
  );
}
