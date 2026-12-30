import React from 'react';
import { Pressable, StyleSheet, Text, TextInput } from 'react-native';
import { PersonRow } from '../../components/ui';
import { colors } from '../../theme';

/** One person to choose: a radio button (one payer) or a tick (who shares). */
export function ChoiceRow(props: {
  role: 'radio' | 'checkbox';
  name: string;
  note?: string;
  on: boolean;
  onPress: () => void;
}) {
  const mark = props.role === 'radio' ? (props.on ? '◉' : '○') : props.on ? '☑' : '☐';
  return (
    <Pressable
      accessibilityRole={props.role}
      accessibilityLabel={props.name}
      accessibilityState={{ checked: props.on }}
      onPress={props.onPress}
      style={({ pressed }) => pressed && styles.pressed}
    >
      <PersonRow name={props.name} note={props.note}>
        <Text style={[styles.mark, props.on && styles.markOn]}>{mark}</Text>
      </PersonRow>
    </Pressable>
  );
}

/** One person with a number to type. */
export function AmountRow(props: {
  name: string;
  label: string;
  note?: string;
  unit?: string;
  whole?: boolean;
  value: string;
  bad: boolean;
  onChange: (text: string) => void;
}) {
  return (
    <PersonRow name={props.name} note={props.bad ? 'This cannot be read.' : props.note}>
      <TextInput
        accessibilityLabel={props.label}
        value={props.value}
        onChangeText={props.onChange}
        keyboardType={props.whole ? 'number-pad' : 'decimal-pad'}
        placeholder={props.whole ? '0' : '0.00'}
        placeholderTextColor={colors.muted}
        maxLength={props.whole ? 4 : 20}
        style={[styles.input, props.bad && styles.bad]}
      />
      {props.unit ? <Text style={styles.unit}>{props.unit}</Text> : null}
    </PersonRow>
  );
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.6 },
  mark: { fontSize: 24, color: colors.muted },
  markOn: { color: colors.primary },
  input: {
    minHeight: 48,
    width: 120, // fixed: a growing input would squeeze the name
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    fontSize: 16,
    textAlign: 'right',
    color: colors.text,
    backgroundColor: colors.card,
  },
  bad: { borderColor: colors.danger },
  unit: { fontSize: 16, color: colors.muted },
});
