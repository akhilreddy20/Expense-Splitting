import type { GroupDto, MemberDto } from '@splitledger/shared';
import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import { Alert, Share } from 'react-native';
import { auth, deferred, err, USER, USER_B, type Call, type Reply } from './fakes';
import { renderApp } from './render';

const G = '6f1c1b0e-0d2f-4a53-9a0e-5b0f6e0b7c11';
const group = (over: Partial<GroupDto> = {}): GroupDto => ({
  id: G,
  name: 'Goa trip',
  currency: 'INR',
  createdAt: '2026-12-01T10:00:00.000Z',
  archivedAt: null,
  myRole: 'owner',
  memberCount: 2,
  ...over,
});
const people: MemberDto[] = [
  { userId: USER.id, displayName: 'Ann', role: 'owner', joinedAt: '2026-12-01T10:00:00.000Z' },
  { userId: USER_B.id, displayName: 'Bob', role: 'member', joinedAt: '2026-12-02T10:00:00.000Z' },
];
const ok = (body: unknown, status = 200): Reply => ({ status, body });

function server(over: Record<string, (c: Call) => Reply | Promise<Reply>> = {}) {
  return (c: Call): Reply | Promise<Reply> => {
    const key = `${c.method} ${c.path}`;
    if (over[key]) return over[key](c);
    if (key === 'GET /groups') return ok({ items: [group()] });
    if (key === `GET /groups/${G}`) return ok(group());
    if (key === `GET /groups/${G}/members`) return ok({ items: people });
    if (key === `GET /groups/${G}/invites`) return ok({ items: [] });
    throw new Error(`unexpected call: ${key}`);
  };
}
const signedIn = auth(1);
const pressAlert = (spy: jest.SpyInstance, text: string) => {
  const buttons = spy.mock.calls.at(-1)![2] as { text: string; onPress?: () => void }[];
  return act(async () => buttons.find((b) => b.text === text)!.onPress!());
};
const user = userEvent.setup();
afterEach(() => jest.restoreAllMocks());

