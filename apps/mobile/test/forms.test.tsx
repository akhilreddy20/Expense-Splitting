import { registerRequestSchema } from '@splitledger/shared';
import { ERROR_CODES } from '@splitledger/shared';
import { act, renderHook } from '@testing-library/react-native';
import { ApiError, errorText, NetworkError } from '../src/api/errors';
import { serverFieldErrors, useAction, validate } from '../src/forms/forms';
import { deferred } from './fakes';

describe('useAction', () => {
  it('two taps before the screen redraws run the action once, and it can run again afterwards', async () => {
    const gate = deferred();
    const work = jest.fn(() => gate.promise);
    const { result } = await renderHook(() => useAction(work));
    await act(async () => {
      void result.current.run();
      void result.current.run();
    });
    expect(work).toHaveBeenCalledTimes(1);
    expect(result.current.busy).toBe(true);
    await act(async () => gate.resolve());
    expect(result.current.busy).toBe(false);
    await act(async () => result.current.run());
    expect(work).toHaveBeenCalledTimes(2);
  });

  it('keeps the error until the next attempt', async () => {
    const work = jest.fn().mockRejectedValueOnce(new NetworkError()).mockResolvedValue(undefined);
    const { result } = await renderHook(() => useAction(work));
    await act(async () => result.current.run());
    expect(result.current.error).toBeInstanceOf(NetworkError);
    await act(async () => result.current.run());
    expect(result.current.error).toBeNull();
  });
});

describe('validate', () => {
  it('uses the shared schema for the rules and our own words for the messages', () => {
    const r = validate(registerRequestSchema, { displayName: ' ', email: 'x', password: 'short' });
    expect(r).toEqual({
      ok: false,
      errors: {
        displayName: 'Enter your name (up to 80 characters).',
        email: 'Enter a valid email address.',
        password: 'Use 10 to 128 characters.',
      },
    });
  });

  it('only a validation error from the server marks fields', () => {
    expect(
      serverFieldErrors(
        new ApiError('VALIDATION_FAILED', 400, { fields: { email: 'x', other: 'y' } }),
      ),
    ).toEqual({
      email: 'Enter a valid email address.',
    });
    expect(serverFieldErrors(new ApiError('EMAIL_TAKEN', 409))).toEqual({});
    expect(serverFieldErrors(new NetworkError())).toEqual({});
  });
});

describe('errorText', () => {
  it('has a sentence for every server code and never shows the code itself', () => {
    for (const code of ERROR_CODES) {
      const text = errorText(new ApiError(code, 400));
      expect(text).toMatch(/^[A-Z].*\.$/);
      expect(text).not.toContain(code);
    }
  });

  it('a code from a newer server gets a sentence that fits its status', () => {
    const text = (status: number) => errorText(new ApiError('UNKNOWN', status));
    expect(text(409)).toContain('changed in the meantime');
    expect(text(422)).toContain('update the app');
    expect(text(404)).toBe(errorText(new ApiError('NOT_FOUND', 404)));
    expect(text(401)).toContain('sign in');
    expect(text(403)).toContain('not allowed');
    expect(text(429)).toContain('wait');
  });

  it('says how long to wait, and tells offline from server trouble', () => {
    expect(errorText(new ApiError('RATE_LIMITED', 429, { retryAfterSeconds: 42 }))).toContain(
      '42 seconds',
    );
    expect(errorText(new ApiError('RATE_LIMITED', 429, { retryAfterSeconds: 3500 }))).toContain(
      '59 minutes',
    );
    expect(errorText(new NetworkError('server'))).not.toContain('internet');
    expect(errorText(new Error('secret internals'))).not.toContain('secret');
  });
});
