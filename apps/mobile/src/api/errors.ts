import type { ErrorCode } from '@splitledger/shared';

/** The server answered with one of our error codes. */
export class ApiError extends Error {
  constructor(
    /** 'UNKNOWN': a code from a newer server. The status still says what kind of problem it is. */
    readonly code: ErrorCode | 'UNKNOWN',
    readonly status: number,
    readonly details?: Record<string, unknown>,
  ) {
    super(code);
    this.name = 'ApiError';
  }
}

/** No usable answer: offline or timed out ('offline'), or a 5xx ('server'). The session is always kept. */
export class NetworkError extends Error {
  constructor(readonly kind: 'offline' | 'server' = 'offline') {
    super(kind);
    this.name = 'NetworkError';
  }
}

/** The session this request belonged to is gone (revoked, signed out, or another user signed in). */
export class SessionEndedError extends Error {
  constructor() {
    super('session ended');
    this.name = 'SessionEndedError';
  }
}

/** Exhaustive on purpose: a new server code does not compile until it has a text here. */
const TEXT: Record<ErrorCode, string> = {
  VALIDATION_FAILED: 'Please check the highlighted fields.',
  UNAUTHENTICATED: 'Please sign in again.',
  INVALID_CREDENTIALS: 'Email or password is incorrect.',
  TOKEN_EXPIRED: 'Please sign in again.',
  REFRESH_INVALID: 'Please sign in again.',
  REFRESH_REUSED: 'You were signed out for your security. Please sign in again.',
  FORBIDDEN_ROLE: 'Only an owner can do this.',
  NOT_FOUND: 'This is no longer available.',
  INVITE_INVALID: 'This code is invalid or expired.',
  EMAIL_TAKEN: 'An account with this email already exists.',
  EXPENSE_EXISTS: 'This expense was already added.',
  EXPENSE_VERSION_CONFLICT: 'Someone changed this expense in the meantime.',
  EXPENSE_DELETED: 'This expense was deleted.',
  GROUP_HAS_BALANCES: 'Settle all balances before archiving this group.',
  LAST_OWNER: 'A group needs an owner. Make someone else an owner first.',
  MEMBER_LEFT: 'This would change the balance of someone who left the group.',
  ALREADY_MEMBER: 'You are already in this group.',
  MEMBER_HAS_BALANCE: 'Settle up first: there is still an open balance.',
  GROUP_ARCHIVED: 'This group is archived and can no longer be changed.',
  PAYLOAD_TOO_LARGE: 'That is too much text.',
  IDEMPOTENCY_KEY_REUSED: 'This could not be saved. Please try again.',
  PARTICIPANT_NOT_MEMBER: 'Someone in this expense is not in the group.',
  UNBALANCED_SPLIT: 'The amounts do not add up to the total.',
  RATE_LIMITED: 'Too many attempts. Please wait a moment.',
  INTERNAL: 'Something went wrong. Please try again.',
  DEPENDENCY_UNAVAILABLE: 'The service is temporarily unavailable. Please try again.',
};

/** For codes this version does not know. */
function textForStatus(status: number): string {
  if (status === 401) return TEXT.UNAUTHENTICATED;
  if (status === 403) return 'You are not allowed to do this.';
  if (status === 404) return TEXT.NOT_FOUND;
  if (status === 409) return 'This changed in the meantime. Refresh and try again.';
  if (status === 429) return TEXT.RATE_LIMITED;
  return 'This was not accepted. Check your input, or update the app.';
}

/** The only place errors become words. Server `message` text is never shown. */
export function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    const wait = err.details?.retryAfterSeconds;
    if (err.code === 'RATE_LIMITED' && typeof wait === 'number') {
      return wait > 90
        ? `Too many attempts. Try again in ${Math.ceil(wait / 60)} minutes.`
        : `Too many attempts. Try again in ${wait} seconds.`;
    }
    const names = err.details?.names;
    if (err.code === 'MEMBER_LEFT' && Array.isArray(names) && names.length > 0) {
      return `This would change the balance of ${names.join(', ')}, who left the group.`;
    }
    return err.code === 'UNKNOWN' ? textForStatus(err.status) : TEXT[err.code];
  }
  if (err instanceof NetworkError) {
    return err.kind === 'server'
      ? TEXT.DEPENDENCY_UNAVAILABLE
      : 'No connection to the server. Check your internet and try again.';
  }
  if (err instanceof SessionEndedError) return TEXT.UNAUTHENTICATED;
  return TEXT.INTERNAL;
}
