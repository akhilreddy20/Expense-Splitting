# Phase 2 LLD: Expenses, splits, ledger and balances

Status: **Gate A approved (`APPROVED: design Phase 2`), decisions D1 to D9 accepted as recommended. Gate B: built.** This document describes the code as built; section 12 lists what changed against the approved design and why. Companion: [`phase-2-hld.md`](phase-2-hld.md). Overall: [`overall-lld.md`](overall-lld.md).

---

## 1. Module design

### 1.1 New and changed files

```
packages/shared/src/
  split/engine.ts         allocate(), computeShares(): the split engine
  split/hash.ts           tieHash(): FNV-1a with a finalizer, 32 bit
  split/check.ts          checkExpenseInput(): do payers and split add up
  moneyText.ts            parseMoney(), formatMoney()
  schemas/expenses.ts     request and response schemas, CATEGORIES
  schemas/events.ts       (edit) payloads for expense.created, .edited, .deleted
  errors.ts               (edit) seven new codes
apps/api/src/
  http/middleware/idempotencyKey.ts   reads and validates the header, puts it on the request
  http/routes/expenses.ts             the six new routes, balances included
  services/ExpenseService.ts          create, edit, delete: owns the transaction
  services/ExpenseQueryService.ts     list, detail, balances
  services/expenseMath.ts             pure: effect per person, entries, deltas, change list
  repositories/ExpenseRepository.ts, LedgerRepository.ts, IdempotencyRepository.ts
  repositories/BalanceRepository.ts   replaces BalanceReadRepository
  lib/canonicalJson.ts, lib/cursor.ts
  db/postgres/pool.ts                 (edit) DATE stays a string
  db/postgres/migrations/0003_expense_guards.sql
apps/api/scripts/purge-idempotency.ts
apps/mobile/src/                      section 8
```

### 1.2 Module diagram

```mermaid
classDiagram
  class ExpenseService {
    +create(ctx, groupId, input) Outcome
    +edit(ctx, groupId, key, input) Outcome
    +remove(ctx, groupId, key, baseVersion) Outcome
  }
  class ExpenseQueryService {
    +list(groupId, userId, cursor, limit)
    +detail(groupId, key)
    +balances(groupId)
  }
  class IdempotencyRepository {
    +claim(tx, userId, ref) answer or null
    +answer(tx, userId, key, status, body)
  }
  class ExpenseRepository {
    +writeView(tx, group, user, op)
    +insertRevision(tx, r)
    +current(tx, groupId, key)
    +pointToSuccessor(tx, oldId, newId)
    +page(tx, group, user, after, limit)
    +history(tx, groupId, key)
  }
  class LedgerRepository {
    +post(tx, expenseId, entries, seq)
    +reverse(tx, expenseId, seq)
  }
  class BalanceRepository {
    +apply(tx, groupId, deltas, seq)
    +get(tx, groupId, userId)
    +anyOpen(tx, groupId)
    +list(tx, groupId)
  }
  class SplitEngine {
    <<pure, shared>>
    +computeShares(expenseKey, total, split)
  }
  class expenseMath {
    <<pure>>
    +toRevisionContent(key, input)
    +entriesOf(content)
    +effectOf(content)
    +delta(before, after)
    +changedParts(a, b)
  }
  ExpenseService --> IdempotencyRepository
  ExpenseService --> ExpenseRepository
  ExpenseService --> LedgerRepository
  ExpenseService --> BalanceRepository
  ExpenseService --> SplitEngine
  ExpenseService --> expenseMath
  ExpenseQueryService --> ExpenseRepository
  ExpenseQueryService --> BalanceRepository
```

**Caption.** The two pure boxes contain every calculation, so all arithmetic can be tested with thousands of random inputs and no database. The service only puts steps in order inside one transaction, and each repository owns one kind of row. Narrate it as "math is pure, the service is the script, repositories are the SQL".

`GroupSequenceRepository`, `MemberRepository` and `OutboxRepository` come from Phase 1 and are used unchanged. Dependency direction stays routes, services, repositories, db (ESLint).

### 1.3 Public interfaces

```ts
// packages/shared/src/split/engine.ts
export interface Weighted { userId: string; weight: bigint }          // weight >= 1
export interface Share { userId: string; owedMinor: bigint }
export function allocate(totalMinor: bigint, people: readonly Weighted[], tieSeed: string): Share[];
export function computeShares(expenseKey: string, totalMinor: bigint, split: Split): Share[];

// packages/shared/src/split/check.ts
export type AddsUp =
  | { ok: true }
  | { ok: false; part: 'payers' | 'split'; expected: bigint; actual: bigint };
export function checkExpenseInput(input: { totalMinor: bigint; payers: readonly Payer[]; split: Split }): AddsUp;
export function splitPeople(split: Split): string[];

// packages/shared/src/moneyText.ts
export function parseMoney(text: string): bigint | null;               // "1,234.5" -> 123450n
export function formatMoney(minor: bigint, currency: SupportedCurrency, o?: { sign?: boolean }): string;

// services/ExpenseService.ts
export interface WriteContext { userId: string; idempotency: IdempotencyRef; meta: EventMeta }   // ref = key, requestHash, method, path
export interface Outcome { status: number; body: ExpenseWire; replayed: boolean }

// services/expenseMath.ts
export type Effect = ReadonlyMap<string, bigint>;                      // userId -> paid minus owed
export function toRevisionContent(expenseKey: string, input: ExpenseContent): RevisionContent;  // input plus calculated shares
export function entriesOf(c: RevisionContent): LedgerEntry[];
export function effectOf(c: RevisionContent): Effect;
export function delta(before: Effect, after: Effect): Effect;          // without zeros
export function changedParts(a: RevisionContent, b: RevisionContent): ChangedPart[]; // empty: nothing to save
```

