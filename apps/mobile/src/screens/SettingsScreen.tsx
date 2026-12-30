import React from 'react';
import { Alert } from 'react-native';
import { Body, Button, Card, ErrorBanner, Heading, Screen } from '../components/ui';
import { useAction } from '../forms/forms';
import { useApi, useSession } from '../services';

export function SettingsScreen() {
  const api = useApi();
  const session = useSession();
  const logout = useAction(api.logout);
  const everywhere = useAction(api.logoutEverywhere);
  const busy = logout.busy || everywhere.busy;

  return (
    <Screen>
      <ErrorBanner error={everywhere.error} />
      {session.status === 'authenticated' ? (
        <Card>
          <Heading>{session.user.displayName}</Heading>
          <Body muted>{session.user.email}</Body>
        </Card>
      ) : null}
      <Button
        title="Sign out"
        variant="secondary"
        busy={logout.busy}
        disabled={busy}
        onPress={() => logout.run()}
      />
      <Button
        title="Sign out on all devices"
        variant="danger"
        busy={everywhere.busy}
        disabled={busy}
        onPress={() =>
          Alert.alert(
            'Sign out on all devices?',
            'Every phone signed in to this account will have to sign in again.',
            [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Sign out everywhere',
                style: 'destructive',
                onPress: () => everywhere.run(),
              },
            ],
          )
        }
      />
      <Body muted>Other devices can stay signed in for up to 15 minutes.</Body>
    </Screen>
  );
}
