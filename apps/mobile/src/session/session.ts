import { userDtoSchema, type AuthResponse, type UserDto } from '@splitledger/shared';
import { z } from 'zod';

/** Where the session blob survives restarts. An interface, so tests can make it fail. */
export interface SessionStorage {
  read(): Promise<string | null>;
  write(blob: string): Promise<void>;
  clear(): Promise<void>;
}

const sessionSchema = z.object({
  user: userDtoSchema,
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
});
export type Session = z.infer<typeof sessionSchema>;

export type SessionState =
  | { status: 'booting' }
  | { status: 'anonymous'; notice?: string }
  | { status: 'authenticated'; user: UserDto };

/**
 * The one owner of the session (docs/design/phase-1-lld.md 9.2, 9.3). Plain TypeScript, because the API client needs it
 * outside React.
 *
 * `epoch` changes on every sign-in and sign-out. Anything asynchronous remembers the epoch it started in and does
 * nothing if it changed, so a slow answer for one user can never touch the session of the next.
 */
export class SessionStore {
  private current: Session | null = null;
  private state: SessionState = { status: 'booting' };
  private listeners = new Set<() => void>();
  /** Storage writes run one after another, in the order they were asked for. */
  private queue: Promise<unknown> = Promise.resolve();
  epoch = 0;

  constructor(private readonly storage: SessionStorage) {}

  getState = (): SessionState => this.state;
  get tokens(): Session | null {
    return this.current;
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private setState(next: SessionState): void {
    this.state = next;
    this.listeners.forEach((fn) => fn());
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Called once at start. Unreadable or damaged storage means signing in again, never a crash. */
  async load(): Promise<void> {
    let session: Session | null = null;
    try {
      const blob = await this.enqueue(() => this.storage.read());
      const parsed = blob === null ? null : sessionSchema.safeParse(JSON.parse(blob));
      session = parsed?.success ? parsed.data : null;
    } catch {
      session = null;
    }
    if (this.state.status !== 'booting') return;
    this.current = session;
    this.setState(
      session ? { status: 'authenticated', user: session.user } : { status: 'anonymous' },
    );
  }

  async signIn(res: AuthResponse): Promise<void> {
    this.epoch++;
    await this.replace(res, this.epoch);
  }

  /**
   * Stores rotated tokens: storage first, memory second, so an app kill in between cannot lose the only valid refresh
   * token. Returns false if the session ended meanwhile (the tokens are dropped).
   */
  async replace(res: AuthResponse, epoch: number): Promise<boolean> {
    const next: Session = {
      user: res.user,
      accessToken: res.accessToken,
      refreshToken: res.refreshToken,
    };
    const write = () => this.storage.write(JSON.stringify(next));
    await this.enqueue(async () => {
      if (epoch !== this.epoch) return;
      // The server has already rotated. If the Keystore fails twice, keep working from memory: losing the session
      // on the next cold start is better than losing it now.
      await write()
        .catch(write)
        .catch(() => undefined);
    });
    if (epoch !== this.epoch) return false;
    this.current = next;
    this.setState({ status: 'authenticated', user: next.user });
    return true;
  }

  /** Always ends in `anonymous`, even if the Keystore misbehaves. */
  async signOut(notice?: string): Promise<void> {
    this.epoch++;
    this.current = null;
    this.setState(notice ? { status: 'anonymous', notice } : { status: 'anonymous' });
    await this.enqueue(async () => {
      const clear = () => this.storage.clear();
      // If the entry cannot be deleted, overwrite it: a signed-out session must not come back after a restart.
      await clear()
        .catch(clear)
        .catch(() => this.storage.write('{}'))
        .catch(() => undefined);
    });
  }
}
