import * as Keychain from 'react-native-keychain';
import type { SessionStorage } from './session';

const SERVICE = 'com.splitledger.session';

/** Android Keystore. One entry holds the whole session, so a rotation can never be stored half. */
export const keychainStorage: SessionStorage = {
  async read() {
    const entry = await Keychain.getGenericPassword({ service: SERVICE });
    return entry ? entry.password : null;
  },
  async write(blob) {
    const ok = await Keychain.setGenericPassword('session', blob, { service: SERVICE });
    if (!ok) throw new Error('Keychain refused the session');
  },
  async clear() {
    await Keychain.resetGenericPassword({ service: SERVICE });
  },
};
