import { loadConfig, loadStoreConfig } from '../../src/config';
import { testEnv } from '../helpers/testApp';

describe('config', () => {
  it('names missing secrets without printing values', () => {
    const env = testEnv({ JWT_ACCESS_SECRET: 'too-short-value' });
    expect(() => loadConfig(env)).toThrow(/JWT_ACCESS_SECRET/);
    expect(() => loadConfig(env)).not.toThrow(/too-short-value/);
  });

  it('production refuses argon2 costs below the OWASP minimum', () => {
    expect(() => loadConfig(testEnv({ NODE_ENV: 'production' }))).toThrow(/ARGON2/);
    expect(() =>
      loadConfig(
        testEnv({ NODE_ENV: 'production', ARGON2_MEMORY_KIB: '19456', ARGON2_TIME_COST: '2' }),
      ),
    ).not.toThrow();
  });

  it('migrate and smoke scripts need only the store settings', () => {
    const env = testEnv();
    delete env.JWT_ACCESS_SECRET;
    delete env.INVITE_CODE_PEPPER;
    expect(() => loadStoreConfig(env)).not.toThrow();
    expect(() => loadConfig(env)).toThrow(/JWT_ACCESS_SECRET, INVITE_CODE_PEPPER/);
  });
});