describe('LoginScreen', () => {
  it('uses the shared rules: nothing is sent until the form is valid', async () => {
    const app = await renderApp(server());
    await user.type(screen.getByLabelText('Email'), 'not-an-email');
    await user.press(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Enter a valid email address.')).toBeOnTheScreen();
    expect(screen.getByText('Enter your password.')).toBeOnTheScreen();
    expect(app.calls).toHaveLength(0);
  });

  it('signs in and shows the groups; a wrong password shows our text, not the server text', async () => {
    let n = 0;
    const app = await renderApp(
      server({
        'POST /auth/login': () => (++n === 1 ? err(401, 'INVALID_CREDENTIALS') : ok(signedIn)),
      }),
    );
    await user.type(screen.getByLabelText('Email'), ' Ann@X.co ');
    await user.type(screen.getByLabelText('Password'), 'pw');
    await user.press(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Email or password is incorrect.')).toBeOnTheScreen();
    expect(screen.queryByText('server text')).toBeNull();
    await user.press(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Goa trip')).toBeOnTheScreen();
    expect(app.to('/auth/login')[0]!.body).toMatchObject({ email: 'ann@x.co', password: 'pw' });
    expect(JSON.parse(app.storage.blob!).refreshToken).toBe(signedIn.refreshToken);
  });
});

describe('RegisterScreen', () => {
  const fillIn = async () => {
    await user.press(screen.getByRole('button', { name: 'Create an account' }));
    await user.type(await screen.findByLabelText('Your name'), 'Ann');
    await user.type(screen.getByLabelText('Email'), 'ann@x.co');
    await user.type(screen.getByLabelText('Password'), 'correct horse');
  };

  it('a taken email offers to sign in instead and keeps the address', async () => {
    await renderApp(server({ 'POST /auth/register': () => err(409, 'EMAIL_TAKEN') }));
    await fillIn();
    await user.press(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('An account with this email already exists.')).toBeOnTheScreen();
    await user.press(screen.getByRole('button', { name: 'Sign in instead' }));
    await waitFor(() => expect(screen.getByLabelText('Email')).toHaveDisplayValue('ann@x.co'));
  });

  it('a rule that only the server knows is shown on the right field', async () => {
    await renderApp(
      server({
        'POST /auth/register': () => err(400, 'VALIDATION_FAILED', { fields: { password: 'x' } }),
      }),
    );
    await fillIn();
    await user.press(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('Use 10 to 128 characters.')).toBeOnTheScreen();
  });
});

describe('starting the app', () => {
  it('without a network it stays signed in and offers to try again', async () => {
    let online = false;
    await renderApp(
      server({ 'GET /groups': () => (online ? ok({ items: [group()] }) : 'offline') }),
      signedIn,
    );
    expect(await screen.findByText(/No connection to the server/)).toBeOnTheScreen();
    online = true;
    await user.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Goa trip')).toBeOnTheScreen();
  });

  it('a session revoked for reuse returns to sign in and says why', async () => {
    const app = await renderApp(
      server({
        'GET /groups': () => err(401, 'TOKEN_EXPIRED'),
        'POST /auth/refresh': () => err(401, 'REFRESH_REUSED'),
      }),
      signedIn,
    );
    expect(await screen.findByText(/signed out for your security/)).toBeOnTheScreen();
    expect(app.storage.blob).toBeNull();
  });
});

describe('groups', () => {
  it('creates a group and opens it', async () => {
    const app = await renderApp(
      server({
        'GET /groups': () => ok({ items: [] }),
        'POST /groups': () => ok(group({ name: 'Flat', currency: 'EUR' }), 201),
        [`GET /groups/${G}`]: () => ok(group({ name: 'Flat', currency: 'EUR' })),
      }),
      signedIn,
    );
    expect(await screen.findByText('No groups yet.')).toBeOnTheScreen();
    await user.press(screen.getByRole('button', { name: 'Create a group' }));
    await user.type(await screen.findByLabelText('Group name'), 'Flat');
    await user.press(screen.getByRole('radio', { name: 'EUR' }));
    await user.press(screen.getByRole('button', { name: 'Create group' }));
    expect(await screen.findByText('All amounts in EUR')).toBeOnTheScreen();
    expect(app.calls.find((c) => c.method === 'POST')!.body).toEqual({
      name: 'Flat',
      currency: 'EUR',
    });
  });

  it('joins with a code; an invalid code explains itself', async () => {
    let n = 0;
    await renderApp(
      server({
        'POST /invites/accept': () =>
          ++n === 1 ? err(404, 'INVITE_INVALID') : ok({ group: group({ myRole: 'member' }) }),
        [`GET /groups/${G}`]: () => ok(group({ myRole: 'member' })),
      }),
      signedIn,
    );
    await user.press(await screen.findByRole('button', { name: 'Join with a code' }));
    await user.type(await screen.findByLabelText('Invite code'), 'abcd efgh jkmn');
    await user.press(screen.getByRole('button', { name: 'Join group' }));
    expect(await screen.findByText('This code is invalid or expired.')).toBeOnTheScreen();
    await user.press(screen.getByRole('button', { name: 'Join group' }));
    expect(await screen.findByText('Bob')).toBeOnTheScreen();
  });
});

describe('group detail', () => {
  const open = async (over: Record<string, (c: Call) => Reply | Promise<Reply>> = {}) => {
    const app = await renderApp(server(over), signedIn);
    await user.press(await screen.findByRole('button', { name: /^Goa trip/ }));
    await screen.findByText('Bob');
    return app;
  };

  it('a member sees no owner actions', async () => {
    await open({ [`GET /groups/${G}`]: () => ok(group({ myRole: 'member' })) });
    for (const name of [/^Remove/, /^Make/, 'Archive group', 'Create invite code', 'Rename']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(screen.getByRole('button', { name: 'Leave group' })).toBeOnTheScreen();
  });

  it('an archived group offers only leaving', async () => {
    await open({
      [`GET /groups/${G}`]: () => ok(group({ archivedAt: '2026-12-30T10:00:00.000Z' })),
    });
    expect(screen.getByText(/This group is archived/)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Leave group' })).toBeOnTheScreen();
  });

  it('removing somebody asks first, and then refreshes the list', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    let list = people;
    const app = await open({
      [`GET /groups/${G}/members`]: () => ok({ items: list }),
      [`DELETE /groups/${G}/members/${USER_B.id}`]: () => {
        list = people.slice(0, 1);
        return { status: 204 };
      },
    });
    await user.press(screen.getByRole('button', { name: 'Remove Bob' }));
    expect(app.calls.some((c) => c.method === 'DELETE')).toBe(false);
    await pressAlert(alert, 'Remove');
    await waitFor(() => expect(screen.queryByText('Bob')).toBeNull());
  });

  it('the last owner is told what to do, and stays', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await open({ [`DELETE /groups/${G}/members/${USER.id}`]: () => err(409, 'LAST_OWNER') });
    await user.press(screen.getByRole('button', { name: 'Leave group' }));
    await pressAlert(alert, 'Leave');
    expect(await screen.findByText(/Make someone else an owner first/)).toBeOnTheScreen();
  });

  it('leaving returns to the list, without the group', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    let left = false;
    await open({
      'GET /groups': () => ok({ items: left ? [] : [group()] }),
      [`DELETE /groups/${G}/members/${USER.id}`]: () => {
        left = true;
        return { status: 204 };
      },
    });
    await user.press(screen.getByRole('button', { name: 'Leave group' }));
    await pressAlert(alert, 'Leave');
    expect(await screen.findByText('No groups yet.')).toBeOnTheScreen();
  });

  it('an invite code is shown once, can be shared, and is not kept in the query cache', async () => {
    const share = jest
      .spyOn(Share, 'share')
      .mockResolvedValue({ action: 'sharedAction', activityType: undefined });
    const invite = {
      id: USER_B.id,
      code: 'ABCD-EFGH-JKMN',
      expiresAt: '2027-01-07T10:00:00.000Z',
      maxUses: 20,
    };
    const app = await open({ [`POST /groups/${G}/invites`]: () => ok(invite, 201) });
    await user.press(screen.getByRole('button', { name: 'Create invite code' }));
    expect(await screen.findByText('ABCD-EFGH-JKMN')).toBeOnTheScreen();
    await user.press(screen.getByRole('button', { name: 'Share code' }));
    expect(share.mock.calls[0]![0]).toEqual({ message: expect.stringContaining('ABCD-EFGH-JKMN') });
    const cached = JSON.stringify(
      app.services.queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    );
    expect(cached).not.toContain('ABCD-EFGH-JKMN');
  });
});

describe('SettingsScreen', () => {
  it("signing out clears the stored session and the next user never sees the previous user's groups", async () => {
    const slow = deferred<Reply>();
    const app = await renderApp(
      server({
        'POST /auth/logout': () => ({ status: 204 }),
        'POST /auth/login': () => ok(auth('b', USER_B)),
        'GET /groups': (c) => (c.token === 'access-b' ? slow.promise : ok({ items: [group()] })),
      }),
      signedIn,
    );
    await screen.findByText('Goa trip');
    await user.press(screen.getByRole('button', { name: 'Account' }));
    await user.press(await screen.findByRole('button', { name: 'Sign out' }));
    await user.type(await screen.findByLabelText('Email'), USER_B.email);
    expect(app.storage.blob).toBeNull();
    await user.type(screen.getByLabelText('Password'), 'pw');
    await user.press(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByLabelText('Loading')).toBeOnTheScreen();
    expect(screen.queryByText('Goa trip')).toBeNull();
    await act(async () => slow.resolve(ok({ items: [] })));
    expect(await screen.findByText('No groups yet.')).toBeOnTheScreen();
  });

  it('signing out everywhere offline says so and stays signed in', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const app = await renderApp(server({ 'POST /auth/logout-all': () => 'offline' }), signedIn);
    await user.press(await screen.findByRole('button', { name: 'Account' }));
    await user.press(await screen.findByRole('button', { name: 'Sign out on all devices' }));
    await pressAlert(alert, 'Sign out everywhere');
    expect(await screen.findByText(/No connection to the server/)).toBeOnTheScreen();
    expect(app.services.session.getState().status).toBe('authenticated');
  });
});
