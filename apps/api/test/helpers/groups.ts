import { authed, registerUser, type TestApp, type TestUser } from './testApp';

export async function createGroup(t: TestApp, owner: TestUser, name = 'Trip'): Promise<string> {
  const r = await authed(t, owner).post('/v1/groups').send({ name, currency: 'INR' });
  if (r.status !== 201) throw new Error(`create group failed: ${r.status}`);
  return r.body.id as string;
}

export async function invite(
  t: TestApp,
  owner: TestUser,
  groupId: string,
  body: object = {},
): Promise<{ id: string; code: string }> {
  const r = await authed(t, owner).post(`/v1/groups/${groupId}/invites`).send(body);
  if (r.status !== 201) throw new Error(`invite failed: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
}

export async function joinGroup(
  t: TestApp,
  owner: TestUser,
  groupId: string,
  displayName?: string,
): Promise<TestUser> {
  const u = await registerUser(t, { displayName });
  const { code } = await invite(t, owner, groupId);
  const r = await authed(t, u).post('/v1/invites/accept').send({ code });
  if (r.status !== 200) throw new Error(`accept failed: ${r.status}`);
  return u;
}