## 2. Data model: migration `0003_expense_guards.sql`

Applied to a scratch PostgreSQL 16 while designing; every result in the table below was observed there, and so was the opposite: a valid create, edit and delete commit, and leave a ledger that sums to zero. No table is added, so nothing changes for row level security (ADR-013).

```sql
-- 1. Stable order: the group sequence of revision 1, copied to every later revision.
--    NOT NULL without a default: fails loudly if expenses already exist instead of guessing an order. None do.
ALTER TABLE expenses ADD COLUMN first_seq bigint NOT NULL;
ALTER TABLE expenses ADD CONSTRAINT expenses_first_seq_valid
  CHECK (CASE WHEN version = 1 THEN first_seq = group_seq ELSE first_seq < group_seq END);
ALTER TABLE expenses ADD CONSTRAINT expenses_category_len CHECK (category IS NULL OR char_length(category) BETWEEN 1 AND 40);
DROP INDEX expenses_history_keyset_idx;
CREATE INDEX expenses_history_keyset_idx ON expenses (group_id, expense_date DESC, first_seq DESC)
  WHERE superseded_by_id IS NULL AND revision_kind <> 'delete';

-- 1b. The operation id is unique per author, like the idempotency key it comes from
DROP INDEX expenses_client_op_unique;
CREATE UNIQUE INDEX expenses_client_op_unique ON expenses (created_by, client_op_id) WHERE client_op_id IS NOT NULL;

-- 2. Revision chain (deferred, AFTER INSERT OR UPDATE ON expenses): expenses_chain_consistent()
--    insert: currency equals the group's; every payer and split person has a group_members row;
--            for version > 1 the predecessor has the same group, key and first_seq, version - 1,
--            is not a delete, and points to this row
--    update: superseded_by_id points to a row whose supersedes_id is this row

-- 3. Ledger matches the expense (deferred, AFTER INSERT ON ledger_transactions): ledger_matches_expense()
--    kind 'expense':          per person, SUM(entries) = paid - owed
--    kind 'expense_reversal': reverses an 'expense' transaction of the same expense and group,
--                             and per person the two add up to zero

-- 4. Idempotency: the row is claimed first and answered last, inside one transaction
ALTER TABLE idempotency_keys ALTER COLUMN response_status DROP NOT NULL, ALTER COLUMN response_body DROP NOT NULL;
--    deferred, AFTER INSERT ON idempotency_keys: idempotency_must_be_answered()
--    a committed key without a response is an error, so it can never be replayed as "nothing"
```

What the prototype rejected, with today's schema in comparison:

| Attempt | Today (`0000` to `0002`) | With `0003` |
|---|---|---|
| Revision 2 saved, pointer on revision 1 forgotten | accepted; the expense is listed twice | rejected |
| Pointer to a revision of another expense | accepted | rejected |
| Expense in another currency than the group | accepted | rejected |
| Someone outside the group in the split | stopped only by the ledger's foreign key, so not if their share is zero | rejected |
| A reversal that is not the exact opposite | accepted if it sums to zero | rejected |
| Editing a deleted expense | accepted | rejected |
| All ledger signs swapped (still sums to zero) | **accepted** | rejected |
| Idempotency key committed without a response | not possible (`NOT NULL`) | still not possible |

**Which query uses which index.**

| Query | Index |
|---|---|
| list: `WHERE group_id = $1 AND superseded_by_id IS NULL AND revision_kind <> 'delete' AND (expense_date, first_seq) < ($2, $3) ORDER BY expense_date DESC, first_seq DESC LIMIT $4` | `expenses_history_keyset_idx` (new order). Checked on 50,000 rows: one index range scan, 4 pages read, no sort |
| current revision: `WHERE expense_key = $1 AND group_id = $2 AND superseded_by_id IS NULL` | `expenses_key_version_unique` prefix; a handful of revisions |
| history: `WHERE expense_key = $1 AND group_id = $2 ORDER BY version` | same |
| payers and splits of a page: `WHERE expense_id = ANY($1)` | primary keys |
| reversal: entries of one transaction | `ledger_entries_txn_idx` |
| balances of a group | `balances` primary key prefix |
| claim: `INSERT ... ON CONFLICT (user_id, key) DO NOTHING` | `idempotency_keys` primary key |

