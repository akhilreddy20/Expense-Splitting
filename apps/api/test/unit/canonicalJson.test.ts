import { canonicalJson } from '../../src/lib/canonicalJson';

describe('canonicalJson', () => {
  it('ignores key order at every depth, and keeps array order', () => {
    expect(canonicalJson({ b: { y: 1, x: 2 }, a: [2, 1] })).toBe('{"a":[2,1],"b":{"x":2,"y":1}}');
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });

  it('writes amounts as strings, leaves out undefined, keeps null', () => {
    expect(canonicalJson({ a: 100000000000n, b: undefined, c: null, d: 'x"' })).toBe(
      '{"a":"100000000000","c":null,"d":"x\\""}',
    );
    expect(canonicalJson(undefined)).toBe('null');
  });
});
