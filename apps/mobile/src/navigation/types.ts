import type { NativeStackScreenProps } from '@react-navigation/native-stack';

export type AuthStackParams = {
  Login: { email?: string } | undefined;
  Register: undefined;
};
export type AppStackParams = {
  Groups: undefined;
  CreateGroup: undefined;
  JoinGroup: undefined;
  Group: { groupId: string; name: string };
  GroupInfo: { groupId: string };
  Balances: { groupId: string };
  /** `alreadySaved`: the form found out that its first attempt had worked after all. */
  ExpenseDetail: { groupId: string; expenseKey: string; alreadySaved?: boolean };
  /** Without a key: a new expense. */
  ExpenseForm: { groupId: string; expenseKey?: string };
  Settings: undefined;
};
export type AuthScreen<T extends keyof AuthStackParams> = NativeStackScreenProps<
  AuthStackParams,
  T
>;
/** The form is a small stack of its own, so its pages can share what was typed. */
export type FormStackParams = { Form: undefined; Payers: undefined; Split: undefined };
export type FormScreenProps<T extends keyof FormStackParams> = NativeStackScreenProps<
  FormStackParams,
  T
>;
export type AppScreen<T extends keyof AppStackParams> = NativeStackScreenProps<AppStackParams, T>;
