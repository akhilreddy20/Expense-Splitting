import type { GroupDto } from '@splitledger/shared';
import { useQuery } from '@tanstack/react-query';
import React from 'react';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Body, Button, ErrorBanner, LoadError, Loading } from '../components/ui';
import { usePullToRefresh } from '../components/usePullToRefresh';
import type { AppScreen } from '../navigation/types';
import { useApi } from '../services';
import { colors, space } from '../theme';

export function GroupsScreen({ navigation }: AppScreen<'Groups'>) {
  const api = useApi();
  const groups = useQuery({ queryKey: ['groups'], queryFn: api.listGroups });
  const pull = usePullToRefresh(() => groups.refetch());

  if (groups.isPending) return <Loading />;
  // With data already on screen a failed refresh only adds a banner.
  if (!groups.data) return <LoadError error={groups.error} onRetry={() => groups.refetch()} />;
  return (
    <SafeAreaView style={styles.fill} edges={['bottom', 'left', 'right']}>
      <FlatList
        data={groups.data}
        keyExtractor={(g) => g.id}
        contentContainerStyle={styles.list}
        refreshControl={<RefreshControl {...pull} />}
        ListHeaderComponent={<ErrorBanner error={groups.error} />}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Body>No groups yet.</Body>
            <Body muted>Create one, or join with a code from a friend.</Body>
          </View>
        }
        renderItem={({ item }) => (
          <GroupRow
            group={item}
            onPress={() =>
              navigation.navigate('GroupDetail', { groupId: item.id, name: item.name })
            }
          />
        )}
      />
      <View style={styles.actions}>
        <Button title="Create a group" onPress={() => navigation.navigate('CreateGroup')} />
        <Button
          title="Join with a code"
          variant="secondary"
          onPress={() => navigation.navigate('JoinGroup')}
        />
      </View>
    </SafeAreaView>
  );
}

function GroupRow({ group, onPress }: { group: GroupDto; onPress: () => void }) {
  const people = group.memberCount === 1 ? '1 member' : `${group.memberCount} members`;
  const details = [group.currency, people, group.archivedAt ? 'archived' : null]
    .filter(Boolean)
    .join(' · ');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${group.name}, ${details}`}
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.pressed]}
    >
      <Text style={styles.name} numberOfLines={2}>
        {group.name}
      </Text>
      <Body muted>{details}</Body>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.background },
  list: { padding: space.m, gap: space.s, flexGrow: 1 },
  empty: { alignItems: 'center', gap: space.s, paddingVertical: space.l * 2 },
  row: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.m,
    gap: space.xs,
  },
  pressed: { opacity: 0.6 },
  name: { fontSize: 17, fontWeight: '600', color: colors.text },
  actions: { padding: space.m, gap: space.s },
});
