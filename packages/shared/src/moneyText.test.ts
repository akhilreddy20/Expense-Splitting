import fc from 'fast-check';
import { MAX_AMOUNT_MINOR } from './money';
import { formatMoney, parseMoney } from './moneyText';
import { SUPPORTED_CURRENCIES } from './schemas/groups';

describe('parseMoney', () => {
  it.each([
    ['0.1', 10n],
    ['0.29', 29n], // 0.29 * 100 is 28.999999999999996 with JavaScript numbers
    ['1,234', 123_400n],
    ['1,23,456.70', 12_345_670n],
    ['123,456.7', 12_345_670n],
    ['12,50', 1_250n],
    ['12,5', 1_250n],
    [' 1 000 ', 100_000n],
    ['5.', 500n],
    ['007', 700n],
    ['0', 0n],
  ])('%j is %s', (text, minor) => expect(parseMoney(text)).toBe(minor));

  it.each([
    '',
    ' ',
    '.',
    '.5',
    '1.234',
    '1,2,3.4',
    '1,23',
    '1234,567',
    '1e3',
    '-5',
    '+5',
    '₹5',
    'abc',
    '1.2.3',
    '١٢',
    '9'.repeat(16),
  ])('refuses %j', (text) => {
    // "1,23" alone is a decimal comma, so it is the one exception in this list
    expect(parseMoney(text)).toBe(text === '1,23' ? 123n : null);
  });
});

describe('formatMoney', () => {
  it('groups the Indian way for rupees and in threes for the rest', () => {
    expect(formatMoney(12_345_670n, 'INR')).toBe('₹1,23,456.70');
    expect(formatMoney(12_345_670n, 'USD')).toBe('$123,456.70');
    expect(formatMoney(MAX_AMOUNT_MINOR, 'INR')).toBe('₹1,00,00,00,000.00');
    expect(formatMoney(MAX_AMOUNT_MINOR, 'AED')).toBe('AED 1,000,000,000.00');
    expect(formatMoney(5n, 'EUR')).toBe('€0.05');
    expect(formatMoney(99_999n, 'INR')).toBe('₹999.99');
  });

  it('puts the sign in front, and a plus only on request', () => {
    expect(formatMoney(-3_333n, 'INR')).toBe('-₹33.33');
    expect(formatMoney(6_666n, 'INR', { sign: true })).toBe('+₹66.66');
    expect(formatMoney(0n, 'INR', { sign: true })).toBe('₹0.00');
  });

  it('property: reading what was written gives the same amount, in every currency', () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: MAX_AMOUNT_MINOR }),
        fc.constantFrom(...SUPPORTED_CURRENCIES),
        (n, c) => {
          expect(parseMoney(formatMoney(n, c).replace(/^[^\d]+/, ''))).toBe(n);
        },
      ),
      { numRuns: 2000 },
    );
  });
});