**A trap found while designing.** node-postgres turns a `DATE` into a JavaScript `Date` at local midnight. In India, 31 December becomes `2026-12-30T18:30:00Z`, the wrong day as soon as it is sent as JSON. `pool.ts` therefore registers `types.setTypeParser(1082, (v) => v)`: a date stays the text `2026-12-31` everywhere. A test starts one process per time zone, because changing `TZ` inside a Jest test has no effect.

## 3. API contracts

Conventions from Phase 1 apply: base path `/v1`, strict bodies, one error shape, 404 for non-members. Amounts are decimal strings of minor units. Dates are `YYYY-MM-DD`, without a time zone, because "the dinner was on the 31st" has none.

```ts
export const CATEGORIES = ['food','groceries','travel','stay','home','fun','shopping','other'] as const;

const Payer = z.strictObject({ userId: Uuid, paidMinor: positiveMinorSchema });
const Split = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('equal'),      participants: z.array(Uuid).min(1).max(100) }),
  z.strictObject({ type: z.literal('exact'),      shares: list(z.strictObject({ userId: Uuid, amountMinor: positiveMinorSchema })) }),
  z.strictObject({ type: z.literal('percentage'), shares: list(z.strictObject({ userId: Uuid, basisPoints: z.int().min(1).max(10_000) })) }),
  z.strictObject({ type: z.literal('shares'),     shares: list(z.strictObject({ userId: Uuid, count: z.int().min(1).max(1_000) })) }),
]);                                                        // list(x) = z.array(x).min(1).max(100)
const ExpenseInput = {
  description: singleLineText(200),
  category: z.enum(CATEGORIES).nullable().default(null),
  expenseDate: z.iso.date(),                               // 2000-01-01 up to tomorrow (UTC), see below
  totalMinor: positiveMinorSchema,
  payers: z.array(Payer).min(1).max(100),
  split: Split,
};
const CreateExpense = z.strictObject({ expenseKey: Uuid, ...ExpenseInput });      // nobody listed twice
const EditExpense   = z.strictObject({ baseVersion: z.int().min(1), ...ExpenseInput });

const ExpenseDto = z.object({
  expenseKey: Uuid, version: z.int(), deleted: z.boolean(), currency: Currency,
  description: z.string(), category: z.enum(CATEGORIES).nullable(), expenseDate: z.iso.date(), totalMinor: Minor,
  payers: z.array(z.object({ userId: Uuid, displayName: z.string(), paidMinor: Minor })),
  split: z.object({ type: z.enum(SPLIT_TYPES),
    shares: z.array(z.object({ userId: Uuid, displayName: z.string(), owedMinor: Minor, input: z.string().nullable() })) }),
  createdBy: Person, createdAt: z.iso.datetime(), editedBy: Person.nullable(), editedAt: z.iso.datetime().nullable(),
});                                                        // Person = { userId, displayName }; never an email
```

"Up to tomorrow (UTC)": a phone in Auckland is almost a day ahead of the server, and its "today" must be accepted.

| Endpoint | Request | Success | Errors |
|---|---|---|---|
| `POST /groups/:groupId/expenses` (write) | `CreateExpense`, header `Idempotency-Key` | `201` `ExpenseDto` | `400`; `404`; `409 GROUP_ARCHIVED`, `EXPENSE_EXISTS`; `422 UNBALANCED_SPLIT`, `PARTICIPANT_NOT_MEMBER`, `IDEMPOTENCY_KEY_REUSED` |
| `PUT /groups/:groupId/expenses/:expenseKey` (write) | `EditExpense`, header | `200` `ExpenseDto`; identical content is a no-op with the current version | as above, plus `409 EXPENSE_VERSION_CONFLICT`, `EXPENSE_DELETED`, `MEMBER_LEFT` |
| `DELETE /groups/:groupId/expenses/:expenseKey?baseVersion=n` (write) | header, no body | `200` `ExpenseDto` with `deleted: true` | `404`, `409` as for edit |
| `GET /groups/:groupId/expenses?cursor&limit` (read) | `limit` 1 to 50, default 20 | `200` `{ items: ExpenseListItem[], nextCursor: string \| null }` | `400` for a damaged cursor |
| `GET /groups/:groupId/expenses/:expenseKey` (read) | | `200` `{ expense: ExpenseDto, history: HistoryItem[] }`; a deleted expense is still readable | `404` |
| `GET /groups/:groupId/balances` (read) | | `200` `{ currency, items: { userId, displayName, active, balanceMinor }[] }`; sums to zero | `404` |
| `DELETE /groups/:groupId` (Phase 1, changed by D6) | | | new: `409 GROUP_HAS_BALANCES` |

`ExpenseListItem` = `expenseKey, version, description, category, expenseDate, totalMinor, payerNames` (first two) `, payerCount, yourPaidMinor, yourOwedMinor`. `HistoryItem` = `version, kind, by, at, description, totalMinor, changed[]`, computed by `changedParts`.

