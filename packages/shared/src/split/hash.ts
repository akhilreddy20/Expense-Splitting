/**
 * Decides who gets the odd paisa, so it must give the same answer on the server and on the phone (no Node or browser
 * crypto). FNV-1a, 32 bit, followed by the MurmurHash3 finalizer: FNV alone hardly mixes the last characters, and with
 * similar user ids one of three people got the odd paisa half of the time. Fairness, not security. ADR-015.
 */
export function tieHash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}
