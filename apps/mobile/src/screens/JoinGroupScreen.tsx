import { acceptInviteRequestSchema } from '@splitledger/shared';
import { useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { Body, Button, ErrorBanner, Field, Screen } from '../components/ui';
import { useAction, validate, type FieldErrors } from '../forms/forms';
import type { AppScreen } from '../navigation/types';
import { useApi } from '../services';

export function JoinGroupScreen({ navigation }: AppScreen<'JoinGroup'>) {
  const api = useApi();
  const queryClient = useQueryClient();
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});

  const submit = useAction(async () => {
    const form = validate(acceptInviteRequestSchema, { code: code.trim() });
    setErrors(form.ok ? {} : form.errors);
    if (!form.ok) return;
    const group = await api.acceptInvite(form.data.code);
    queryClient.setQueryData(['groups', group.id], group);
    void queryClient.invalidateQueries({ queryKey: ['groups'], exact: true });
    navigation.replace('GroupDetail', { groupId: group.id, name: group.name });
  });

  return (
    <Screen>
      <ErrorBanner error={submit.error} />
      <Field
        label="Invite code"
        value={code}
        onChangeText={setCode}
        error={errors.code}
        placeholder="ABCD-EFGH-JKMN"
        autoCapitalize="characters"
        autoCorrect={false}
        maxLength={40}
      />
      <Body muted>Ask an owner of the group for a code. Spaces and dashes do not matter.</Body>
      <Button title="Join group" busy={submit.busy} onPress={() => submit.run()} />
    </Screen>
  );
}
