import {
  createGroupRequestSchema,
  SUPPORTED_CURRENCIES,
  type SupportedCurrency,
} from '@splitledger/shared';
import { useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Body, Button, ErrorBanner, Field, Screen } from '../components/ui';
import { serverFieldErrors, useAction, validate, type FieldErrors } from '../forms/forms';
import type { AppScreen } from '../navigation/types';
import { useApi } from '../services';
import { colors, space } from '../theme';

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
      navigation.replace('GroupDetail', { groupId: group.id, name: group.name });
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
      <Text style={styles.label}>Currency</Text>
      <View accessibilityRole="radiogroup" style={styles.chips}>
        {SUPPORTED_CURRENCIES.map((c) => {
          const on = c === currency;
          return (
            <Pressable
              key={c}
              accessibilityRole="radio"
              accessibilityLabel={c}
              accessibilityState={{ checked: on }}
              onPress={() => setCurrency(c)}
              style={[styles.chip, on && styles.chipOn]}
            >
              <Text style={[styles.chipText, on && styles.chipTextOn]}>{c}</Text>
            </Pressable>
          );
        })}
      </View>
      <Body muted>The currency cannot be changed later.</Body>
      <Button title="Create group" busy={submit.busy} onPress={() => submit.run()} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: 14, fontWeight: '500', color: colors.text },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s },
  chip: {
    minHeight: 48,
    minWidth: 64,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.card,
  },
  chipOn: { backgroundColor: colors.primary, borderColor: colors.primary },
  chipText: { fontSize: 15, fontWeight: '600', color: colors.text },
  chipTextOn: { color: colors.onPrimary },
});
