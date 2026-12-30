import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { ApiClient } from '../../../mobile/src/api/client';
import { createApi } from '../../../mobile/src/api/endpoints';
import { SessionStore } from '../../../mobile/src/session/session';
import { FakeClock } from '../helpers/fakeClock';
import { createTestApp, freshIp, type TestApp } from '../helpers/testApp';

/**
 * The app's own API client against the real server, over real HTTP. Both sides have their own tests with the other one
 * faked; this proves the two halves actually fit.
 */
let t: TestApp;
let server: Server;
let baseUrl: string;
const clock = new FakeClock(new Date());

beforeAll(async () => {
  t = await createTestApp({ clock });
  server = await new Promise<Server>((resolve) => {
    const s = t.app.listen(0, '127.0.0.1', () => resolve(s));
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await t.close();
});

function phone() {
  let blob: string | null = null;
  const calls: string[] = [];
  const ip = freshIp();
  const session = new SessionStore({
    read: async () => blob,
    write: async (b) => void (blob = b),
    clear: async () => void (blob = null),
  });
  const viaProxy = ((url: string, init: RequestInit) => {
    calls.push(url.replace(`${baseUrl}/v1`, ''));
    return fetch(url, { ...init, headers: { ...(init.headers as object), 'X-Forwarded-For': ip } });
  }) as typeof fetch;
  const api = createApi(new ApiClient({ baseUrl, session, fetch: viaProxy }), session);
  return { api, session, calls, stored: () => blob };
}
const person = (displayName: string) => ({
  displayName,
  email: `${randomUUID()}@example.com`,
  password: 'correct horse battery',
});

describe('mobile client against the real API', () => {
  it('two people register, share a group, and manage it', async () => {
    const ann = phone();
    const bob = phone();
    await ann.api.register(person('Ann'));
    await bob.api.register(person('Bob'));
    const group = await ann.api.createGroup({ name: 'Goa 🏖️', currency: 'INR' });
    const { code } = await ann.api.createInvite(group.id);
    const joined = await bob.api.acceptInvite(code.toLowerCase());
    expect(joined).toMatchObject({ id: group.id, myRole: 'member', memberCount: 2 });

    const members = await bob.api.listMembers(group.id);
    expect(members.map((m) => [m.displayName, m.role])).toEqual([
      ['Ann', 'owner'],
      ['Bob', 'member'],
    ]);
    await expect(bob.api.renameGroup(group.id, 'Mine')).rejects.toMatchObject({
      code: 'FORBIDDEN_ROLE',
    });
    expect((await ann.api.renameGroup(group.id, 'Goa')).name).toBe('Goa');
    await ann.api.changeRole(group.id, members[1]!.userId, 'owner');
    const [invite] = await ann.api.listInvites(group.id);
    await ann.api.revokeInvite(group.id, invite!.id);
    expect(await ann.api.listInvites(group.id)).toEqual([]);
    await ann.api.removeMember(group.id, members[0]!.userId);
    await expect(ann.api.getGroup(group.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await bob.api.archiveGroup(group.id);
    expect((await bob.api.getGroup(group.id)).archivedAt).not.toBeNull();
  });

  it('after 16 minutes, six requests at once cost one refresh and all succeed', async () => {
    const ann = phone();
    await ann.api.register(person('Ann'));
    const before = ann.stored();
    clock.advance(16 * 60_000);
    ann.calls.length = 0;
    await Promise.all(Array.from({ length: 6 }, () => ann.api.listGroups()));
    expect(ann.calls.filter((c) => c === '/auth/refresh')).toHaveLength(1);
    expect(ann.stored()).not.toBe(before);
  });

  it('a stolen token used elsewhere signs the phone out with an explanation', async () => {
    const ann = phone();
    await ann.api.register(person('Ann'));
    const stolen = ann.session.tokens!.refreshToken;
    clock.advance(16 * 60_000);
    await ann.api.listGroups(); // the phone rotates: `stolen` is now used
    clock.advance(60_000);
    const thief = await fetch(`${baseUrl}/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': freshIp() },
      body: JSON.stringify({ refreshToken: stolen }),
    });
    expect(thief.status).toBe(401);
    clock.advance(16 * 60_000);
    await expect(ann.api.listGroups()).rejects.toThrow('session ended');
    expect(ann.session.getState()).toMatchObject({
      status: 'anonymous',
      notice: expect.any(String),
    });
    expect(ann.stored()).toBeNull();
  });

  it('signing out ends the session on the server too', async () => {
    const ann = phone();
    const me = person('Ann');
    await ann.api.register(me);
    const { refreshToken } = ann.session.tokens!;
    await ann.api.logout();
    const again = await fetch(`${baseUrl}/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': freshIp() },
      body: JSON.stringify({ refreshToken }),
    });
    expect(((await again.json()) as { error: { code: string } }).error.code).toBe(
      'REFRESH_INVALID',
    );
    await ann.api.login({ email: me.email, password: me.password });
    expect(await ann.api.listGroups()).toEqual([]);
  });
});
