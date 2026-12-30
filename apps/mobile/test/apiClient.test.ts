import { NetworkError, SessionEndedError } from '../src/api/errors';
import {
  auth,
  deferred,
  err,
  expired,
  flush,
  rig,
  USER,
  USER_B,
  type Call,
  type Reply,
} from './fakes';

/** A server that accepts one access token and rotates on refresh, like the real one. */
function rotatingServer() {
  const s = { valid: 'access-2', refreshes: 0 };
  const handler = (c: Call): Reply => {
    if (c.path === '/auth/refresh') {
      s.refreshes++;
      return { status: 200, body: auth(2) };
    }
    return c.token === s.valid ? { status: 200, body: { items: [] } } : expired;
  };
  return { s, handler };
}

describe('apiClient', () => {
  it('N parallel 401s trigger exactly one refresh call and N single retries', async () => {
    const { handler } = rotatingServer();
    const r = rig(handler);
    await r.session.signIn(auth(1));
    await Promise.all(Array.from({ length: 8 }, () => r.api.listGroups()));
    expect(r.to('/auth/refresh')).toHaveLength(1);
    expect(r.to('/groups').map((c) => c.token)).toEqual([
      ...Array(8).fill('access-1'),
      ...Array(8).fill('access-2'),
    ]);
  });

  it('a 401 that arrives after somebody else refreshed only retries', async () => {
    const slow = deferred();
    let first = true;
    const r = rig(async (c) => {
      if (c.path === '/auth/refresh') return { status: 200, body: auth(2) };
      if (c.token === 'access-2') return { status: 200, body: { items: [] } };
      if (first) {
        first = false;
        await slow.promise;
      }
      return expired;
    });
    await r.session.signIn(auth(1));
    const late = r.api.listGroups();
    await r.api.listGroups(); // refreshes
    slow.resolve();
    await late;
    expect(r.to('/auth/refresh')).toHaveLength(1);
  });

  it('a second TOKEN_EXPIRED after refresh is returned as an error, not retried', async () => {
    const r = rig((c) => (c.path === '/auth/refresh' ? { status: 200, body: auth(2) } : expired));
    await r.session.signIn(auth(1));
    await expect(r.api.listGroups()).rejects.toMatchObject({ code: 'TOKEN_EXPIRED' });
    expect(r.to('/groups')).toHaveLength(2);
    expect(r.to('/auth/refresh')).toHaveLength(1);
  });

  it('refresh network failure keeps the session and surfaces NetworkError', async () => {
    const r = rig((c) => (c.path === '/auth/refresh' ? 'offline' : expired));
    await r.session.signIn(auth(1));
    await expect(r.api.listGroups()).rejects.toBeInstanceOf(NetworkError);
    expect(r.session.getState().status).toBe('authenticated');
    expect(JSON.parse(r.storage.blob!).refreshToken).toBe(auth(1).refreshToken);
  });

  it.each([
    ['5xx', err(500, 'INTERNAL')],
    ['database down', err(503, 'DEPENDENCY_UNAVAILABLE')],
    ['rate limited', err(429, 'RATE_LIMITED')],
    ['a proxy error page', { status: 502, body: '<html>' }],
  ] as [string, Reply][])('refresh answered with %s keeps the session', async (_name, reply) => {
    const r = rig((c) => (c.path === '/auth/refresh' ? reply : expired));
    await r.session.signIn(auth(1));
    await expect(r.api.listGroups()).rejects.toThrow();
    expect(r.session.getState().status).toBe('authenticated');
  });

  it.each(['REFRESH_INVALID', 'REFRESH_REUSED'])(
    '%s clears the Keychain and ends the session',
    async (code) => {
      const r = rig((c) => (c.path === '/auth/refresh' ? err(401, code) : expired));
      await r.session.signIn(auth(1));
      await expect(r.api.listGroups()).rejects.toBeInstanceOf(SessionEndedError);
      expect(r.session.getState()).toMatchObject({
        status: 'anonymous',
        notice: expect.stringContaining('sign in'),
      });
      expect(r.storage.blob).toBeNull();
    },
  );

  it('new tokens are written to the Keychain before the original request is retried', async () => {
    let storedAtRetry: string | null = null;
    const r = rig((c) => {
      if (c.path === '/auth/refresh') return { status: 200, body: auth(2) };
      if (c.token !== 'access-2') return expired;
      storedAtRetry = r.storage.blob;
      return { status: 200, body: { items: [] } };
    });
    await r.session.signIn(auth(1));
    await r.api.listGroups();
    expect(JSON.parse(storedAtRetry!).refreshToken).toBe(auth(2).refreshToken);
  });

  it('a lost refresh answer is retried once with the same token (the server forgives exactly one)', async () => {
    let n = 0;
    const r = rig((c) => {
      if (c.path === '/auth/refresh') return ++n === 1 ? 'offline' : { status: 200, body: auth(2) };
      return c.token === 'access-2' ? { status: 200, body: { items: [] } } : expired;
    });
    await r.session.signIn(auth(1));
    await r.api.listGroups();
    expect(r.to('/auth/refresh').map((c) => c.body)).toEqual(
      Array(2).fill({ refreshToken: auth(1).refreshToken }),
    );
  });

  it('a refresh that hangs is repeated within the 10 s grace window', async () => {
    jest.useFakeTimers();
    try {
      const at: number[] = [];
      const r = rig((c) => {
        if (c.path !== '/auth/refresh')
          return c.token === 'access-2' ? { status: 200, body: { items: [] } } : expired;
        at.push(Date.now());
        return at.length === 1 ? 'hang' : { status: 200, body: auth(2) };
      });
      await r.session.signIn(auth(1));
      const done = r.api.listGroups();
      await jest.advanceTimersByTimeAsync(9_000);
      await done;
      expect(at[1]! - at[0]!).toBeLessThan(10_000);
    } finally {
      jest.useRealTimers();
    }
  });

  it('signing out during a refresh wins: the late tokens are dropped', async () => {
    const gate = deferred();
    const r = rig(async (c) => {
      if (c.path !== '/auth/refresh') return expired;
      await gate.promise;
      return { status: 200, body: auth(2) };
    });
    await r.session.signIn(auth(1));
    const pending = expect(r.api.listGroups()).rejects.toBeInstanceOf(SessionEndedError);
    await flush();
    await r.session.signOut();
    gate.resolve();
    await pending;
    expect(r.session.getState()).toEqual({ status: 'anonymous' });
    expect(r.session.tokens).toBeNull();
    expect(r.storage.blob).toBeNull();
  });

  it("a slow request of one user never touches or uses the next user's session", async () => {
    const gate = deferred();
    const r = rig(async (c) => {
      if (c.token === 'access-1') {
        await gate.promise;
        return expired;
      }
      return { status: 200, body: { items: [] } };
    });
    await r.session.signIn(auth(1));
    const old = expect(r.api.listGroups()).rejects.toBeInstanceOf(SessionEndedError);
    await flush();
    await r.session.signOut();
    await r.session.signIn(auth('b', USER_B));
    gate.resolve();
    await old;
    expect(r.to('/auth/refresh')).toHaveLength(0);
    expect(r.to('/groups')).toHaveLength(1);
    expect(r.session.getState()).toEqual({ status: 'authenticated', user: USER_B });
  });

  it('a successful but late answer for the previous user is not delivered to the next one', async () => {
    const gate = deferred();
    const r = rig(async () => {
      await gate.promise;
      return { status: 200, body: { items: [] } };
    });
    await r.session.signIn(auth(1));
    const old = expect(r.api.listGroups()).rejects.toBeInstanceOf(SessionEndedError);
    await r.session.signOut();
    gate.resolve();
    await old;
  });

  it('times out after 15 s with a NetworkError', async () => {
    jest.useFakeTimers();
    try {
      const r = rig(() => 'hang');
      await r.session.signIn(auth(1));
      const done = expect(r.api.listGroups()).rejects.toBeInstanceOf(NetworkError);
      await jest.advanceTimersByTimeAsync(15_001);
      await done;
    } finally {
      jest.useRealTimers();
    }
  });

  it('login sends no token, and an answer that breaks the contract is an error instead of bad data', async () => {
    const r = rig((c) =>
      c.path === '/auth/login'
        ? { status: 200, body: auth(1) }
        : { status: 200, body: { items: [{}] } },
    );
    await r.api.login({ email: USER.email, password: 'whatever' });
    expect(r.calls[0]!.token).toBeUndefined();
    await expect(r.api.listGroups()).rejects.toMatchObject({ code: 'INTERNAL' });
  });
});

