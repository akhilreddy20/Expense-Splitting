import { PasswordService } from '../../src/services/PasswordService';

describe('PasswordService', () => {
  const svc = new PasswordService({ memoryKib: 1024, timeCost: 1 });

  it('produces an $argon2id$ hash with configured parameters', async () => {
    const h = await svc.hash('correct horse battery');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(h).toContain('m=1024,t=1,p=1');
    expect(await svc.verify(h, 'correct horse battery')).toBe(true);
    expect(await svc.verify(h, 'wrong password!!')).toBe(false);
  });

  it('NFKC-normalizes so visually identical passwords match', async () => {
    const h = await svc.hash('caf\u00e9-password'); // precomposed é
    expect(await svc.verify(h, 'cafe\u0301-password')).toBe(true); // e + combining acute
  });

  it('needsRehash is true for lower cost hashes', async () => {
    const weak = await new PasswordService({ memoryKib: 1024, timeCost: 1 }).hash(
      'correct horse battery',
    );
    const strong = new PasswordService({ memoryKib: 2048, timeCost: 2 });
    expect(strong.needsRehash(weak)).toBe(true);
    expect(svc.needsRehash(weak)).toBe(false);
  });

  it('verify returns false (not a throw) for a malformed hash', async () => {
    expect(await svc.verify('not-a-hash', 'x')).toBe(false);
  });
});
