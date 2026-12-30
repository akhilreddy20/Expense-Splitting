import { NavigationContainer, DefaultTheme } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import React from 'react';
import { Pressable, StyleSheet, Text } from 'react-native';
import { Loading } from '../components/ui';
import { CreateGroupScreen } from '../screens/CreateGroupScreen';
import { GroupDetailScreen } from '../screens/GroupDetailScreen';
import { GroupsScreen } from '../screens/GroupsScreen';
import { JoinGroupScreen } from '../screens/JoinGroupScreen';
import { LoginScreen } from '../screens/LoginScreen';
import { RegisterScreen } from '../screens/RegisterScreen';
import { SettingsScreen } from '../screens/SettingsScreen';
import { useSession } from '../services';
import { colors } from '../theme';
import type { AppStackParams, AuthStackParams } from './types';

const AuthStack = createNativeStackNavigator<AuthStackParams>();
const AppStack = createNativeStackNavigator<AppStackParams>();

const theme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    primary: colors.primary,
    background: colors.background,
    text: colors.text,
  },
};

/** The session decides which stack exists. Signing out removes every signed-in screen from memory. */
export function RootNavigator() {
  const session = useSession();
  if (session.status === 'booting') return <Loading />;
  return (
    <NavigationContainer theme={theme}>
      {session.status === 'authenticated' ? (
        <AppStack.Navigator>
          <AppStack.Screen
            name="Groups"
            component={GroupsScreen}
            options={({ navigation }) => ({
              title: 'Your groups',
              headerRight: () => (
                <Pressable
                  accessibilityRole="button"
                  hitSlop={12}
                  onPress={() => navigation.navigate('Settings')}
                >
                  <Text style={styles.link}>Account</Text>
                </Pressable>
              ),
            })}
          />
          <AppStack.Screen
            name="CreateGroup"
            component={CreateGroupScreen}
            options={{ title: 'New group' }}
          />
          <AppStack.Screen
            name="JoinGroup"
            component={JoinGroupScreen}
            options={{ title: 'Join a group' }}
          />
          <AppStack.Screen
            name="GroupDetail"
            component={GroupDetailScreen}
            options={({ route }) => ({ title: route.params.name })}
          />
          <AppStack.Screen
            name="Settings"
            component={SettingsScreen}
            options={{ title: 'Account' }}
          />
        </AppStack.Navigator>
      ) : (
        <AuthStack.Navigator>
          <AuthStack.Screen
            name="Login"
            component={LoginScreen}
            options={{ title: 'SplitLedger' }}
          />
          <AuthStack.Screen
            name="Register"
            component={RegisterScreen}
            options={{ title: 'Create an account' }}
          />
        </AuthStack.Navigator>
      )}
    </NavigationContainer>
  );
}

const styles = StyleSheet.create({
  link: { color: colors.primary, fontSize: 16, fontWeight: '600' },
});
