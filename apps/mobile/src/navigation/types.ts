import type { NativeStackScreenProps } from '@react-navigation/native-stack';

export type AuthStackParams = {
  Login: { email?: string } | undefined;
  Register: undefined;
};
export type AppStackParams = {
  Groups: undefined;
  CreateGroup: undefined;
  JoinGroup: undefined;
  GroupDetail: { groupId: string; name: string };
  Settings: undefined;
};
export type AuthScreen<T extends keyof AuthStackParams> = NativeStackScreenProps<
  AuthStackParams,
  T
>;
export type AppScreen<T extends keyof AppStackParams> = NativeStackScreenProps<AppStackParams, T>;
