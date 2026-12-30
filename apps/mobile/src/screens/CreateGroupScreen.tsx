import {
  createGroupRequestSchema,
  SUPPORTED_CURRENCIES,
  type SupportedCurrency,
} from '@splitledger/shared';
import { useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { Body, Button, Choices, ErrorBanner, Field, Screen } from '../components/ui';
import { serverFieldErrors, useAction, validate, type FieldErrors } from '../forms/forms';
import type { AppScreen } from '../navigation/types';
import { useApi } from '../services';

export function CreateGroupScreen({ navigation }: AppScreen<'CreateGroup'>) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [currency, setCurrency] = useState<SupportedCurrency>('INR');
  const [errors, setErrors] = useState<FieldErrors>({});

  const submit = useAction(async () => {
    const form = validate(createGroupRequestSchema, { name, currency });
    setErrors(form.ok ? {} : form.errors);
    if (!form.ok) return;
    try {
      const group = await api.createGroup(form.data);
      queryClient.setQueryData(['groups', group.id], group);
      void queryClient.invalidateQueries({ queryKey: ['groups'], exact: true });
      navigation.replace('Group', { groupId: group.id, name: group.name });
    } catch (err) {
      setErrors(serverFieldErrors(err));
      throw err;
    }
  });

  return (
    <Screen>
      <ErrorBanner error={submit.error} />
      <Field
        label="Group name"
        value={name}
        onChangeText={setName}
        error={errors.name}
        placeholder="Goa trip"
      />
      <Choices
        label="Currency"
        options={SUPPORTED_CURRENCIES.map((c) => ({ value: c, title: c }))}
        value={currency}
        onChange={(c) => c && setCurrency(c)}
      />
      <Body muted>The currency cannot be changed later.</Body>
      <Button title="Create group" busy={submit.busy} onPress={() => submit.run()} />
    </Screen>
  );
}
