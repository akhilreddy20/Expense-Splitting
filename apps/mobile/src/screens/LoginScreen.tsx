import { loginRequestSchema } from '@splitledger/shared';
import React, { useState } from 'react';
import { Button, ErrorBanner, Field, Notice, Screen } from '../components/ui';
import { deviceLabel } from '../deviceLabel';
import { useAction, validate, type FieldErrors } from '../forms/forms';
import type { AuthScreen } from '../navigation/types';
import { useApi, useSession } from '../services';

export function LoginScreen({ navigation, route }: AuthScreen<'Login'>) {
  const api = useApi();
  const session = useSession();
  const [email, setEmail] = useState(route.params?.email ?? '');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});

  const submit = useAction(async () => {
    const form = validate(loginRequestSchema, { email, password, deviceLabel: deviceLabel() });
    // "10 to 128 characters" is a rule for new passwords. Here an empty one is the only thing to complain about.
    setErrors(
      form.ok ? {} : { ...form.errors, password: password ? undefined : 'Enter your password.' },
    );
    if (form.ok) await api.login(form.data);
  });

  return (
    <Screen>
      {session.status === 'anonymous' && session.notice ? <Notice>{session.notice}</Notice> : null}
      <ErrorBanner error={submit.error} />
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
        secureTextEntry
        autoCapitalize="none"
        autoComplete="current-password"
        onSubmitEditing={() => submit.run()}
      />
      <Button title="Sign in" busy={submit.busy} onPress={() => submit.run()} />
      <Button
        title="Create an account"
        variant="secondary"
        disabled={submit.busy}
        onPress={() => navigation.navigate('Register')}
      />
    </Screen>
  );
}
