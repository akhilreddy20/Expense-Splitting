import {
  checkExpenseInput,
  computeShares,
  createExpenseRequestSchema,
  FULL_PERCENTAGE,
  MAX_AMOUNT_MINOR,
  parseMoney,
  type Category,
  type CreateExpenseWire,
  type ExpenseDto,
  type Share,
  type SplitType,
} from '@splitledger/shared';

/**
 * The expense form without React: what was typed, and what it means. Amounts stay text until they parse, and never
 * become a JavaScript number. The rules and the arithmetic are the server's own code from packages/shared.
 */
type ByPerson = Readonly<Record<string, string>>;

export interface Draft {
  description: string;
  category: Category | null;
  date: string;
  total: string;
  severalPayers: boolean;
  /** One payer pays the total. */
  payer: string;
  /** Several payers: amounts as typed. */
  paid: ByPerson;
  splitType: SplitType;
  /** Each split type keeps its own input, so switching back and forth loses nothing. */
  equal: readonly string[];
  exact: ByPerson;
  percentage: ByPerson;
  shares: ByPerson;
}

export type ContentWire = Omit<CreateExpenseWire, 'expenseKey'>;

export interface Evaluation {
  errors: { description?: string; total?: string; payers?: string; split?: string };
  /** People whose own entry cannot be read, for example "12.345". */
  unreadablePaid: readonly string[];
  unreadableShare: readonly string[];
  /** Still to be assigned; negative means too much. Null when there is nothing to add up. */
  payersLeft: bigint | null;
  /** Minor units for exact amounts, basis points for percentages. */
  splitLeft: bigint | null;
  /** What everybody will owe. Null until total and split add up. */
  preview: Share[] | null;
  /** Ready to send, or null while something is missing. */
  content: ContentWire | null;
}

const plain = (minor: bigint) => `${minor / 100n}.${(minor % 100n).toString().padStart(2, '0')}`;
/** 5000 basis points is "50", 3333 is "33.33". */
const percent = (basisPoints: bigint) => plain(basisPoints).replace(/\.?0+$/, '');
const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n);

export function newDraft(me: string, people: readonly string[], today: string): Draft {
  return {
    description: '',
    category: null,
    date: today,
    total: '',
    severalPayers: false,
    payer: me,
    paid: {},
    splitType: 'equal',
    equal: people,
    exact: {},
    percentage: {},
    shares: Object.fromEntries(people.map((id) => [id, '1'])),
  };
}

export function draftFrom(e: ExpenseDto): Draft {
  const { shares, type } = e.split;
  const entries = (of: SplitType, text: (s: (typeof shares)[number]) => string) =>
    type === of ? Object.fromEntries(shares.map((s) => [s.userId, text(s)])) : {};
  const people = shares.map((s) => s.userId);
  return {
    description: e.description,
    category: e.category,
    date: e.expenseDate,
    total: plain(e.totalMinor),
    severalPayers: e.payers.length > 1,
    payer: e.payers[0]?.userId ?? '',
    paid: Object.fromEntries(e.payers.map((p) => [p.userId, plain(p.paidMinor)])),
    splitType: type,
    equal: people,
    exact: entries('exact', (s) => plain(s.owedMinor)),
    percentage: entries('percentage', (s) => percent(BigInt(s.input ?? '0'))),
    shares:
      type === 'shares'
        ? entries('shares', (s) => s.input ?? '')
        : Object.fromEntries(people.map((id) => [id, '1'])),
  };
}

const parseCount = (text: string): bigint | null => {
  const t = text.trim();
  return /^\d{1,4}$/.test(t) && Number(t) <= 1000 ? BigInt(t) : null;
};
/** "33.33" percent and 33.33 rupees read the same: two decimals, so the result is in basis points. */
const parsePercent = (text: string): bigint | null => {
  const bp = parseMoney(text);
  return bp !== null && bp <= FULL_PERCENTAGE ? bp : null;
};

/** Empty and zero mean "not part of it". */
function read(typed: ByPerson, people: readonly string[], parse: (t: string) => bigint | null) {
  const entries: { userId: string; value: bigint }[] = [];
  const unreadable: string[] = [];
  for (const userId of people) {
    const text = typed[userId]?.trim() ?? '';
    if (text === '') continue;
    const value = parse(text);
    if (value === null) unreadable.push(userId);
    else if (value > 0n) entries.push({ userId, value });
  }
  return { entries, unreadable, total: sum(entries.map((e) => e.value)) };
}

