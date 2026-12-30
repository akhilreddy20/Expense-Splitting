# Phase 2 HLD: Expenses, splits, ledger and balances

Status: **Gate A approved (`APPROVED: design Phase 2`), decisions D1 to D9 accepted as recommended. Gate B: backend built, mobile app next.** Companion: [`phase-2-lld.md`](phase-2-lld.md). System context: [`overall-hld.md`](overall-hld.md), [`../architecture.md`](../architecture.md) flow 2b.

## 1. Purpose and scope

Phase 2 is the heart of the product: a group member records who paid and how the cost is shared, and everybody immediately sees who is up and who is down. It is also where correctness is decided. Every write must be exact to the last paisa, must happen once even if the phone sends it three times, and must leave a history that explains every balance.

**In scope.**

- Create, edit, delete, list and read expenses, with one or several payers.
- Four split types: equal, exact amounts, percentage, shares. One pure split engine in `packages/shared`, used by the server and by the app's preview.
- Append-only revisions, ledger entries, and the balances projection, all written in one transaction.
- Durable idempotency for the three write endpoints.
- `GET /groups/:groupId/balances` (plain balances; pulled forward from Phase 3, decision D5).
- Migration `0003`: a stable list order and three more database guards (section 5).
- Mobile: expense list with infinite scroll, add and edit form with live preview, expense detail with history, balances.

**Out of scope (deliberately).** Debt simplification, the reconciliation command and the 500k-row performance work (Phase 3). Activity feed and comments (Phase 4). Offline queue, changes feed and the Redis fast path for idempotency (Phase 5). Settling up (Phase 6): until then a balance is cleared by adding or correcting an expense. Receipts and photos, recurring expenses, currency conversion: not planned.

## 2. Requirements

**Functional.** The scope above; exact contracts in the LLD section 3.

**Non-functional.**

| Quality | Target |
|---|---|
| Exactness | shares always add up to the total; no floating point anywhere, including the app's preview |
| Exactly-once effect | repeating a request, at the same time or up to 7 days later, never records an expense twice |
| Consistency | expense, payers, splits, ledger, balances, change row, outbox row and idempotency record commit together or not at all |
| Write latency | p95 under 150 ms with the database in the same region as the API |
| List latency | p95 under 100 ms per page of 20, independent of how deep the user scrolls |
| Concurrency | any number of people writing to one group: exact totals, zero deadlocks |
| Auditability | every balance can be explained from immutable rows |
| Limits | up to 100 participants per expense, largest expense 1,000,000,000.00 |

**Capacity.** From the system numbers (100k expenses a day, 10% edited, 1.3 payers and 3.5 splits on average):

| Quantity | Calculation | Result |
|---|---|---|
| Writes | 110k per day, 10x at peak | about 13 per second at peak |
| Rows per create | 1 expense, 1.3 payers, 3.5 splits, 1 ledger transaction, 4.8 entries, 1 change, 1 outbox, 1 idempotency | about 15, plus about 3.5 balance updates |
| Rows per edit | a create, plus a reversal (1 transaction and 4.8 entries) | about 21 |
| Idempotency rows | 110k a day kept 7 days, about 1.5 KB each | about 770k rows, about 1.2 GB; purged by a script |
| Busiest group | 20 people adding expenses at a dinner | writes queue behind one lock for some milliseconds each |

**Measured while designing** (PostgreSQL 16 in the design sandbox, schema `0000` to `0002` plus a prototype of `0003`): a complete create, including every commit-time check, takes about 9 ms with 4 participants and about 18 ms with 100. The checks proposed here add no measurable time.

## 3. Context and component diagram

