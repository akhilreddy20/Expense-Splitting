import type { SupportedCurrency } from './schemas/groups';

const SYMBOL: Record<SupportedCurrency, string> = {
  INR: '₹',
  USD: '$',
  EUR: '€',
  GBP: '£',
  AED: 'AED ',
  SGD: 'S$',
  AUD: 'A$',
  CAD: 'C$',
};

/**
 * What somebody typed, as minor units, or null if it is not an amount. Works on the text: a JavaScript number never
 * exists, so 0.1 stays 0.1. Grouping commas are fine where three digits follow the last one ("1,23,456.70"). A single
 * comma with one or two digits behind it is a decimal comma ("12,50"), because some keyboards have no dot.
 */
export function parseMoney(text: string): bigint | null {
  const compact = text.replace(/\s/g, '');
  const decimalComma = /^(\d+),(\d{1,2})$/.exec(compact);
  const plain = decimalComma ? `${decimalComma[1]}.${decimalComma[2]}` : compact;
  const match = /^(\d+|\d{1,3}(?:,\d{2,3})*,\d{3})(?:\.(\d{0,2}))?$/.exec(plain);
  if (!match) return null;
  const whole = match[1]!.replace(/,/g, '');
  if (whole.length > 15) return null; // far above any allowed amount
  return BigInt(whole) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
}

/** Indian grouping for rupees (1,23,456.70), groups of three for the rest (123,456.70). */
export function formatMoney(
  minor: bigint,
  currency: SupportedCurrency,
  options: { sign?: boolean } = {},
): string {
  const abs = minor < 0n ? -minor : minor;
  const whole = (abs / 100n).toString();
  const cents = (abs % 100n).toString().padStart(2, '0');
  const tail = whole.slice(-3);
  const head = whole.slice(0, -3);
  const size = currency === 'INR' ? 2 : 3;
  const groups: string[] = [];
  for (let end = head.length; end > 0; end -= size)
    groups.unshift(head.slice(Math.max(0, end - size), end));
  const sign = minor < 0n ? '-' : options.sign && minor > 0n ? '+' : '';
  return `${sign}${SYMBOL[currency]}${[...groups, tail].join(',')}.${cents}`;
}
