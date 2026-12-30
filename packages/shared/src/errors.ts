import { z } from 'zod';

/** Every error code the API can return, with its HTTP status. One table so server and mobile cannot drift. */
export const ERROR_STATUS = {
  VALIDATION_FAILED: 400,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  TOKEN_EXPIRED: 401,
  REFRESH_INVALID: 401,
  REFRESH_REUSED: 401,
  FORBIDDEN_ROLE: 403,
  NOT_FOUND: 404,
  INVITE_INVALID: 404,
  EMAIL_TAKEN: 409,
  EXPENSE_EXISTS: 409,
  EXPENSE_VERSION_CONFLICT: 409,
  EXPENSE_DELETED: 409,
  GROUP_HAS_BALANCES: 409,
  LAST_OWNER: 409,
  MEMBER_LEFT: 409,
  ALREADY_MEMBER: 409,
  MEMBER_HAS_BALANCE: 409,
  GROUP_ARCHIVED: 409,
  PAYLOAD_TOO_LARGE: 413,
  IDEMPOTENCY_KEY_REUSED: 422,
  PARTICIPANT_NOT_MEMBER: 422,
  UNBALANCED_SPLIT: 422,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  DEPENDENCY_UNAVAILABLE: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;
export const ERROR_CODES = Object.keys(ERROR_STATUS) as ErrorCode[];

/** The one error response shape (docs/design/overall-lld.md section 3). */
export const apiErrorBodySchema = z.object({
  error: z.object({
    code: z.enum(ERROR_CODES as [ErrorCode, ...ErrorCode[]]),
    message: z.string(),
    requestId: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});
export type ApiErrorBody = z.infer<typeof apiErrorBodySchema>;