Reads work in archived groups; writes do not. The header must be a UUID, because it is also stored as `client_op_id`; a missing or malformed one is `400 VALIDATION_FAILED` with `fields: { 'Idempotency-Key': ... }`. A replayed answer carries `Idempotent-Replay: true`.

**New error codes.** `EXPENSE_EXISTS` 409, `EXPENSE_VERSION_CONFLICT` 409 with `{ currentVersion }`, `EXPENSE_DELETED` 409 (whatever `baseVersion` says), `MEMBER_LEFT` 409 with `{ names }`, `GROUP_HAS_BALANCES` 409, `UNBALANCED_SPLIT` 422 with `{ part, expectedMinor, actualMinor }`, `PARTICIPANT_NOT_MEMBER` 422 with `{ userIds }`, `IDEMPOTENCY_KEY_REUSED` 422 (shorter than the name in `overall-lld.md`, which is updated).

**Outbox payloads** (amounts as strings; `people` is everyone the notifier will address in Phase 6):

| Event | Payload besides `meta` |
|---|---|
| `expense.created` | `groupId, expenseKey, version, description, category, expenseDate, currency, totalMinor, people` |
| `expense.edited` | the same, plus `changed[]` and `previousTotalMinor` |
| `expense.deleted` | `groupId, expenseKey, version, description, currency, totalMinor, people` |

`group_changes` gets one row per write: `entity_type 'expense'`, `entity_id = expenseKey`, `op` create, update or delete.

## 4. Sequence diagrams

### 4.1 Create, with a retry

```mermaid
sequenceDiagram
  autonumber
  participant App
  participant S as ExpenseService
  participant PG as PostgreSQL

  App->>S: POST expense, key K
  S->>S: split engine, payers and split add up?
  S->>PG: BEGIN, claim K (insert, unique)
  S->>PG: lock group row
  S->>PG: read group and members under the lock
  S->>PG: allocate sequence, insert revision, payers, splits
  S->>PG: insert ledger transaction and entries
  S->>PG: add to balances (ordered by user id)
  S->>PG: insert change row and outbox row, store answer for K
  PG-->>S: COMMIT (all checks run here)
  S--xApp: 201, but the connection drops
  App->>S: POST again, same key K, same body
  S->>PG: BEGIN, claim K finds the row
  PG-->>S: same request hash, stored answer
  S-->>App: 201, Idempotent-Replay: true
```

**Caption.** The key is claimed first and answered last inside the same transaction, so a stored key always means a finished expense, and an unfinished expense leaves no key behind. If two requests with the same key overlap, the second one simply waits at the claim until the first has ended. Narrate the dropped connection: the phone cannot know whether the server succeeded, and with a key it does not need to know.

### 4.2 Two people edit the same expense

```mermaid
sequenceDiagram
  autonumber
  participant A as Ann
  participant B as Bob
  participant S as ExpenseService
  participant PG as PostgreSQL

  Note over A,B: both have version 1 open
  A->>S: PUT baseVersion 1, total 120
  B->>S: PUT baseVersion 1, description "Dinner + taxi"
  S->>PG: Ann: lock group, current version is 1
  S->>PG: Ann: revision 2, reversal of T1, new T3
  PG-->>A: 200, version 2
  S->>PG: Bob: gets the lock, current version is 2
  S-->>B: 409 EXPENSE_VERSION_CONFLICT, currentVersion 2
  B->>S: GET expense
  B->>S: PUT baseVersion 2, new key
  S-->>B: 200, version 3
```

**Caption.** The version check happens after the group lock, so there is no moment in which both edits can pass it. Bob loses nothing: his input stays in the form, he sees what Ann changed, and he saves again on top of it. Narrate it as "optimistic for people, pessimistic for the few milliseconds of the write".

## 5. State machines

### 5.1 Expense

```mermaid
stateDiagram-v2
  [*] --> Current: create (version 1)
  Current --> Current: edit (version + 1, old one superseded)
  Current --> Deleted: delete (version + 1, no payers or splits)
  Deleted --> [*]
  note right of Deleted
    Final. Still readable, history included.
    Edit or delete answers EXPENSE_DELETED.
  end note
```

**Caption.** An expense has only two states, and both edit and delete move forward by adding a revision. Deleted is final in this phase; restoring would be a new expense. Narrate that the row never changes, only a write-once pointer says "there is something newer".

### 5.2 Idempotency key

```mermaid
stateDiagram-v2
  [*] --> Claimed: insert wins the unique index
  Claimed --> Answered: response stored, COMMIT
  Claimed --> [*]: ROLLBACK, the key never existed
  Answered --> Answered: same key and hash, replay
  Answered --> Rejected: same key, other hash (422)
  Answered --> [*]: purged after 7 days
```

