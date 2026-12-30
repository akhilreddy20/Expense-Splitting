import { z } from 'zod';
import { SPLIT_TYPES } from '../enums';
import { positiveMinorSchema, signedMinorSchema } from '../money';
import { DisplayName, Uuid } from './auth';
import { Currency } from './groups';
import { singleLineText } from './text';

export const CATEGORIES = [
  'food',
  'groceries',
  'travel',
  'stay',
  'home',
  'fun',
  'shopping',
  'other',
] as const;
export type Category = (typeof CATEGORIES)[number];

/** Payers and participants per expense. */
export const MAX_PEOPLE = 100;

const nobodyTwice = <T>(list: T[], userId: (item: T) => string) =>
  new Set(list.map(userId)).size === list.length;
const people = <T extends z.ZodType<{ userId: string }>>(item: T) =>
  z
    .array(item)
    .min(1)
    .max(MAX_PEOPLE)
    .refine((list) => nobodyTwice(list, (x) => x.userId), 'Someone is listed twice.');

export const payerSchema = z.strictObject({ userId: Uuid, paidMinor: positiveMinorSchema });
export type Payer = z.output<typeof payerSchema>;

/** Exactly what the user entered. Calculated shares are never accepted. */
export const splitSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('equal'),
    participants: z
      .array(Uuid)
      .min(1)
      .max(MAX_PEOPLE)
      .refine((list) => nobodyTwice(list, (x) => x), 'Someone is listed twice.'),
  }),
  z.strictObject({
    type: z.literal('exact'),
    shares: people(z.strictObject({ userId: Uuid, amountMinor: positiveMinorSchema })),
  }),
  z.strictObject({
    type: z.literal('percentage'),
    shares: people(z.strictObject({ userId: Uuid, basisPoints: z.int().min(1).max(10_000) })),
  }),
  z.strictObject({
    type: z.literal('shares'),
    shares: people(z.strictObject({ userId: Uuid, count: z.int().min(1).max(1_000) })),
  }),
]);
export type Split = z.output<typeof splitSchema>;

/** A calendar day without a time zone. The upper limit ("tomorrow") depends on the clock, so the server checks it. */
export const expenseDateSchema = z.iso
  .date()
  .refine((d) => d >= '2000-01-01', 'Too far in the past.');

const content = {
  description: singleLineText(200),
  category: z.enum(CATEGORIES).nullable().default(null),
  expenseDate: expenseDateSchema,
  totalMinor: positiveMinorSchema,
  payers: people(payerSchema),
  split: splitSchema,
};

export const createExpenseRequestSchema = z.strictObject({ expenseKey: Uuid, ...content });
export type CreateExpenseRequest = z.output<typeof createExpenseRequestSchema>;
export type CreateExpenseWire = z.input<typeof createExpenseRequestSchema>;

/** Replaces the whole content. `baseVersion` is the version the user was looking at. */
export const editExpenseRequestSchema = z.strictObject({ baseVersion: z.int().min(1), ...content });
export type EditExpenseRequest = z.output<typeof editExpenseRequestSchema>;
export type EditExpenseWire = z.input<typeof editExpenseRequestSchema>;

export type ExpenseContent = Omit<CreateExpenseRequest, 'expenseKey'>;

export const deleteExpenseQuerySchema = z.strictObject({
  baseVersion: z.coerce.number().int().min(1),
});
export const listExpensesQuerySchema = z.strictObject({
  cursor: z.string().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export const expenseParamsSchema = z.object({ groupId: Uuid, expenseKey: Uuid });

// ------------------------------------------------------------------------------------ responses

export const personSchema = z.object({ userId: Uuid, displayName: DisplayName });
export type Person = z.output<typeof personSchema>;

export const expenseDtoSchema = z.object({
  expenseKey: Uuid,
  version: z.int(),
  deleted: z.boolean(),
  currency: Currency,
  description: z.string(),
  category: z.enum(CATEGORIES).nullable(),
  expenseDate: z.iso.date(),
  totalMinor: signedMinorSchema,
  payers: z.array(personSchema.extend({ paidMinor: signedMinorSchema })),
  split: z.object({
    type: z.enum(SPLIT_TYPES),
    /** `input` is what was typed (basis points, share count), to fill the edit form again. */
    shares: z.array(
      personSchema.extend({ owedMinor: signedMinorSchema, input: z.string().nullable() }),
    ),
  }),
  createdBy: personSchema,
  createdAt: z.iso.datetime(),
  editedBy: personSchema.nullable(),
  editedAt: z.iso.datetime().nullable(),
});
/** Parsed: amounts are bigint. */
export type ExpenseDto = z.output<typeof expenseDtoSchema>;
/** On the wire: amounts are decimal strings. */
export type ExpenseWire = z.input<typeof expenseDtoSchema>;

export const expenseListItemSchema = z.object({
  expenseKey: Uuid,
  version: z.int(),
  description: z.string(),
  category: z.enum(CATEGORIES).nullable(),
  expenseDate: z.iso.date(),
  totalMinor: signedMinorSchema,
  /** At most two names; `payerCount` says how many there are. */
  payerNames: z.array(z.string()),
  payerCount: z.int(),
  yourPaidMinor: signedMinorSchema,
  yourOwedMinor: signedMinorSchema,
});
export type ExpenseListItem = z.output<typeof expenseListItemSchema>;
export type ExpenseListItemWire = z.input<typeof expenseListItemSchema>;
export const expenseListResponseSchema = z.object({
  items: z.array(expenseListItemSchema),
  nextCursor: z.string().nullable(),
});
export type ExpenseListWire = z.input<typeof expenseListResponseSchema>;

export const CHANGED_PARTS = [
  'description',
  'category',
  'date',
  'amount',
  'payers',
  'split',
] as const;
export type ChangedPart = (typeof CHANGED_PARTS)[number];

export const expenseHistoryItemSchema = z.object({
  version: z.int(),
  kind: z.enum(['create', 'edit', 'delete']),
  by: personSchema,
  at: z.iso.datetime(),
  description: z.string(),
  totalMinor: signedMinorSchema,
  changed: z.array(z.enum(CHANGED_PARTS)),
});
export const expenseDetailResponseSchema = z.object({
  expense: expenseDtoSchema,
  history: z.array(expenseHistoryItemSchema),
});
export type ExpenseDetail = z.output<typeof expenseDetailResponseSchema>;
export type ExpenseDetailWire = z.input<typeof expenseDetailResponseSchema>;

export const balancesResponseSchema = z.object({
  currency: Currency,
  /** Positive: the group owes this person. Negative: this person owes. The list sums to zero. */
  items: z.array(personSchema.extend({ active: z.boolean(), balanceMinor: signedMinorSchema })),
});
export type Balances = z.output<typeof balancesResponseSchema>;
export type BalancesWire = z.input<typeof balancesResponseSchema>;
