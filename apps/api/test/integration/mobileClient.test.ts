import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { ApiClient } from '../../../mobile/src/api/client';
import { createApi } from '../../../mobile/src/api/endpoints';
import { draftFrom, evaluate, newDraft } from '../../../mobile/src/expenses/draft';
import { mergePages } from '../../../mobile/src/expenses/mergePages';
import { newId } from '../../../mobile/src/ids';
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
  const net = { loseAnswers: 0 };
  const viaProxy = (async (url: string, init: RequestInit) => {
    calls.push(url.replace(`${baseUrl}/v1`, ''));
    const res = await fetch(url, {
      ...init,
      headers: { ...(init.headers as object), 'X-Forwarded-For': ip },
    });
    if (net.loseAnswers > 0) {
      net.loseAnswers--;
      throw new TypeError('Network request failed'); // the server did the work, the phone never hears of it
    }
    return res;
  }) as typeof fetch;
  const api = createApi(new ApiClient({ baseUrl, session, fetch: viaProxy }), session);
  return { api, session, calls, net, stored: () => blob };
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

  it('expenses: add, lose the answer, retry, edit, conflict, delete, balances', async () => {
    const ann = phone();
    const bob = phone();
    await ann.api.register(person('Ann'));
    await bob.api.register(person('Bob'));
    const { id } = await ann.api.createGroup({ name: 'Goa', currency: 'INR' });
    await bob.api.acceptInvite((await ann.api.createInvite(id)).code);
    const people = (await ann.api.getBalances(id)).items.map((b) => b.userId);
    const [annId] = people as [string, string];

    // exactly what the form does: typed text, evaluated by the app, sent with a key made up by the app
    const expenseKey = newId();
    const typed = { ...newDraft(annId, people, '2026-12-01'), description: 'Dinner 🍝' };
    const form = evaluate({ ...typed, total: '1,000.01' }, people, expenseKey);
    const add = newId();
    ann.net.loseAnswers = 1;
    const send = () => ann.api.addExpense(id, { ...form.content!, expenseKey }, add);
    await expect(send()).rejects.toMatchObject({ name: 'NetworkError' });
    const saved = await send();
    expect((await ann.api.listExpenses(id, null)).items).toHaveLength(1);
    // the preview on the phone is what the server booked
    const owed = (list: { userId: string; owedMinor: bigint }[]) =>
      new Map(list.map((s) => [s.userId, s.owedMinor]));
    expect(owed(saved.split.shares)).toEqual(owed(form.preview!));

    // changed after a lost answer: a new operation, the same expense, refused instead of added twice
    await expect(
      ann.api.addExpense(id, { ...form.content!, description: 'Lunch', expenseKey }, newId()),
    ).rejects.toMatchObject({ code: 'EXPENSE_EXISTS' });

    // Bob opens it, changes nothing: no new version. Then he changes the total.
    const opened = (await bob.api.getExpense(id, expenseKey)).expense;
    const again = evaluate(draftFrom(opened), people, expenseKey).content!;
    const same = await bob.api.editExpense(id, expenseKey, { ...again, baseVersion: 1 }, newId());
    expect(same.version).toBe(1);
    const cheaper = evaluate({ ...draftFrom(opened), total: '500' }, people, expenseKey).content!;
    await bob.api.editExpense(id, expenseKey, { ...cheaper, baseVersion: 1 }, newId());
    await expect(
      ann.api.editExpense(id, expenseKey, { ...again, baseVersion: 1 }, newId()),
    ).rejects.toMatchObject({ code: 'EXPENSE_VERSION_CONFLICT', details: { currentVersion: 2 } });

    const balances = async () =>
      (await bob.api.getBalances(id)).items.map((b) => [b.displayName, b.balanceMinor]);
    expect(await balances()).toEqual([
      ['Ann', 25000n],
      ['Bob', -25000n],
    ]);
    const del = newId();
    ann.net.loseAnswers = 1;
    const remove = () => ann.api.deleteExpense(id, expenseKey, 2, del);
    await expect(remove()).rejects.toMatchObject({ name: 'NetworkError' });
    expect(await remove()).toMatchObject({ deleted: true, version: 3 });
    expect(await balances()).toEqual([
      ['Ann', 0n],
      ['Bob', 0n],
    ]);
    const { history } = await bob.api.getExpense(id, expenseKey);
    expect(history.map((h) => [h.kind, h.by.displayName, h.changed])).toEqual([
      ['create', 'Ann', []],
      ['edit', 'Bob', ['amount']],
      ['delete', 'Ann', []],
    ]);
  });

  it('expenses: scrolling through three pages', async () => {
    const ann = phone();
    await ann.api.register(person('Ann'));
    const { id } = await ann.api.createGroup({ name: 'Flat', currency: 'EUR' });
    const me = (await ann.api.getBalances(id)).items[0]!.userId;
    for (let i = 0; i < 45; i++) {
      const key = newId();
      const draft = { ...newDraft(me, [me], '2026-12-01'), description: `e${i}`, total: '1' };
      const { content } = evaluate(draft, [me], key);
      await ann.api.addExpense(id, { ...content!, expenseKey: key }, newId());
    }
    const pages = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof ann.api.listExpenses>> = await ann.api.listExpenses(
        id,
        cursor,
      );
      pages.push(page);
      cursor = page.nextCursor;
    } while (cursor);
    expect(pages.map((p) => p.items.length)).toEqual([20, 20, 5]);
    expect(mergePages(pages).map((i) => i.description)).toEqual(
      Array.from({ length: 45 }, (_, i) => `e${44 - i}`),
    );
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
