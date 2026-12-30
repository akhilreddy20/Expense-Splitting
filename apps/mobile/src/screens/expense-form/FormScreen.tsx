import { DateTimePickerAndroid } from '@react-native-community/datetimepicker';
import { CATEGORIES, formatMoney } from '@splitledger/shared';
import React from 'react';
import {
  Amount,
  Button,
  Card,
  Choices,
  ErrorBanner,
  Field,
  FieldError,
  Heading,
  Notice,
  PersonRow,
  PressField,
  Screen,
} from '../../components/ui';
import { dayText, fromDay, toDay } from '../../expenses/days';
import type { Evaluation } from '../../expenses/draft';
import { CATEGORY, list, SPLIT_NAME } from '../../expenses/words';
import type { FormScreenProps } from '../../navigation/types';
import { useExpenseForm, type ExpenseForm } from './ExpenseFormContext';

const CATEGORY_CHOICES = CATEGORIES.map((c) => ({
  value: c,
  title: `${CATEGORY[c].icon} ${CATEGORY[c].name}`,
  label: CATEGORY[c].name,
}));

function payersSummary({ draft, people }: ExpenseForm): string {
  const nameOf = (id: string) => people.find((p) => p.userId === id)?.name;
  if (!draft.severalPayers) return nameOf(draft.payer) ?? 'Choose';
  const names = people.filter((p) => draft.paid[p.userId]?.trim()).map((p) => p.name);
  return names.length > 0 ? list(names) : 'Several people';
}

function splitSummary({ draft, people }: ExpenseForm): string {
  const typed = draft.splitType === 'equal' ? null : draft[draft.splitType];
  const n = people.filter((p) =>
    typed ? typed[p.userId]?.trim() : draft.equal.includes(p.userId),
  ).length;
  return `${SPLIT_NAME[draft.splitType]}, ${n === 1 ? '1 person' : `${n} people`}`;
}

const NAMES = {
  total: 'the amount',
  description: 'what it was for',
  payers: 'who paid',
  split: 'the split',
};
/** The fields say what is wrong with them, but they may be scrolled out of sight. */
function missingText(errors: Evaluation['errors']): string | undefined {
  const names = (Object.keys(NAMES) as (keyof typeof NAMES)[]).filter((k) => errors[k]);
  return names.length > 0 ? `Please check ${list(names.map((k) => NAMES[k]))}.` : undefined;
}

export function FormScreen({ navigation }: FormScreenProps<'Form'>) {
  const form = useExpenseForm();
  const { draft, update, result } = form;
  const errors = form.showErrors ? result.errors : {};
  const nameOf = (id: string) => form.people.find((p) => p.userId === id)?.name;

  const pickDate = () =>
    DateTimePickerAndroid.open({
      mode: 'date',
      value: fromDay(draft.date),
      minimumDate: fromDay('2000-01-01'),
      maximumDate: new Date(),
      onValueChange: (_event, date) => update({ date: toDay(date) }),
    });

  return (
    <Screen>
      <Field
        label={`Amount (${form.currency})`}
        value={draft.total}
        onChangeText={(total) => update({ total })}
        error={errors.total}
        placeholder="0.00"
        keyboardType="decimal-pad"
        autoFocus={!form.editing}
        maxLength={20}
      />
      <Field
        label="What was it for?"
        value={draft.description}
        onChangeText={(description) => update({ description })}
        error={errors.description}
        placeholder="Dinner"
        maxLength={200}
      />
      <PressField
        label="Paid by"
        value={payersSummary(form)}
        error={errors.payers}
        onPress={() => navigation.navigate('Payers')}
      />
      <PressField
        label="Split"
        value={splitSummary(form)}
        error={errors.split}
        onPress={() => navigation.navigate('Split')}
      />
      <PressField
        label="Date"
        value={dayText(draft.date)}
        error={form.dateError}
        onPress={pickDate}
      />
      <Choices
        label="Category (optional)"
        options={CATEGORY_CHOICES}
        value={draft.category}
        onChange={(category) => update({ category })}
        optional
      />
      {result.preview ? (
        <Card>
          <Heading>Everyone’s share</Heading>
          {result.preview.map((s) => (
            <PersonRow key={s.userId} name={nameOf(s.userId) ?? ''}>
              <Amount>{formatMoney(s.owedMinor, form.currency)}</Amount>
            </PersonRow>
          ))}
        </Card>
      ) : null}
      {/* Next to the button, not on top of the page: after pressing Save, this is where people look. */}
      <ErrorBanner error={form.error} />
      {form.conflict ? <Notice>{form.conflict}</Notice> : null}
      {form.unknown ? (
        <Notice>
          No answer from the server, so we do not know yet whether this was saved. Try again: it
          will not be added twice.
        </Notice>
      ) : null}
      <FieldError text={missingText(errors)} />
      <Button
        title={form.unknown ? 'Try again' : form.editing ? 'Save changes' : 'Save expense'}
        busy={form.busy}
        onPress={form.save}
      />
    </Screen>
  );
}
