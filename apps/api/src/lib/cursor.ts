import { expenseDateSchema } from '@splitledger/shared';
import { z } from 'zod';
import { AppError } from './errors';

/** Position in the expense list: "continue after this item" (ADR-010, ADR-017). */
export interface ExpenseCursor {
  expenseDate: string;
  firstSeq: string;
}

const schema = z.tuple([expenseDateSchema, z.string().regex(/^\d{1,18}$/)]);

export function encodeCursor(c: ExpenseCursor): string {
  return Buffer.from(JSON.stringify([c.expenseDate, c.firstSeq])).toString('base64url');
}

/** It holds no secret and grants nothing (the group comes from the guarded path), but it is input like any other. */
export function decodeCursor(text: string): ExpenseCursor {
  try {
    const raw: unknown = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    const [expenseDate, firstSeq] = schema.parse(raw);
    return { expenseDate, firstSeq };
  } catch {
    throw new AppError('VALIDATION_FAILED', 'Some fields are invalid.', {
      fields: { cursor: 'This position is not valid. Load the list again.' },
    });
  }
}
