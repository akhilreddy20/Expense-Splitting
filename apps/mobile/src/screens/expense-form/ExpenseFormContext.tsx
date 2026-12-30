import { createContext, useContext } from 'react';
import type { SupportedCurrency } from '@splitledger/shared';
import type { Draft, Evaluation } from '../../expenses/draft';

export interface FormPerson {
  userId: string;
  /** "Ann (you)", "Lee (left)" */
  name: string;
}

export interface ExpenseForm {
  editing: boolean;
  currency: SupportedCurrency;
  people: readonly FormPerson[];
  draft: Draft;
  update: (patch: Partial<Draft>) => void;
  result: Evaluation;
  /** Errors are shown from the first attempt to save, not while the form is still empty. */
  showErrors: boolean;
  dateError?: string;
  /** The last attempt got no answer, and nothing was changed since: trying again repeats the same request. */
  unknown: boolean;
  /** What somebody else saved while this form was open. */
  conflict: string | null;
  busy: boolean;
  error: unknown;
  save: () => void;
}

export const ExpenseFormContext = createContext<ExpenseForm | null>(null);

export function useExpenseForm(): ExpenseForm {
  const form = useContext(ExpenseFormContext);
  if (!form) throw new Error('ExpenseFormNavigator is missing');
  return form;
}