**Caption.** Claimed is only visible inside the running transaction; everybody else sees either nothing or a finished answer. Errors are not remembered: a request refused with 409 or 422 rolls back, so a corrected retry is judged again. Narrate the purge: after seven days the unique `client_op_id` on the expense still blocks a second copy.

## 6. Algorithms

### 6.1 Split engine: largest remainder

```
allocate(total, people[{userId, weight}], seed):
  W = sum(weight)
  for each person: share = total * weight / W        (integer division, rounds down)
                   rest  = total * weight mod W
  left = total - sum(share)                          0 <= left < number of people
  order people by: rest descending, tieHash(seed + ":" + userId) ascending, userId ascending
  the first `left` people get 1 more
  return in the input order

computeShares(expenseKey, total, split):
  exact       -> the amounts as entered (already checked to add up)
  equal       -> allocate, every weight 1
  percentage  -> allocate, weight = basis points (add up to 10,000)
  shares      -> allocate, weight = count
```

Integers only (`bigint`), O(n log n). Properties the tests assert for random input: shares add up to the total; every share is within one minor unit of the exact value; the order of the input does not matter; someone whose exact share is a whole number gets exactly that; equal weights differ by at most one unit; same input, same result. `seed` is the `expenseKey`, so the preview and the server agree, and an edit keeps the same person's odd paisa.

`tieHash` is 32-bit FNV-1a plus the MurmurHash3 finalizer (see ADR-015 for why): a few lines without a dependency, identical in Hermes and Node. It is for fairness, not security.

### 6.2 Do the numbers add up

Checked by the same pure function in the app and on the server: payers add up to the total; exact amounts add up to the total; percentages add up to 10,000 basis points. Otherwise `UNBALANCED_SPLIT` says which part and by how much, so the app can show "0.50 left to assign".

### 6.3 From expense to ledger

```
entries(payers, shares) = [ +paid for every payer ] + [ -owed for every share above zero ]
effect(person)          = paid - owed
delta(person)           = effect(new) - effect(old)        zeros are dropped
```

A person who paid and shares gets two entries, as in the worked example in `schema.md`: that keeps "paid 100, share 33.34" readable in the ledger. A reversal copies the stored entries with the opposite sign; it is never recalculated, so later changes to the split engine cannot damage it.

### 6.4 Request hash

`sha256(method + "\n" + path + "\n" + canonicalJson({ body, query }))`, with object keys sorted and amounts as strings. Validated values, not raw ones: two requests that differ only in spacing, key order or the letter case of an id are the same request. The path is rebuilt from the route and its validated ids.

### 6.5 List cursor

`base64url(JSON [expenseDate, firstSeq])`, for example `["2026-12-31","42"]`. Decoded and checked with Zod; it holds no secret and grants nothing, because the group always comes from the guarded path. The query asks for `limit + 1` rows: an extra row means there is a next page.

### 6.6 Reading and showing money

`parseMoney` works on text: remove spaces, accept grouping commas only where exactly three digits follow the last one, accept at most two decimals, reject everything else, build the `bigint` from the digits. `Number` is never involved. One special case: some keyboards offer only a comma, so a single comma followed by one or two digits at the end is a decimal comma (`12,50`). That cannot be confused with grouping, where three digits always follow the last comma.

`formatMoney` groups Indian style for INR (`₹1,23,456.70`) and in threes for the others. Property: `parseMoney(formatMoney(x)) = x` without the symbol.

## 7. Transactions and concurrency

READ COMMITTED, with the lock order of ADR-005: **B** idempotency key, **C** group row, **E** balances by user id. Members are read without their own locks: every membership writer also takes C.

**Create.** Ten statements between `BEGIN` and `COMMIT`; statements 5 and 6 write to several tables at once to save round trips. The arithmetic is done before `BEGIN`.

| # | Statement | Outcome |
|---|---|---|
| 1 | claim key: `INSERT ... ON CONFLICT DO NOTHING` | no row: read the stored one; other hash 422, same hash replay |
| 2 | `SELECT last_seq FROM group_sequences ... FOR UPDATE` | group lock |
| 3 | one query: currency, archived, everyone who is or was a member, and a revision this author already saved with this operation id | caller not active 404; operation known: answer from it; archived 409; participant not active 422 |
| 4 | `UPDATE group_sequences ... RETURNING` | sequence `s` |
| 5 | insert revision 1 with `first_seq = group_seq = s`, its payers and splits | unique `(expense_key, version)`: 409 `EXPENSE_EXISTS` |
| 6 | insert ledger transaction and entries | |
| 7 | upsert balances, values ordered by user id | |
| 8, 9 | insert `group_changes`; insert `outbox` | |
| 10 | store the answer on the key | |
| | `COMMIT` | deferred checks |

**Edit** adds between 3 and 4: read the current revision under the lock; compare `baseVersion`; if nothing changed, answer with the current version without allocating a sequence; refuse newly added people who are not active; compute `delta`; refuse if a departed person has a non-zero delta. Then insert revision `v + 1`, set the pointer on `v`, post the reversal, post the new transaction, apply `delta`.

