import type { AuthResponse } from '@splitledger/shared';
import { ApiClient } from '../src/api/client';
import { createApi } from '../src/api/endpoints';
import { SessionStore, type SessionStorage } from '../src/session/session';

export const USER = {
  id: '3eb47ba3-6eb7-4888-8ec6-3f2dc6e75d56',
  email: 'ann@x.co',
  displayName: 'Ann',
};
export const USER_B = {
  id: '0b8e3f9c-52a1-4c55-9d0e-7a3f1c2b4d5e',
  email: 'bob@x.co',
  displayName: 'Bob',
};

export function auth(n: number | string, user = USER): AuthResponse {
  return {
    user,
    accessToken: `access-${n}`,
    accessTokenExpiresAt: '2026-12-31T10:00:00.000Z',
    refreshToken: `refresh-token-number-${n}`,
    refreshTokenExpiresAt: '2027-01-31T10:00:00.000Z',
  };
}

export class MemoryStorage implements SessionStorage {
  blob: string | null = null;
  writes: string[] = [];
  failWrites = 0;
  failClears = 0;
  async read() {
    return this.blob;
  }
  async write(blob: string) {
    if (this.failWrites > 0) {
      this.failWrites--;
      throw new Error('keystore');
    }
    this.blob = blob;
    this.writes.push(blob);
  }
  async clear() {
    if (this.failClears > 0) {
      this.failClears--;
      throw new Error('keystore');
    }
    this.blob = null;
  }
}

export interface Call {
  method: string;
  path: string;
  token: string | undefined;
  /** Idempotency-Key */
  key: string | undefined;
  body: unknown;
}
export type Reply = { status: number; body?: unknown } | 'offline' | 'hang';
export type Handler = (call: Call) => Reply | Promise<Reply>;

export const err = (status: number, code: string, details?: object): Reply => ({
  status,
  body: { error: { code, message: 'server text', requestId: 'r', details } },
});
export const expired = err(401, 'TOKEN_EXPIRED');

export function rig(handler: Handler) {
  const calls: Call[] = [];
  const storage = new MemoryStorage();
  const session = new SessionStore(storage);
  const fakeFetch = (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    const call: Call = {
      method: init.method ?? 'GET',
      path: url.replace('http://api/v1', ''),
      token: headers.Authorization?.replace('Bearer ', ''),
      key: headers['Idempotency-Key'],
      body: init.body ? JSON.parse(init.body as string) : undefined,
    };
    calls.push(call);
    const reply = await handler(call);
    if (reply === 'offline') throw new TypeError('Network request failed');
    if (reply === 'hang') {
      return new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('AbortError')));
      });
    }
    return {
      ok: reply.status < 400,
      status: reply.status,
      text: async () => (reply.body === undefined ? '' : JSON.stringify(reply.body)),
    };
  }) as unknown as typeof fetch;
  const client = new ApiClient({ baseUrl: 'http://api', session, fetch: fakeFetch });
  return {
    fetch: fakeFetch,
    calls,
    storage,
    session,
    client,
    api: createApi(client, session),
    to: (path: string) => calls.filter((c) => c.path === path),
  };
}

export function deferred<T = void>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
export const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
