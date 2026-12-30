import type { CreateInviteResponse } from '@splitledger/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { Share, StyleSheet, Text } from 'react-native';
import { Body, Button, Card, ErrorBanner, Heading } from '../components/ui';
import { useAction } from '../forms/forms';
import { useApi } from '../services';
import { colors } from '../theme';

const day = (iso: string) => new Date(iso).toLocaleDateString();

/** Owners only. The server shows a code exactly once, so it lives in this component's state and is never cached. */
export function InviteSection({ groupId, groupName }: { groupId: string; groupName: string }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const key = ['groups', groupId, 'invites'];
  const invites = useQuery({ queryKey: key, queryFn: () => api.listInvites(groupId) });
  const [created, setCreated] = useState<CreateInviteResponse | null>(null);

  const create = useAction(async () => {
    setCreated(await api.createInvite(groupId));
    void queryClient.invalidateQueries({ queryKey: key });
  });
  const revoke = useAction(async (id: string) => {
    await api.revokeInvite(groupId, id);
    if (created?.id === id) setCreated(null);
    await queryClient.invalidateQueries({ queryKey: key });
  });
  const share = useAction(async () => {
    if (created)
      await Share.share({
        message: `Join "${groupName}" on SplitLedger with this code: ${created.code}`,
      });
  });

  return (
    <Card>
      <Heading>Invite people</Heading>
      <ErrorBanner error={create.error ?? revoke.error ?? invites.error} />
      {created ? (
        <>
          <Text selectable accessibilityLabel={`Invite code ${created.code}`} style={styles.code}>
            {created.code}
          </Text>
          <Body muted>
            {`Works for ${created.maxUses} people until ${day(created.expiresAt)}. Share it now: it is shown only once.`}
          </Body>
          <Button title="Share code" busy={share.busy} onPress={() => share.run()} />
        </>
      ) : null}
      <Button
        title={created ? 'Create another code' : 'Create invite code'}
        variant={created ? 'secondary' : 'primary'}
        busy={create.busy}
        onPress={() => create.run()}
      />
      {invites.data?.map((i) => (
        <React.Fragment key={i.id}>
          <Body muted>
            {`Code from ${day(i.createdAt)}: used ${i.useCount}${i.maxUses === null ? '' : ` of ${i.maxUses}`} times, until ${day(i.expiresAt)}`}
          </Body>
          <Button
            title="Turn off code"
            label={`Turn off code from ${day(i.createdAt)}`}
            variant="danger"
            disabled={revoke.busy}
            onPress={() => revoke.run(i.id)}
          />
        </React.Fragment>
      ))}
    </Card>
  );
}

const styles = StyleSheet.create({
  code: {
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: 2,
    textAlign: 'center',
    color: colors.text,
  },
});