function readTotal(text: string): { value: bigint | null; error?: string } {
  if (text.trim() === '') return { value: null, error: 'Enter an amount.' };
  const value = parseMoney(text);
  if (value === null) return { value, error: 'This is not an amount. Example: 1234.50' };
  if (value === 0n) return { value: null, error: 'Enter an amount.' };
  if (value > MAX_AMOUNT_MINOR) return { value: null, error: 'This amount is too large.' };
  return { value };
}

/**
 * `people` are the ids that may take part right now. Anyone else in the draft is ignored, so if somebody leaves the
 * group while the form is open, they simply disappear from it.
 */
export function evaluate(draft: Draft, people: readonly string[], expenseKey: string): Evaluation {
  const errors: Evaluation['errors'] = {};
  const total = readTotal(draft.total);
  if (total.error) errors.total = total.error;
  if (!createExpenseRequestSchema.shape.description.safeParse(draft.description).success)
    errors.description = 'Say what it was for (up to 200 characters).';

  // ------------------------------------------------------------------------------------- who paid
  const paid = read(draft.paid, people, parseMoney);
  let payers: ContentWire['payers'] = [];
  let payersLeft: bigint | null = null;
  if (draft.severalPayers) {
    payers = paid.entries.map((e) => ({ userId: e.userId, paidMinor: e.value.toString() }));
    payersLeft = total.value === null ? null : total.value - paid.total;
    if (paid.unreadable.length > 0) errors.payers = 'One of the amounts cannot be read.';
    else if (payers.length === 0) errors.payers = 'Enter who paid how much.';
    else if (payersLeft !== null && payersLeft !== 0n)
      errors.payers = 'The payments do not add up to the total.';
  } else if (!people.includes(draft.payer)) errors.payers = 'Choose who paid.';
  else if (total.value !== null)
    payers = [{ userId: draft.payer, paidMinor: total.value.toString() }];

  // ------------------------------------------------------------------------------------- who owes
  let split: ContentWire['split'];
  let splitLeft: bigint | null = null;
  let unreadableShare: string[] = [];
  if (draft.splitType === 'equal') {
    split = { type: 'equal', participants: draft.equal.filter((id) => people.includes(id)) };
    if (split.participants.length === 0) errors.split = 'Choose at least one person.';
  } else {
    const parse = { exact: parseMoney, percentage: parsePercent, shares: parseCount };
    const typed = read(draft[draft.splitType], people, parse[draft.splitType]);
    unreadableShare = typed.unreadable;
    if (draft.splitType === 'exact') {
      splitLeft = total.value === null ? null : total.value - typed.total;
      const shares = typed.entries.map((e) => ({
        userId: e.userId,
        amountMinor: e.value.toString(),
      }));
      split = { type: 'exact', shares };
    } else if (draft.splitType === 'percentage') {
      splitLeft = FULL_PERCENTAGE - typed.total;
      const shares = typed.entries.map((e) => ({ userId: e.userId, basisPoints: Number(e.value) }));
      split = { type: 'percentage', shares };
    } else {
      const shares = typed.entries.map((e) => ({ userId: e.userId, count: Number(e.value) }));
      split = { type: 'shares', shares };
    }
    if (unreadableShare.length > 0) errors.split = 'One of the entries cannot be read.';
    else if (split.shares.length === 0) errors.split = 'Enter at least one share.';
    else if (splitLeft !== null && splitLeft !== 0n)
      errors.split = 'The shares do not add up to the total.';
  }

  const content: ContentWire = {
    description: draft.description.trim(),
    category: draft.category,
    expenseDate: draft.date,
    totalMinor: (total.value ?? 0n).toString(),
    payers,
    split,
  };
  const shape = createExpenseRequestSchema.shape;
  let preview: Share[] | null = null;
  if (total.value !== null && !errors.split) {
    const parsed = shape.split.safeParse(split);
    if (parsed.success) preview = computeShares(expenseKey, total.value, parsed.data);
  }
  // The last word has the server's own schema and check, so the form never sends what the server would refuse.
  const parsed = createExpenseRequestSchema.safeParse({ expenseKey, ...content });
  const complete =
    Object.keys(errors).length === 0 && parsed.success && checkExpenseInput(parsed.data).ok;
  return {
    errors,
    unreadablePaid: draft.severalPayers ? paid.unreadable : [],
    unreadableShare,
    payersLeft,
    splitLeft,
    preview,
    content: complete ? content : null,
  };
}
