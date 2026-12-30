import { updateGroupRequestSchema, type GroupDto, type MemberDto } from '@splitledger/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { Alert, RefreshControl, StyleSheet, Text, View } from 'react-native';
import {
  Body,
  Button,
  Card,
  ErrorBanner,
  Field,
  Heading,
  LoadError,
  Loading,
  Notice,
  Screen,
} from '../components/ui';
import { usePullToRefresh } from '../components/usePullToRefresh';
import { useAction, validate, type FieldErrors } from '../forms/forms';
import type { AppScreen } from '../navigation/types';
import { useApi, useUserId } from '../services';
import { colors, space } from '../theme';
import { InviteSection } from './InviteSection';

const confirm = (title: string, message: string, action: string, onYes: () => void) =>
  Alert.alert(title, message, [
    { text: 'Cancel', style: 'cancel' },
    { text: action, style: 'destructive', onPress: onYes },
  ]);

export function GroupDetailScreen({ route, navigation }: AppScreen<'GroupDetail'>) {
  const { groupId } = route.params;
  const api = useApi();
  const queryClient = useQueryClient();
  const group = useQuery({ queryKey: ['groups', groupId], queryFn: () => api.getGroup(groupId) });
  const pull = usePullToRefresh(() =>
    queryClient.invalidateQueries({ queryKey: ['groups', groupId] }),
  );

  const goneFromGroup = () => {
    navigation.popTo('Groups');
    queryClient.removeQueries({ queryKey: ['groups', groupId] });
    void queryClient.invalidateQueries({ queryKey: ['groups'], exact: true });
  };

  if (group.isPending) return <Loading />;
  if (!group.data) return <LoadError error={group.error} onRetry={() => void group.refetch()} />;
  const g = group.data;
  const owner = g.myRole === 'owner';
  const active = g.archivedAt === null;
  return (
    <Screen refreshControl={<RefreshControl {...pull} />}>
      <ErrorBanner error={group.error} />
      {active ? null : <Notice>This group is archived. You can still see it, or leave it.</Notice>}
      <Header
        group={g}
        canEdit={owner && active}
        onRenamed={(name) => navigation.setOptions({ title: name })}
      />
      <MembersSection group={g} onLeft={goneFromGroup} />
      {owner && active ? <InviteSection groupId={g.id} groupName={g.name} /> : null}
      {owner && active ? <ArchiveButton group={g} /> : null}
    </Screen>
  );
}

function Header(props: { group: GroupDto; canEdit: boolean; onRenamed: (name: string) => void }) {
  const { group } = props;
  const api = useApi();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(group.name);
  const [errors, setErrors] = useState<FieldErrors>({});
  const save = useAction(async () => {
    const form = validate(updateGroupRequestSchema, { name });
    setErrors(form.ok ? {} : form.errors);
    if (!form.ok) return;
    const updated = await api.renameGroup(group.id, form.data.name);
    queryClient.setQueryData(['groups', group.id], updated);
    void queryClient.invalidateQueries({ queryKey: ['groups'], exact: true });
    props.onRenamed(updated.name);
    setEditing(false);
  });

  if (editing) {
    return (
      <Card>
        <ErrorBanner error={save.error} />
        <Field label="Group name" value={name} onChangeText={setName} error={errors.name} />
        <Button title="Save" busy={save.busy} onPress={() => save.run()} />
        <Button
          title="Cancel"
          variant="secondary"
          disabled={save.busy}
          onPress={() => setEditing(false)}
        />
      </Card>
    );
  }
  return (
    <Card>
      <Heading>{group.name}</Heading>
      <Body muted>{`All amounts in ${group.currency}`}</Body>
      {props.canEdit ? (
        <Button
          title="Rename"
          variant="secondary"
          onPress={() => {
            setName(group.name);
            setErrors({});
            setEditing(true);
          }}
        />
      ) : null}
    </Card>
  );
}

function MembersSection({ group, onLeft }: { group: GroupDto; onLeft: () => void }) {
  const api = useApi();
  const me = useUserId();
  const queryClient = useQueryClient();
  const members = useQuery({
    queryKey: ['groups', group.id, 'members'],
    queryFn: () => api.listMembers(group.id),
  });
  // Every change can also change my own role and the member count, so refresh the whole group.
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['groups'] });
  const change = useAction(async (work: () => Promise<unknown>) => {
    await work();
    await refresh();
  });
  const leave = useAction(async () => {
    await api.removeMember(group.id, me);
    onLeft();
  });

  const manage = group.myRole === 'owner' && group.archivedAt === null;
  return (
    <Card>
      <Heading>Members</Heading>
      <ErrorBanner error={change.error ?? leave.error ?? members.error} />
      {members.isPending ? <Loading /> : null}
      {members.data?.map((m) => (
        <MemberRow
          key={m.userId}
          member={m}
          isMe={m.userId === me}
          canManage={manage}
          busy={change.busy}
          onRole={(role) => change.run(() => api.changeRole(group.id, m.userId, role))}
          onRemove={() =>
            confirm(
              `Remove ${m.displayName}?`,
              'They lose access immediately. You can invite them again.',
              'Remove',
              () => change.run(() => api.removeMember(group.id, m.userId)),
            )
          }
        />
      ))}
      <Button
        title="Leave group"
        variant="danger"
        busy={leave.busy}
        onPress={() =>
          confirm('Leave this group?', 'You need a new invite code to come back.', 'Leave', () =>
            leave.run(),
          )
        }
      />
    </Card>
  );
}

function MemberRow(props: {
  member: MemberDto;
  isMe: boolean;
  canManage: boolean;
  busy: boolean;
  onRole: (role: 'owner' | 'member') => void;
  onRemove: () => void;
}) {
  const { member: m } = props;
  const next = m.role === 'owner' ? 'member' : 'owner';
  return (
    <View style={styles.member}>
      <Text style={styles.memberName}>
        {m.displayName}
        {props.isMe ? ' (you)' : ''}
      </Text>
      <Body muted>{m.role === 'owner' ? 'Owner' : 'Member'}</Body>
      {props.canManage && !props.isMe ? (
        <View style={styles.memberActions}>
          <Button
            title={next === 'owner' ? 'Make owner' : 'Make member'}
            label={`Make ${m.displayName} ${next === 'owner' ? 'an owner' : 'a member'}`}
            variant="secondary"
            disabled={props.busy}
            onPress={() => props.onRole(next)}
          />
          <Button
            title="Remove"
            label={`Remove ${m.displayName}`}
            variant="danger"
            disabled={props.busy}
            onPress={props.onRemove}
          />
        </View>
      ) : null}
    </View>
  );
}

function ArchiveButton({ group }: { group: GroupDto }) {
  const api = useApi();
  const queryClient = useQueryClient();
  const archive = useAction(async () => {
    await api.archiveGroup(group.id);
    await queryClient.invalidateQueries({ queryKey: ['groups'] });
  });
  return (
    <>
      <ErrorBanner error={archive.error} />
      <Button
        title="Archive group"
        variant="danger"
        busy={archive.busy}
        onPress={() =>
          confirm(
            'Archive this group?',
            'Nobody can change it afterwards. This cannot be undone.',
            'Archive',
            () => archive.run(),
          )
        }
      />
    </>
  );
}

const styles = StyleSheet.create({
  member: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 12, gap: space.xs },
  memberName: { fontSize: 16, fontWeight: '500', color: colors.text },
  memberActions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s, marginTop: space.xs },
});