**Delete** is an edit to "nothing": a `delete` revision that repeats the description and total, no payers or splits, only the reversal.

**No deadlock:** only one lock is contended inside a group, and it is always taken before the balances. **No lost update:** balances change by `balance + delta` inside SQL, under the group lock. **Leaving against adding:** both take the group lock; whoever comes second sees the result of the first.

**After the key was purged,** statement 3 still finds the revision that carries this operation id. If it says the same as the request, it is answered like a replay; otherwise `422`. The unique index on `(created_by, client_op_id)` is the last line of defence.

**Archived groups:** the three writes pass the route guard and are refused in statement 3. That way a repeated request, whose expense was saved before the group was archived, still gets its answer.

**Archive** (D6) checks under the group lock that no balance differs from zero.

**Reads** are one or two statements on a pooled connection, without `BEGIN` and `COMMIT`. This also changes the Phase 1 reads: two round trips less each.

## 8. Mobile design

### 8.1 Screens

```
GroupsScreen
  GroupScreen (new: expenses first)       my balance on top, then the expense list, "Add expense"
    ExpenseFormNavigator (add and edit)   a small stack of its own; owns the draft, both ids and saving
      FormScreen                          amount, description, paid by, split, date, category, preview
      PayersScreen                        one or several payers with amounts
      SplitScreen                         four types, live "left to assign"
    ExpenseDetailScreen                   shares, history, edit, delete
    BalancesScreen                        everyone's balance
    GroupInfoScreen (moved here)          members, invites, rename, archive, leave
```

`FlatList` with stable `renderItem`, `keyExtractor = expenseKey` and memoized rows. TanStack `useInfiniteQuery`, items merged by `expenseKey`, so an expense that moves between two pages is not shown twice. Render numbers on the phone go to `docs/metrics.md`.

### 8.2 Saving, step by step

```mermaid
stateDiagram-v2
  [*] --> Editing: form opened, expenseKey created
  Editing --> Sending: Save
  Sending --> Saved: 200 or 201
  Sending --> Unknown: no answer
  Unknown --> Sending: Try again
  Unknown --> Editing: input changed
  Sending --> Conflict: 409
  Conflict --> Editing: current version shown
  Sending --> Editing: 4xx
  Saved --> [*]
```

**Caption.** The form owns two ids: the expense key never changes, the operation key belongs to one exact content, so "Try again" reuses it and changed input gets a new one. "Unknown" is a state of its own, because after a lost answer the honest message is "we do not know yet, try again", and trying again is safe. Narrate the tricky path: if the user changes something after an unknown result and the first attempt had succeeded, the server answers `EXPENSE_EXISTS`, and the app opens the saved expense instead of adding a second one.

### 8.3 Details

