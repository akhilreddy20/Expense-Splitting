import { z } from 'zod';

/**
 * False for control characters (PostgreSQL text cannot hold NUL) and for half of a surrogate pair (jsonb rejects it).
 * A loop, not a regex: the mobile engine does not support Unicode property escapes everywhere.
 */
function isStorable(text: string): boolean {
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    if (c < 0x20 || (c >= 0x7f && c <= 0x9f) || (c >= 0xd800 && c <= 0xdfff)) return false;
  }
  return true;
}

/** One line of human text: trimmed, 1 to max characters, only characters every store can hold. Emoji are fine. */
export const singleLineText = (max: number) =>
  z.string().trim().min(1).max(max).refine(isStorable, 'Contains characters that are not allowed.');
