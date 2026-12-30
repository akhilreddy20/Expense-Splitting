import { z } from 'zod';
import { singleLineText } from './text';

/** Lower case, as PostgreSQL returns it: otherwise one person written in two ways would pass as two people. */
export const Uuid = z.uuid().toLowerCase();
export const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));
/** Length counts Unicode code points (an emoji is one); the server NFKC-normalizes before hashing. */
export const Password = z.string().min(10).max(128);
export const DisplayName = singleLineText(80);
export const DeviceLabel = singleLineText(60).optional();

const IsoDateTime = z.iso.datetime();

export const registerRequestSchema = z
  .object({ email: Email, password: Password, displayName: DisplayName, deviceLabel: DeviceLabel })
  .strict();
export type RegisterRequest = z.infer<typeof registerRequestSchema>;

export const loginRequestSchema = z
  .object({ email: Email, password: z.string().min(1).max(128), deviceLabel: DeviceLabel })
  .strict();
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const refreshRequestSchema = z
  .object({ refreshToken: z.string().min(20).max(200) })
  .strict();
export type RefreshRequest = z.infer<typeof refreshRequestSchema>;

export const emptyBodySchema = z.object({}).strict();

export const userDtoSchema = z.object({ id: Uuid, email: Email, displayName: DisplayName });
export type UserDto = z.infer<typeof userDtoSchema>;

export const authResponseSchema = z.object({
  user: userDtoSchema,
  accessToken: z.string(),
  accessTokenExpiresAt: IsoDateTime,
  refreshToken: z.string(),
  refreshTokenExpiresAt: IsoDateTime,
});
export type AuthResponse = z.infer<typeof authResponseSchema>;

export const meResponseSchema = z.object({ user: userDtoSchema });
export type MeResponse = z.infer<typeof meResponseSchema>;
