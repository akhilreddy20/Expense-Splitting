import fc from 'fast-check';
import { MAX_AMOUNT_MINOR, minorToWire, positiveMinorSchema, signedMinorSchema } from './money';

describe('money wire format', () => {
  it('parses the cap and rejects cap + 1', () => {
    expect(positiveMinorSchema.parse('100000000000')).toBe(MAX_AMOUNT_MINOR);
    expect(positiveMinorSchema.safeParse('100000000001').success).toBe(false);
  });

  it('rejects zero, negatives, decimals, leading zeros, exponents and JSON numbers', () => {
    for (const bad of ['0', '-1', '1.5', '01', '1e3', ' 1', '']) {
      expect(positiveMinorSchema.safeParse(bad).success).toBe(false);
    }
    expect(positiveMinorSchema.safeParse(100).success).toBe(false);
  });

  it('keeps exactness beyond Number.MAX_SAFE_INTEGER for signed balances', () => {
    const beyondSafe = '9007199254740993';
    expect(Number(beyondSafe).toString()).not.toBe(beyondSafe); // proves a JS number would corrupt it
    expect(signedMinorSchema.parse(beyondSafe)).toBe(9007199254740993n);
    expect(minorToWire(signedMinorSchema.parse(beyondSafe))).toBe(beyondSafe);
  });

  it('round-trips any signed 18-digit amount (property)', () => {
    fc.assert(
      fc.property(fc.bigInt({ min: -(10n ** 18n) + 1n, max: 10n ** 18n - 1n }), (n) => {
        expect(signedMinorSchema.parse(minorToWire(n))).toBe(n);
      }),
    );
  });
});
