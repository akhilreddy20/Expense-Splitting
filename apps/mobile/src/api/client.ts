import { authResponseSchema, ERROR_CODES, type ErrorCode } from '@splitledger/shared';
import { z, type ZodType } from 'zod';
import type { SessionStore } from '../session/session';
import { ApiError, NetworkError, SessionEndedError, errorText } from './errors';

export interface RequestOptions<T> {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Checks and types the answer. Leave out for 204 responses. */
  schema?: ZodType<T>;
  /** false for register, login: no token is attached and nothing is refreshed. */
  auth?: boolean;
  timeoutMs?: number;
  /** Makes a write safe to repeat: the server does the work once per key (ADR-016). */
  idempotencyKey?: string;
}

export interface ClientDeps {
  baseUrl: string;
  session: SessionStore;
  fetch: typeof fetch;
}

/** Any code is accepted: a newer server may know codes that this version of the app does not. */
const errorBody = z.object({
  error: z.object({
    code: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
const knownCode = (code: string): ErrorCode | 'UNKNOWN' =>
  (ERROR_CODES as string[]).includes(code) ? (code as ErrorCode) : 'UNKNOWN';

const TIMEOUT_MS = 15_000;
/**
 * The server forgives one repeated refresh within 10 s of the first. The first attempt gives up after 8 s, so the
 * second always lands inside that window, and a lost answer does not sign the user out.
 */
const REFRESH_FIRST_TIMEOUT_MS = 8_000;

/**
 * Every call to the API goes through here. When an access token has expired: one refresh however many requests are
 * waiting, new tokens saved before anything is retried, and each request retried once (phase-1-lld.md 9.4).
 */
export class ApiClient {
  private refreshing: { epoch: number; promise: Promise<void> } | null = null;

  constructor(private readonly deps: ClientDeps) {}

  async request<T = void>(path: string, opts: RequestOptions<T> = {}): Promise<T> {
    const { session } = this.deps;
    if (opts.auth === false) return this.send(path, opts, null);

    const epoch = session.epoch;
    const token = session.tokens?.accessToken;
    if (!token) throw new SessionEndedError();
    try {
      const result = await this.send(path, opts, token);
      if (session.epoch !== epoch) throw new SessionEndedError();
      return result;
    } catch (err) {
      if (session.epoch !== epoch) throw new SessionEndedError();
      // UNAUTHENTICATED too: after a change of the server's signing key a refresh is what repairs the session.
      const stale =
        err instanceof ApiError && (err.code === 'TOKEN_EXPIRED' || err.code === 'UNAUTHENTICATED');
      if (!stale) throw err;
    }

    // Another request may have refreshed while this one was on its way: then the token is already new.
    if (session.tokens?.accessToken === token) await this.refresh(epoch);
    const fresh = session.tokens?.accessToken;
    if (session.epoch !== epoch || !fresh) throw new SessionEndedError();
    const result = await this.send(path, opts, fresh);
    if (session.epoch !== epoch) throw new SessionEndedError();
    return result;
  }

  private refresh(epoch: number): Promise<void> {
    // A refresh left over from a previous user must not be mistaken for ours.
    if (this.refreshing?.epoch === epoch) return this.refreshing.promise;
    const mine = {
      epoch,
      promise: this.doRefresh(epoch).finally(() => {
        if (this.refreshing === mine) this.refreshing = null;
      }),
    };
    this.refreshing = mine;
    return mine.promise;
  }

  private async doRefresh(epoch: number): Promise<void> {
    const { session } = this.deps;
    const refreshToken = session.tokens?.refreshToken;
    if (!refreshToken) throw new SessionEndedError();
    const call = (timeoutMs: number) =>
      this.send(
        '/auth/refresh',
        { method: 'POST', body: { refreshToken }, schema: authResponseSchema, timeoutMs },
        null,
      );
    try {
      const res = await call(REFRESH_FIRST_TIMEOUT_MS).catch((err: unknown) => {
        if (err instanceof NetworkError && session.epoch === epoch) return call(TIMEOUT_MS);
        throw err;
      });
      if (!(await session.replace(res, epoch))) throw new SessionEndedError();
    } catch (err) {
      const rejected =
        err instanceof ApiError &&
        (err.code === 'REFRESH_INVALID' ||
          err.code === 'REFRESH_REUSED' ||
          err.code === 'VALIDATION_FAILED'); // a damaged stored token can never become valid
      if (rejected && session.epoch === epoch) await session.signOut(errorText(err));
      if (rejected) throw new SessionEndedError();
      throw err; // offline, 5xx, rate limited: the session is untouched
    }
  }

  private async send<T>(path: string, opts: RequestOptions<T>, token: string | null): Promise<T> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), opts.timeoutMs ?? TIMEOUT_MS);
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
      if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await this.deps.fetch(`${this.deps.baseUrl}/v1${path}`, {
        method: opts.method ?? 'GET',
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: abort.signal,
      });
      const text = await res.text(); // inside the timeout: a stalled body counts as no answer
      const json = parseJson(text);
      if (!res.ok) {
        const parsed = errorBody.safeParse(json);
        if (!parsed.success) throw new NetworkError('server'); // not our API: a proxy or a captive portal
        const { code, details } = parsed.data.error;
        const known = knownCode(code);
        const trouble = known === 'INTERNAL' || known === 'UNKNOWN';
        if (res.status >= 500 && trouble) throw new NetworkError('server');
        throw new ApiError(known, res.status, details);
      }
      if (!opts.schema) return undefined as T;
      const parsed = opts.schema.safeParse(json);
      if (!parsed.success) throw new ApiError('INTERNAL', res.status);
      return parsed.data;
    } catch (err) {
      if (err instanceof ApiError || err instanceof NetworkError) throw err;
      throw new NetworkError(); // fetch rejects with a TypeError when offline and an AbortError on timeout
    } finally {
      clearTimeout(timer);
    }
  }
}

function parseJson(text: string): unknown {
  try {
    return text === '' ? undefined : JSON.parse(text);
  } catch {
    return undefined;
  }
}
