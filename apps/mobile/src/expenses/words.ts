import {
  formatMoney,
  type Category,
  type ChangedPart,
  type ExpenseListItem,
  type SplitType,
  type SupportedCurrency,
} from '@splitledger/shared';

export const CATEGORY: Record<Category, { icon: string; name: string }> = {
  food: { icon: '🍽️', name: 'Food' },
  groceries: { icon: '🛒', name: 'Groceries' },
  travel: { icon: '🚕', name: 'Travel' },
  stay: { icon: '🏨', name: 'Stay' },
  home: { icon: '🏠', name: 'Home' },
  fun: { icon: '🎉', name: 'Fun' },
  shopping: { icon: '🛍️', name: 'Shopping' },
  other: { icon: '📦', name: 'Other' },
};
export const NO_CATEGORY_ICON = '🧾';

export const SPLIT_NAME: Record<SplitType, string> = {
  equal: 'Equally',
  exact: 'Amounts',
  percentage: 'Percent',
  shares: 'Shares',
};

const CHANGED: Record<ChangedPart, string> = {
  description: 'description',
  category: 'category',
  date: 'date',
  amount: 'amount',
  payers: 'who paid',
  split: 'the split',
};

/** "a", "a and b", "a, b and c" */
export function list(words: readonly string[]): string {
  if (words.length < 2) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
}

export const changedText = (parts: readonly ChangedPart[]) => list(parts.map((p) => CHANGED[p]));

export type Tone = 'plus' | 'minus' | 'none';
export const toneOf = (minor: bigint): Tone =>
  minor > 0n ? 'plus' : minor < 0n ? 'minus' : 'none';
const abs = (n: bigint) => (n < 0n ? -n : n);

/** The colour never carries the meaning alone: the words say it too. */
export function balanceText(
  minor: bigint,
  currency: SupportedCurrency,
  who: 'you' | 'other',
): string {
  if (minor === 0n) return who === 'you' ? 'You are settled up' : 'settled up';
  const amount = formatMoney(abs(minor), currency);
  if (who === 'you') return minor > 0n ? `You get back ${amount}` : `You owe ${amount}`;
  return minor > 0n ? `gets back ${amount}` : `owes ${amount}`;
}

/** What this expense means for me. */
export function myPart(item: ExpenseListItem, currency: SupportedCurrency) {
  const net = item.yourPaidMinor - item.yourOwedMinor;
  const amount = formatMoney(abs(net), currency);
  if (net > 0n) return { tone: 'plus' as const, text: `you lent ${amount}` };
  if (net < 0n) return { tone: 'minus' as const, text: `you owe ${amount}` };
  return { tone: 'none' as const, text: item.yourPaidMinor > 0n ? 'you are even' : 'not involved' };
}

export function paidText(item: ExpenseListItem, currency: SupportedCurrency): string {
  const total = formatMoney(item.totalMinor, currency);
  if (item.payerCount === 1) {
    return `${item.yourPaidMinor > 0n ? 'You' : item.payerNames[0]} paid ${total}`;
  }
  const others = item.payerCount - item.payerNames.length;
  const more = others > 0 ? [`${others} more`] : [];
  return `${list([...item.payerNames, ...more])} paid ${total}`;
}

/** "₹0.50 left to assign". `left` is null while there is no total. */
export function leftText(left: bigint | null, unit: SupportedCurrency | '%'): string {
  if (left === null) return 'Enter the total first.';
  if (left === 0n) return 'Everything is assigned.';
  const value = abs(left);
  const text =
    unit === '%'
      ? `${value / 100n}.${(value % 100n).toString().padStart(2, '0')}%`
      : formatMoney(value, unit);
  return left > 0n ? `${text} left to assign` : `${text} too much`;
}
