import React, { type ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type RefreshControlProps,
  type TextInputProps,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { errorText } from '../api/errors';
import { colors, space } from '../theme';

/** A scrolling page. Taps on buttons work while the keyboard is open. */
export function Screen(props: {
  children: ReactNode;
  refreshControl?: React.ReactElement<RefreshControlProps>;
}) {
  return (
    <SafeAreaView style={styles.fill} edges={['bottom', 'left', 'right']}>
      <ScrollView
        contentContainerStyle={styles.page}
        keyboardShouldPersistTaps="handled"
        refreshControl={props.refreshControl}
      >
        {props.children}
      </ScrollView>
    </SafeAreaView>
  );
}

export function Card({ children }: { children: ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}

export function Heading({ children }: { children: ReactNode }) {
  return (
    <Text accessibilityRole="header" style={styles.heading}>
      {children}
    </Text>
  );
}

export function Body({ children, muted }: { children: ReactNode; muted?: boolean }) {
  return <Text style={[styles.body, muted && styles.muted]}>{children}</Text>;
}

export function Button(props: {
  title: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger';
  busy?: boolean;
  disabled?: boolean;
  /** For buttons whose title repeats on the page, for example "Remove" in every row. */
  label?: string;
}) {
  const variant = props.variant ?? 'primary';
  const off = props.busy || props.disabled;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label ?? props.title}
      accessibilityState={{ disabled: !!off, busy: !!props.busy }}
      disabled={off}
      onPress={props.onPress}
      style={({ pressed }) => [
        styles.button,
        variant === 'primary' ? styles.primary : styles.outline,
        (pressed || off) && styles.dim,
      ]}
    >
      {props.busy ? (
        <ActivityIndicator color={variant === 'primary' ? colors.onPrimary : colors.primary} />
      ) : (
        <Text
          style={[
            styles.buttonText,
            {
              color: {
                primary: colors.onPrimary,
                secondary: colors.primary,
                danger: colors.danger,
              }[variant],
            },
          ]}
        >
          {props.title}
        </Text>
      )}
    </Pressable>
  );
}

export function Field(props: TextInputProps & { label: string; error?: string }) {
  const { label, error, ...input } = props;
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={colors.muted}
        {...input}
        style={[styles.input, !!error && styles.inputError]}
      />
      <FieldError text={error} />
    </View>
  );
}

/** A row of choices, one of them active. With `optional`, tapping the active one clears it. */
export function Choices<T extends string>(props: {
  label: string;
  options: readonly { value: T; title: string; label?: string }[];
  value: T | null;
  onChange: (value: T | null) => void;
  optional?: boolean;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{props.label}</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={props.label} style={styles.chips}>
        {props.options.map((o) => {
          const on = o.value === props.value;
          return (
            <Pressable
              key={o.value}
              accessibilityRole="radio"
              accessibilityLabel={o.label ?? o.title}
              accessibilityState={{ checked: on }}
              onPress={() => props.onChange(on && props.optional ? null : o.value)}
              style={[styles.chip, on && styles.chipOn]}
            >
              <Text style={[styles.chipText, on && styles.chipTextOn]}>{o.title}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** Looks like a field, opens something: a picker or another page. */
export function PressField(props: {
  label: string;
  value: string;
  error?: string;
  onPress: () => void;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{props.label}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${props.label}: ${props.value}`}
        onPress={props.onPress}
        style={({ pressed }) => [
          styles.input,
          styles.pressField,
          !!props.error && styles.inputError,
          pressed && styles.dim,
        ]}
      >
        <Text style={[styles.body, styles.grow]}>{props.value}</Text>
        <Text style={styles.chevron}>›</Text>
      </Pressable>
      <FieldError text={props.error} />
    </View>
  );
}

export function FieldError({ text }: { text?: string }) {
  if (!text) return null;
  return (
    <Text accessibilityLiveRegion="polite" style={styles.fieldError}>
      {text}
    </Text>
  );
}

/** A name on the left, an amount or a control on the right. */
export function PersonRow(props: { name: string; note?: string; children?: ReactNode }) {
  return (
    <View style={styles.personRow}>
      <View style={styles.grow}>
        <Text style={styles.body}>{props.name}</Text>
        {props.note ? <Text style={styles.muted}>{props.note}</Text> : null}
      </View>
      {props.children}
    </View>
  );
}

export function Amount({
  children,
  tone,
}: {
  children: ReactNode;
  tone?: 'plus' | 'minus' | 'none';
}) {
  return (
    <Text
      style={[
        styles.amount,
        tone === 'plus' && { color: colors.primary },
        tone === 'minus' && { color: colors.danger },
        tone === 'none' && { color: colors.muted },
      ]}
    >
      {children}
    </Text>
  );
}

export function ErrorBanner({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      style={[styles.banner, styles.bannerError]}
    >
      <Text style={[styles.body, { color: colors.danger }]}>{errorText(error)}</Text>
    </View>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return (
    <View accessibilityLiveRegion="polite" style={[styles.banner, styles.bannerInfo]}>
      <Text style={styles.body}>{children}</Text>
    </View>
  );
}

export function Loading() {
  return (
    <View style={styles.center}>
      <ActivityIndicator accessibilityLabel="Loading" size="large" color={colors.primary} />
    </View>
  );
}

/** Loading failed: say why and offer a way out. */
export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <View style={styles.center}>
      <ErrorBanner error={error} />
      <Button title="Try again" variant="secondary" onPress={onRetry} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: colors.background },
  page: { padding: space.m, gap: space.m },
  card: {
    backgroundColor: colors.card,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.border,
    padding: space.m,
    gap: space.s + space.xs,
  },
  heading: { fontSize: 18, fontWeight: '600', color: colors.text },
  body: { fontSize: 16, color: colors.text },
  muted: { color: colors.muted, fontSize: 14 },
  button: {
    minHeight: 48,
    borderRadius: 10,
    paddingHorizontal: space.m,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primary: { backgroundColor: colors.primary },
  outline: { borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card },
  dim: { opacity: 0.6 },
  buttonText: { fontSize: 16, fontWeight: '600' },
  field: { gap: space.xs },
  label: { fontSize: 14, fontWeight: '500', color: colors.text },
  input: {
    minHeight: 48,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    fontSize: 16,
    color: colors.text,
    backgroundColor: colors.card,
  },
  inputError: { borderColor: colors.danger },
  fieldError: { color: colors.danger, fontSize: 14 },
  grow: { flex: 1 },
  pressField: { flexDirection: 'row', alignItems: 'center', gap: space.s, paddingVertical: 10 },
  chevron: { fontSize: 22, color: colors.muted },
  personRow: { flexDirection: 'row', alignItems: 'center', gap: space.m, minHeight: 48 },
  amount: { fontSize: 16, fontWeight: '600', color: colors.text },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.s },
  chip: {
    minHeight: 48,
    minWidth: 64,
    paddingHorizontal: 12,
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
  banner: { borderRadius: 10, padding: 12 },
  bannerError: { backgroundColor: colors.dangerSoft },
  bannerInfo: { backgroundColor: colors.infoSoft },
  center: { padding: space.l, gap: space.m, justifyContent: 'center' },
});
