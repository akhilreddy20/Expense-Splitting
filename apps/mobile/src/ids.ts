/** From `react-native-get-random-values` on the phone (index.js), built in elsewhere. Typed here, React Native does not. */
interface SecureRandom {
  getRandomValues(bytes: Uint8Array): Uint8Array;
}

/** A random UUID (version 4). Ids are made on the phone, so that a repeated request is recognisable. */
export function newId(): string {
  const { crypto } = globalThis as unknown as { crypto: SecureRandom };
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}