```mermaid
flowchart LR
  subgraph Mobile["Mobile app"]
    FORM["Add / edit expense form"]
    LIST["Expense list, detail, balances"]
    CLIENT["API client (Phase 1)"]
  end
  subgraph Shared["packages/shared (pure, no I/O)"]
    ENGINE["Split engine\nlargest remainder"]
    MONEY["Money text\nparse and format"]
  end
  subgraph API["API"]
    IDEM["Idempotency\nclaim, replay, answer"]
    EXP["ExpenseService\ncreate, edit, delete"]
    READ["ExpenseQueryService\nlist, detail, balances"]
  end
  PG[("PostgreSQL\nexpenses, payers, splits,\nledger, balances, changes,\nidempotency, outbox")]

  FORM --> ENGINE
  FORM --> MONEY
  FORM --> CLIENT
  LIST --> CLIENT
  CLIENT -->|"write + Idempotency-Key"| IDEM
  CLIENT -->|read| READ
  IDEM --> EXP
  EXP --> ENGINE
  EXP -->|"one transaction"| PG
  READ --> PG
```

**Caption.** The split engine is one piece of pure code that runs in two places: in the app to show the preview while the user types, and on the server to decide the real shares. The server never trusts numbers computed by the phone; it receives only what the user entered and calculates again. Narrate it as "the phone proposes, the server computes, and one PostgreSQL transaction records everything".

## 4. Data flow

### 4.1 How one dinner becomes balances

```mermaid
flowchart TB
  IN["Input: total 100.00, paid by Ann,\nequal split Ann, Bob, Cy"] --> SPLIT["Split engine\n33.34 / 33.33 / 33.33"]
  SPLIT --> REV["Expense revision 1\n+ payers + splits"]
  REV --> LED["Ledger transaction (sums to 0)\nAnn +100.00, Ann -33.34,\nBob -33.33, Cy -33.33"]
  LED --> BAL["Balances projection\nAnn +66.66, Bob -33.33, Cy -33.33"]
  LED --> DB{"Commit-time checks"}
  BAL --> DB
  DB -->|all hold| OK["COMMIT"]
  DB -->|any fails| NO["nothing is saved"]
```

**Caption.** A positive number means the group owes this person, a negative number means the person owes the group, so every transaction and every group adds up to zero. The ledger is the truth and balances are only its running total, which can always be rebuilt from the ledger. Narrate the last step slowly: the database itself repeats the arithmetic at commit, so a bug in our code produces an error instead of wrong money.

### 4.2 Editing and deleting never change history

```mermaid
flowchart LR
  R1["Revision 1\n100.00"] -->|superseded by| R2["Revision 2\n120.00"] -->|superseded by| R3["Revision 3\ndeleted"]
  T1["Ledger T1\nexpense +/-100.00"] -.->|reversed by| T2["Ledger T2\nreversal of T1"]
  T3["Ledger T3\nexpense +/-120.00"] -.->|reversed by| T4["Ledger T4\nreversal of T3"]
  R1 --- T1
  R2 --- T3
```

**Caption.** An edit writes a new revision, cancels the old ledger transaction with its exact opposite, and records the new one, all in the same transaction; a delete does the same without a new amount. Nothing is ever updated or removed, so "why is my balance 40?" always has an answer. Narrate it as accounting practice: you never erase a line, you book a correction.

## 5. Key design decisions and alternatives

| Decision | Chosen | Alternatives and why not |
|---|---|---|
| Rounding | Largest remainder in integer minor units ([ADR-015](../adr/ADR-015-split-engine-and-rounding.md)) | Rounding each share: the total drifts by a few paise. Floating point: `0.1 + 0.2`. "Last person pays the rest": unfair and can be off by almost `n` paise |
| Who gets the odd paisa | Ties broken by a hash of expense and user, so it varies per expense but is repeatable (D3) | By user id: tested on 3,000 bills of 100.00 between three people, the same person paid the extra paisa 3,000 times. With the hash: 970, 1,025 and 1,005 times |
| Retry safety | Idempotency key stored in PostgreSQL in the same transaction ([ADR-016](../adr/ADR-016-durable-idempotency.md)) | Redis only: a lost Redis means a double charge. "Search for a similar expense": two identical coffees are legitimate |
| Edit conflicts | `baseVersion` checked under the group lock, 409 with the current version | Last write wins: silently loses somebody's correction to money. Locking while the form is open: phones go offline |
| List order | Date, then the order in which expenses were first added ([ADR-017](../adr/ADR-017-expense-order-and-chain-guards.md)) | Phase 0 used the random row id as the second key. Tested: six expenses added on one day came back as 3, 1, 6, 5, 2, 4, and every edit would have moved an item |
| Pagination | Keyset (continue after this item) | `OFFSET`: slower with every page, and skips or repeats items when somebody adds an expense meanwhile |
| Trust in our own code | The database also checks that the ledger matches its expense (amends ADR-006, D9) | Tests only (the Phase 0 decision). Tested: an expense with **reversed debts** is accepted today, because it still sums to zero, and the ledger is append-only |