- The preview uses `computeShares` from `packages/shared` and is replaced by the server's answer.
- Input in text fields is text until it parses; an amount never exists as a JavaScript `number`.
- The form without React is `expenses/draft.ts`: `evaluate(draft, people, expenseKey)` returns errors, what is left to assign, the preview, and the content to send or null. It ends with the server's own schema and check, so the form never sends what the server would refuse.
- The operation key is chosen by comparing the request text: same text, same key; any change (also a new `baseVersion`), new key.
- Only ids that may take part right now count. If somebody leaves while the form is open, the server answers `PARTICIPANT_NOT_MEMBER`, the people are loaded again, and that person is gone from the form.
- After a write: refresh the group's list and balances. No optimistic insert in this phase; that belongs to the offline queue of Phase 5.
- **Fix for Phase 1:** the app treats an error code it does not know as "server unavailable". With seven new codes, an older app would show the wrong message. The client will accept any code and choose the text by HTTP status when the code is unknown.
- **New libraries** (D8): `react-native-get-random-values` (React Native has no secure random source; needed for ids that must not collide) and `@react-native-community/datetimepicker` (the platform's own date picker). Both support React Native 0.89.

## 9. Error handling and logging

- PostgreSQL errors are mapped by constraint name in the existing error handler: `expenses_key_version_unique` to `EXPENSE_EXISTS`. Any `23514` from the new guards is a bug in our code: `500`, and an `error` log with the message, constraint and request id. Our own checks put sums in their messages (`sum=5`), so numbers after `=` are blanked before logging.
- Logged at `info` per write: group id, expense key, version, replayed or not, number of participants. Never logged: description, amounts, names.

## 10. Test plan (design claim to test)

Pure tests use `fast-check`; API tests use real PostgreSQL and Redis as in Phase 1.

| # | Claim | Test |
|---|---|---|
| 1 | Shares add up to the total | `split › property: shares sum to the total for every type` |
| 2 | Nobody is off by a full unit | `split › property: each share is within one unit of the exact value` |
| 3 | Input order does not matter | `split › property: permuting people permutes the result` |
| 4 | Whole shares stay whole | `split › property: a share without remainder is exact` |
| 5 | Preview equals server | `split › golden table of 18 cases, run by the tests of `packages/shared` and of the app` |
| 6 | The odd paisa is spread | `split › 3,000 bills: nobody gets more than 40% of the odd units` |
| 7 | Tiny and huge totals | `split › 1 paisa for 3 people; 10^11 for 100 people` |
| 8 | Totals are checked | `check › reports the part and the difference` |
| 9 | Text and money round-trip | `moneyText › property: parse(format(x)) = x` |
| 10 | Bad text is refused | `moneyText › rejects 1.234, 1,2,3.4, 1e3, letters, minus, empty; accepts 12,50 and 1,23,456.70` |
| 11 | Entries follow the expense | `expenseMath › property: entries sum to 0 and equal paid minus owed` |
| 12 | Delta is right | `expenseMath › property: old + delta = new` |
| 13 | Create writes everything | `POST expenses › one revision, payers, splits, ledger, balances, change, outbox, key` |
| 14 | All or nothing | `POST expenses › a failing outbox leaves no row in any table and no key` |
| 15 | Four split types | `POST expenses › equal, exact, percentage, shares` (table) |
| 16 | Several payers | `POST expenses › two payers, one of them not in the split` |
| 17 | Client numbers ignored | `POST expenses › sending computed shares is 400` |
| 18 | Unbalanced input | `POST expenses › 422 with part and difference` (table) |
| 19 | Participants | `POST expenses › outsider and departed member are 422` |
| 20 | Nobody twice | `POST expenses › duplicate payer or participant is 400` |
| 21 | Dates | `POST expenses › tomorrow UTC accepted, the day after refused, 30 February refused` |
| 22 | Dates do not shift | `time zones › 31 December is 31 December in UTC, Asia/Kolkata, America/New_York and Pacific/Auckland` (one process per zone) |
| 23 | Retry | `idempotency › same key and body: same answer, one expense, replay header` |
| 24 | Simultaneous retry | `idempotency › 10 parallel requests with one key: one expense, ten equal answers` |
| 25 | First attempt fails | `idempotency › after a rollback the retry does the work` |
| 26 | Other content | `idempotency › same key, other body or path is 422` |
| 27 | Key order irrelevant | `idempotency › reordered JSON is the same request` |
| 28 | Refusals not remembered | `idempotency › 409, then corrected, then 200 with the same key` |
| 29 | Per user | `idempotency › two users may use the same key` |
| 30 | After the purge | `idempotency › client_op_id still prevents a second copy` |
| 31 | No replay after leaving | `idempotency › a former member gets 404, not the stored answer` |
| 32 | Edit | `PUT › revision 2, reversal, new entries, balances move by the delta` |
| 33 | No-op edit | `PUT › same content: same version, no sequence, no event` |
| 34 | Version conflict | `PUT › stale baseVersion is 409 with the current version` |
| 35 | Delete | `DELETE › tombstone, reversal, balances back` |
| 36 | Deleted is final | `PUT, DELETE › EXPENSE_DELETED` |
| 37 | Other group's key | `expenses › key from another group is 404 on every route` |
| 38 | Departed person protected | `PUT › changing their balance is 409; changing only the text is 200` |
| 39 | Archived group | `expenses › writes 409, reads 200` |
| 40 | Order | `GET list › same day: newest first; an edit keeps the place` |
| 41 | Paging | `GET list › walking all pages gives every expense once, also while others add` |
| 42 | Cursor | `GET list › damaged cursor is 400` |
| 43 | My share | `GET list › yourPaid and yourOwed per item, without N+1 queries` (query count) |
| 44 | History | `GET detail › who changed what, deleted included` |
| 45 | Balances | `GET balances › sum zero; departed people with zero are left out` |
| 46 | Archive rule | `archive › GROUP_HAS_BALANCES until settled` |
| 47 | Existing guards | Phase 1 route-table tests cover the new routes: non-member 404, guard declared, strict bodies; `idempotency › the header is required on every write` |
| 48 | Model test | `model › 300 random creates, edits, deletes by 5 people: balances equal a simple calculator, ledger equals balances` |
| 49 | Parallel writes | `concurrency › 200 mixed writes, payers in random order: exact totals, zero 40P01, sequence without gaps` |
| 50 | Parallel edits | `concurrency › 10 edits of one version: one wins, nine conflicts` |
| 51 | Leave against add | `concurrency › either 422 or MEMBER_HAS_BALANCE, never a debt for someone who left` |
| 52 | Archive against add | `concurrency › never an expense in an archived group` |
| 53 | Lock first | `concurrency › every expense write waits for the group lock` |
| 54 | Chain guard | `db › forgotten pointer, foreign pointer, other currency, outsider: 23514` |
| 55 | Ledger guard | `db › swapped signs and a wrong reversal: 23514` |
| 56 | Phase 0 invariants | `db › the cases of invariants.sql as Jest tests` (promised in ADR-006) |
| 57 | Purge | `purge › removes only expired keys` |
| 58 | Events | `outbox › payloads match the schemas and contain no email` |
| 59 | Logs | `logging › no description or amount in any line` |
| 60 | Form: preview | `ExpenseForm › preview equals computeShares; "left to assign" is right` |
| 61 | Form: retry | `ExpenseForm › no answer, then Try again: same operation key` |
| 62 | Form: changed after unknown | `ExpenseForm › new operation key, same expense key; EXPENSE_EXISTS opens the saved one` |
| 63 | Form: conflict | `ExpenseForm › shows the current version and keeps the input` |
| 64 | List | `GroupScreen › loads the next page once, no duplicates` |
| 65 | Unknown error code | `apiClient › unknown code falls back to a text by status` |
| 66 | Real client, real server | `mobileClient › add, lose the answer, retry, edit, conflict, delete, balances` |

Mutation checks as in Phase 1: the code was broken on purpose in 18 ways (group lock, version check, hash comparison, departed-member rule, recheck of the caller, archive recheck, operation id, no-op edit, both signs, DATE parser, archive rule, letter case, `first_seq`, group filter, list order, log blanking, route guard). Every one failed at least one test. Coverage threshold for `packages/shared/src/split`: 100% of lines and branches.

## 11. Interview narrative (low level)

**Five-minute walkthrough.** "Adding an expense starts with pure math. The split engine multiplies the total by each person's weight, divides by the sum of weights with integer division, and hands the few leftover paise to the largest remainders. Then one transaction. First I claim the idempotency key with an insert; if it is already there I compare a hash of the request and return the stored answer. Then I lock the group's sequence row, and only now I read the group and its members, because under the lock nobody can leave or archive. I insert revision 1, the payers, the splits, a ledger transaction with positive entries for payers and negative ones for shares, and add the differences to the balances. A change row and an outbox event follow, and the answer is stored on the key. At commit the deferred triggers run: payers and splits equal the total, the ledger sums to zero, the ledger equals the expense, balances sum to zero. An edit is the same script with a version check and a reversal in front."

**The five trickiest "how exactly" questions.**

1. *Why claim the key before taking the group lock?* A repeated request then never waits for the group; it goes straight to the stored answer. And the order is always key, group, balances, so there is no cycle.
2. *Why deferred triggers instead of checks in each statement?* Between the first and last insert the numbers do not add up yet. Only the state at commit matters.
3. *Why does an edit reverse stored entries instead of recalculating them?* The split engine may change one day. What was booked must be cancelled exactly as it was booked.
4. *How does the list stay stable while people add expenses?* The cursor is a position, date and first sequence number, not a page number. New expenses land in front of it, and an edit keeps the first sequence number.
5. *What does the second request see after waiting on the key?* At READ COMMITTED each statement takes a new snapshot, so after the insert reports a conflict, the next select sees the row the first transaction committed. I tested both endings, commit and rollback.

**Bugs this design prevents.** An expense recorded twice after a timeout; totals off by a paisa; debts with the wrong sign; one person always paying the odd paisa; edits overwriting each other; an expense shown twice or on the wrong day; a debt for somebody who already left; a shuffled list; a balance nobody can explain.

## 12. As built: differences from the approved design

| What | Why |
|---|---|
| `Uuid` in `packages/shared` converts to lower case | Found while writing the tests: the same person written once in capital letters passed "nobody listed twice", and the database key answered with a `500` |
| `expenses_client_op_unique` is on `(created_by, client_op_id)` instead of `(group_id, client_op_id)` | Idempotency keys belong to a user. With the old index, two members who use the same key would collide |
| A known operation id is looked up in statement 3 instead of catching `23505` | A failed statement aborts the whole transaction, and by then the expense key would have failed first |
| Writes pass the route guard in archived groups; the service refuses them | Otherwise "Try again" after a lost answer says "archived" although the expense was saved |
| Revision, payers and splits are one statement; ledger header and entries are one | Three round trips less per write, which matters when the database is far away |
| `balances` lives in `routes/expenses.ts` | One route did not justify a file |
| Test 66 (real app client against the real server) came with the app | It tests the app's client functions |
| App: messages stand directly above the Save button, not on top of the page | Seen on screenshots: after pressing Save at the bottom, a message at the top is out of sight |
| App: the date picker uses Android's own dialog (`DateTimePickerAndroid`) | Recommended by the library; there is no iOS project yet |
| App: `fetchNextPage({ cancelRefetch: false })` | A test showed that two "end reached" events before the next drawing asked for the same page twice |
| App: members, invites, rename and archive moved to "Members and settings" | The group page belongs to the expenses |

**Known limit.** The history of an expense is returned in full. Somebody would have to edit one expense hundreds of times before that matters; paging it is a later step.

**Measured** (PostgreSQL 16 on the same machine, 4 people per expense): create p95 11 ms, edit p95 17 ms, repeat of a saved request p95 2 ms, list page p95 3 ms, the same on page 1 and deep inside 50,000 expenses. 200 creates sent to one group at once: about 90 per second.
