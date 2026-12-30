import { registerRequestSchema } from '@splitledger/shared';
import React, { useState } from 'react';
import { ApiError } from '../api/errors';
import { Body, Button, ErrorBanner, Field, Screen } from '../components/ui';
import { deviceLabel } from '../deviceLabel';
import { serverFieldErrors, useAction, validate, type FieldErrors } from '../forms/forms';
import type { AuthScreen } from '../navigation/types';
import { useApi } from '../services';

export function RegisterScreen({ navigation }: AuthScreen<'Register'>) {
  const api = useApi();
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});

  const submit = useAction(async () => {
    const form = validate(registerRequestSchema, {
      displayName,
      email,
      password,
      deviceLabel: deviceLabel(),
    });
    setErrors(form.ok ? {} : form.errors);
    if (!form.ok) return;
    try {
      await api.register(form.data);
    } catch (err) {
      setErrors(serverFieldErrors(err));
      throw err;
    }
  });
  const taken = submit.error instanceof ApiError && submit.error.code === 'EMAIL_TAKEN';

  return (
    <Screen>
      <ErrorBanner error={submit.error} />
      {taken ? (
        <Button
          title="Sign in instead"
          variant="secondary"
          onPress={() => navigation.navigate('Login', { email })}
        />
      ) : null}
      <Field
        label="Your name"
        value={displayName}
        onChangeText={setDisplayName}
        error={errors.displayName}
        autoComplete="name"
        autoCapitalize="words"
      />
      <Field
        label="Email"
        value={email}
        onChangeText={setEmail}
        error={errors.email}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
      />
      <Field
        label="Password"
        value={password}
        onChangeText={setPassword}
        error={errors.password}
        secureTextEntry={!visible}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="new-password"
      />
      <Body muted>At least 10 characters. A short sentence works well.</Body>
      <Button
        title={visible ? 'Hide password' : 'Show password'}
        variant="secondary"
        onPress={() => setVisible((v) => !v)}
      />
      <Button title="Create account" busy={submit.busy} onPress={() => submit.run()} />
    </Screen>
  );
}