## 6. Failure modes and recovery

| Failure | What happens | Recovery |
|---|---|---|
| Response lost after commit | the app repeats the request with the same key | the stored answer is returned; one expense |
| Double tap, or two retries at once | the second waits on the unique key, then replays | automatic |
| Same key with different content | `422`, nothing written | the app sends a new key for changed content |
| Two people edit the same expense | the first wins; the second gets `409` with the current version | the app shows the new state and keeps the user's input |
| Somebody leaves while an expense including them is being added | both need the group lock, so one happens first: either the expense is refused, or leaving is | user sees a clear message |
| An old expense with a departed person is changed | refused if it would change that person's balance (D4) | bring the person back with an invite, or add a correcting expense |
| Bug in the split or ledger code | a commit-time check fails, `500`, nothing saved, error logged | fix the code; the data is still right |
| Database connection lost mid-write | rollback, `503` | the app retries with the same key |
| Redis down | rate limits degrade as in Phase 1; writes unaffected | automatic |
| App killed after sending, before the answer | the expense may exist; the draft is gone | it shows in the list on the next start. The Phase 5 queue closes this gap |

## 7. Security and trust boundaries

- **Every route is group-guarded** by `requireGroupMember` (ADR-012). The service checks membership and archive state **again under the group lock**, because both can change between the middleware and the write.
- **An expense is always looked up by group and key together.** An `expenseKey` from another group is `404`, never data.
- **Nothing computed by the client is trusted.** Shares, currency, author and time come from the server.
- **Participants must be active members** of the group. The database additionally refuses anyone who never was one.
- **Amounts are bounded** (at most 10^11 minor units, 100 participants, 100 KB body), so nobody can force an overflow or an expensive request.
- **Idempotency keys are per user.** Knowing someone's key gives nothing: a different user has a different namespace, and the group guard runs before any replay.
- **Anyone in the group can edit** (D2). The protection is transparency: revisions are immutable and signed with the author.
- Descriptions are user content: validated by `singleLineText`, rendered as plain text, and not logged.

## 8. Scaling path

| Load | First thing to hurt | Answer |
|---|---|---|
| Now (13 writes/s peak) | nothing | one PostgreSQL primary |
| 10x | connections; reads of long lists | PgBouncer; a read replica for lists and details, never for the read inside a write |
| 100x | table and index size (billions of ledger rows) | partition `expenses` and `ledger_entries` by group hash; every query already carries `group_id` |
| One very busy group | its lock: writes in one group run one after another, at about 50 to 100 per second | far above human speed; splitting a group across locks would break the ordering guarantee and is not planned |

**Development note.** The API makes about 15 round trips per write. In the same region that is about 15 ms; from a PC in India to a database in Ireland (about 150 ms per trip) it is about 2 seconds. That is distance, not a design problem, but the Supabase project should move to Mumbai (`ap-south-1`) while it holds only test data.

## 9. Interview narrative

### 9.1 Two-minute version

"The core of the app is recording an expense so that money is always exact. Amounts are integers in paise. A split goes through one pure function that uses the largest-remainder method, so 100 rupees between three people is 33.34, 33.33 and 33.33, never 99.99. The same function runs on the phone for the preview and on the server for the decision, and the server ignores what the phone calculated.

Writing an expense is one PostgreSQL transaction: the expense revision, who paid, who owes, balanced ledger entries, the updated balances, a change-feed row, an outbox event, and an idempotency record. I take one lock per group first, so writers in a group queue up and cannot deadlock. If the phone retries because the answer got lost, the idempotency key returns the original answer. Edits never overwrite: they add a revision, reverse the old ledger entries and book new ones. At commit, triggers check that everything adds up and that the ledger matches the expense, so even a bug of mine cannot save wrong money."

