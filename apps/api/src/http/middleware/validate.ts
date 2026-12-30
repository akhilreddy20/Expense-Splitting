import type { RequestHandler } from 'express';
import type { ZodType } from 'zod';
import { AppError } from '../../lib/errors';

export interface Schemas {
  params?: ZodType;
  query?: ZodType;
  body?: ZodType;
}

function fieldErrors(issues: { path: PropertyKey[]; message: string }[]): Record<string, unknown> {
  const fields: Record<string, string> = {};
  for (const i of issues) fields[i.path.map(String).join('.') || '(root)'] ??= i.message;
  return { fields };
}

/** Validated values replace the raw ones; bodies are strict, so unknown keys fail here. */
export function validate(schemas: Schemas): RequestHandler {
  return (req, _res, next) => {
    try {
      for (const part of ['params', 'query', 'body'] as const) {
        const schema = schemas[part];
        if (!schema) continue;
        const input = part === 'body' ? (req.body ?? {}) : req[part];
        const r = schema.safeParse(input);
        if (!r.success) {
          throw new AppError(
            'VALIDATION_FAILED',
            'Some fields are invalid.',
            fieldErrors(r.error.issues),
          );
        }
        if (part === 'body') req.body = r.data;
        else
          Object.defineProperty(req, part, { value: r.data, configurable: true, enumerable: true });
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}
