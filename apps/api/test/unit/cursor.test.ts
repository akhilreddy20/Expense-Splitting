import { decodeCursor, encodeCursor } from '../../src/lib/cursor';

describe('cursor', () => {
  it('round-trips and is safe in a URL', () => {
    const c = { expenseDate: '2026-12-31', firstSeq: '42' };
    expect(encodeCursor(c)).toMatch(/^[\w-]+$/);
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
  });
});