### 9.2 Five-minute version

Add to the above:

"**Why a ledger and a balances table?** Balances alone would be fast but impossible to audit, and the ledger alone gets slower as it grows. The ledger is the truth, the balances table is a projection updated in the same transaction. I can delete and rebuild it.

**Why one lock per group?** An expense touches several balances. With row locks alone, two expenses that touch the same people in a different order can deadlock. One lock per group, taken before anything else, removes the problem, and it also gives every change a gapless sequence number, which the offline sync will need. The cost is that one group handles about 50 to 100 writes a second, and a group is a dinner table.

**What surprised me in the design review?** Two things I only found by trying them. The first schema ordered same-day expenses by a random id, so the list looked shuffled. And 'the ledger sums to zero' sounds safe, but an expense with all signs flipped also sums to zero. The database accepted it. So now a trigger compares the ledger with the expense itself, not only with zero.

**How do edits conflict?** The app sends the version it was looking at. Under the lock I compare it with the current one. If they differ, the answer is 409 with the current version, and the person decides."

### 9.3 Whiteboard version

Draw three columns. Left: phone with "input + key". Middle: a box "one transaction" with six lines: claim key, lock group, revision, ledger, balances, outbox. Right: "commit checks: splits = total, ledger = 0, ledger = expense, balances = 0". Then draw the edit: revision 1 to 2, and T1, reversal, T2.

### 9.4 The hardest questions

1. *Two requests with the same key arrive at the same moment. Walk me through it.* Both try to insert the key. The unique index lets one through; the other waits until the first commits, then finds the row, compares the request hash and returns the stored answer. If the first rolls back, the second goes ahead and does the work.
2. *Why not check the idempotency key in Redis?* As the only store it can forget: an eviction or restart between the write and the retry means a second expense. As a cache in front of PostgreSQL it is fine, and that is Phase 5.
3. *Why is the balance not simply computed from the expenses?* It could be, and tests do exactly that to check it. For the screen, summing years of rows for every visit is waste.
4. *What if someone edits an expense from two years ago that includes a person who left?* If the change moves their balance, it is refused. They left with zero, and creating a debt for somebody who cannot see it would be wrong.
5. *Can the preview on the phone differ from the server?* Only if the app is older than the server's rules. It is the same code and the same input, and the server's answer replaces the preview.

## 10. Decisions (hard rule 10), confirmed at the Gate A approval

All nine were accepted as recommended.

| # | Question | Decided | Alternative | Why it matters |
|---|---|---|---|---|
| **D1** | Build durable idempotency now or in Phase 5? | **Now**, in PostgreSQL | Phase 5, as the Phase 1 documents said | Without it, one bad connection can record an expense twice |
| **D2** | Who may edit or delete an expense? | **Any active member**, like Splitwise; history shows who did it | only the author and the group's owners | Convenience against control. Can be tightened later without a schema change |
| **D3** | Who gets the odd paisa? | **varies per expense** (hash) | always the same order | Fairness; slightly harder to explain |
| **D4** | Changing an old expense that includes a person who left | **refused if it changes their balance** | allowed, creates a debt for someone outside the group | Same idea as Phase 1 D3 |
| **D5** | Show balances already in Phase 2? | **yes**, the plain list | Phase 3 | Without it, the app records expenses but does not answer "who owes?" |
| **D6** | May a group be archived while balances are open? | **no** (`409 GROUP_HAS_BALANCES`); changes a Phase 1 rule | yes, as today | Today members of such a group could neither settle nor leave |
| **D7** | Categories | **optional, fixed list** of eight | free text | A fixed list gives icons and later statistics |
| **D8** | Two new app libraries: `react-native-get-random-values` and `@react-native-community/datetimepicker` | **yes** | own native code; typing dates by hand | React Native has no secure random numbers and no date picker built in |
| **D9** | Check in the database that the ledger matches its expense (reverses part of ADR-006) | **yes** | tests only, as decided in Phase 0 | Shown while designing: reversed debts are accepted today and can never be erased |
