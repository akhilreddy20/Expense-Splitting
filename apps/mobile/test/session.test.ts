import { SessionStore } from '../src/session/session';
import { auth, MemoryStorage, USER } from './fakes';

describe('SessionStore', () => {
  it('restores a stored session on start, without the network', async () => {
    const storage = new MemoryStorage();
    await new SessionStore(storage).signIn(auth(1));
    const next = new SessionStore(storage);
    expect(next.getState().status).toBe('booting');
    await next.load();
    expect(next.getState()).toEqual({ status: 'authenticated', user: USER });
    expect(next.tokens?.refreshToken).toBe(auth(1).refreshToken);
  });

  it.each([
    ['nothing', null],
    ['garbage', '{oops'],
    ['an old format', '{"token":"x"}'],
    ['an overwritten entry', '{}'],
  ])('starts signed out when storage holds %s', async (_n, blob) => {
    const storage = new MemoryStorage();
    storage.blob = blob;
    const s = new SessionStore(storage);
    await s.load();
    expect(s.getState()).toEqual({ status: 'anonymous' });
  });

  it('starts signed out when the Keystore cannot be read', async () => {
    const storage = new MemoryStorage();
    storage.read = async () => {
      throw new Error('key invalidated');
    };
    const s = new SessionStore(storage);
    await s.load();
    expect(s.getState().status).toBe('anonymous');
  });

  it('retries a failed Keystore write once, and keeps the session in memory if it fails again', async () => {
    const storage = new MemoryStorage();
    const s = new SessionStore(storage);
    storage.failWrites = 1;
    await s.signIn(auth(1));
    expect(JSON.parse(storage.blob!).accessToken).toBe('access-1');
    storage.failWrites = 2;
    expect(await s.replace(auth(2), s.epoch)).toBe(true);
    expect(s.tokens?.accessToken).toBe('access-2');
  });

  it('a signed-out session cannot come back after a restart, even if deleting the entry fails', async () => {
    const storage = new MemoryStorage();
    const s = new SessionStore(storage);
    await s.signIn(auth(1));
    storage.failClears = 2;
    await s.signOut();
    const next = new SessionStore(storage);
    await next.load();
    expect(next.getState().status).toBe('anonymous');
  });

  it('tells subscribers about every change until they unsubscribe', async () => {
    const s = new SessionStore(new MemoryStorage());
    const seen: string[] = [];
    const off = s.subscribe(() => seen.push(s.getState().status));
    await s.load();
    await s.signIn(auth(1));
    off();
    await s.signOut();
    expect(seen).toEqual(['anonymous', 'authenticated']);
  });
});