describe('sign out', () => {
  it('works offline', async () => {
    const r = rig(() => 'offline');
    await r.session.signIn(auth(1));
    await r.api.logout();
    expect(r.session.getState().status).toBe('anonymous');
    expect(r.storage.blob).toBeNull();
  });

  it('does not wait longer than 5 s for a silent server', async () => {
    jest.useFakeTimers();
    try {
      const r = rig(() => 'hang');
      await r.session.signIn(auth(1));
      const done = r.api.logout();
      await jest.advanceTimersByTimeAsync(5_001);
      await done;
      expect(r.session.getState().status).toBe('anonymous');
    } finally {
      jest.useRealTimers();
    }
  });

  it('everywhere: a server that cannot be reached is an error, and the user stays signed in', async () => {
    const r = rig(() => 'offline');
    await r.session.signIn(auth(1));
    await expect(r.api.logoutEverywhere()).rejects.toBeInstanceOf(NetworkError);
    expect(r.session.getState().status).toBe('authenticated');
  });
});

describe('answers from a newer or a foreign server', () => {
  const ask = async (reply: Reply) => {
    const r = rig(() => reply);
    await r.session.signIn(auth(1));
    return r.client.request('/x', { method: 'POST', body: {}, idempotencyKey: 'k' }).then(
      () => 'ok',
      (e: unknown) => e,
    );
  };

  it('an unknown code keeps its status and details, and is not mistaken for server trouble', async () => {
    expect(await ask(err(409, 'BRAND_NEW', { hint: 1 }))).toMatchObject({
      name: 'ApiError',
      code: 'UNKNOWN',
      status: 409,
      details: { hint: 1 },
    });
  });

  it('5xx is "no usable answer", except when the server names a known reason', async () => {
    expect(await ask(err(500, 'INTERNAL'))).toMatchObject({ name: 'NetworkError', kind: 'server' });
    expect(await ask(err(502, 'BRAND_NEW'))).toMatchObject({ name: 'NetworkError' });
    expect(await ask({ status: 404, body: '<html>hotel wifi</html>' })).toMatchObject({
      name: 'NetworkError',
    });
  });

  it('the idempotency key survives a token refresh: both attempts carry the same one', async () => {
    let n = 0;
    const r = rig((c) => {
      if (c.path === '/auth/refresh') return { status: 200, body: auth(2) };
      return ++n === 1 ? expired : { status: 204 };
    });
    await r.session.signIn(auth(1));
    await r.client.request('/x', { method: 'PUT', body: {}, idempotencyKey: 'k1' });
    expect(r.to('/x').map((c) => [c.token, c.key])).toEqual([
      ['access-1', 'k1'],
      ['access-2', 'k1'],
    ]);
  });
});
