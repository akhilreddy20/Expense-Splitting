/**
 * Development: the phone's own port 3000 is forwarded to this PC by `adb reverse` (npm run ports). That works the same
 * for an emulator and a USB phone, so there is no IP address to edit.
 * Release: set when the API is deployed. `.invalid` never resolves, so a forgotten value fails instead of leaking.
 */
export const API_BASE_URL = __DEV__ ? 'http://localhost:3000' : 'https://api.splitledger.invalid';
