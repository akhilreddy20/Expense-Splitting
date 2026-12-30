import { useCallback, useEffect, useRef, useState } from 'react';
import type { ZodType } from 'zod';
import { ApiError } from '../api/errors';

export type FieldErrors = Partial<Record<string, string>>;

/** The rules come from the shared schemas; only the wording is ours. */
const FIELD_TEXT: Record<string, string> = {
  email: 'Enter a valid email address.',
  password: 'Use 10 to 128 characters.',
  displayName: 'Enter your name (up to 80 characters).',
  name: 'Enter a name (up to 100 characters).',
  currency: 'Choose a currency.',
  code: 'Enter the invite code.',
  expenseDate: 'Choose a date up to today.',
};
const pick = (names: string[]): FieldErrors =>
  Object.fromEntries(names.filter((n) => FIELD_TEXT[n]).map((n) => [n, FIELD_TEXT[n]!]));

export function validate<T>(
  schema: ZodType<T>,
  values: unknown,
): { ok: true; data: T } | { ok: false; errors: FieldErrors } {
  const r = schema.safeParse(values);
  if (r.success) return { ok: true, data: r.data };
  return { ok: false, errors: pick(r.error.issues.map((i) => String(i.path[0] ?? ''))) };
}

/** The server checks again and may disagree (for example an older app version). Show it on the same fields. */
export function serverFieldErrors(err: unknown): FieldErrors {
  if (!(err instanceof ApiError) || err.code !== 'VALIDATION_FAILED') return {};
  const fields = err.details?.fields;
  return typeof fields === 'object' && fields !== null ? pick(Object.keys(fields)) : {};
}

/**
 * Runs one action at a time. The lock is a ref, not state: two taps can arrive before React draws the disabled button,
 * and only the expense writes have idempotency keys to catch the second one.
 */
export function useAction<A extends unknown[]>(fn: (...args: A) => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const locked = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const latest = useRef(fn);
  useEffect(() => {
    latest.current = fn;
  });

  const run = useCallback(async (...args: A) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError(null);
    try {
      await latest.current(...args);
    } catch (err) {
      if (mounted.current) setError(err);
    } finally {
      locked.current = false;
      if (mounted.current) setBusy(false);
    }
  }, []);
  return { run, busy, error };
}
