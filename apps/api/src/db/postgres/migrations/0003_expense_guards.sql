-- Phase 2 (docs/design/phase-2-lld.md section 2, ADR-006 amendment, ADR-016, ADR-017).
-- No table is added, so row level security (0002) needs no change.

-- 1. Stable list order. first_seq is the group sequence of revision 1, copied to every later revision, so an edit
--    keeps its place and expenses of one day appear in the order in which they were added.
--    NOT NULL without a default on purpose: if expenses already existed, this fails instead of inventing an order.
ALTER TABLE expenses ADD COLUMN first_seq bigint NOT NULL;
ALTER TABLE expenses ADD CONSTRAINT expenses_first_seq_valid
  CHECK (CASE WHEN version = 1 THEN first_seq = group_seq ELSE first_seq < group_seq END);
ALTER TABLE expenses ADD CONSTRAINT expenses_category_len
  CHECK (category IS NULL OR char_length(category) BETWEEN 1 AND 40);
DROP INDEX expenses_history_keyset_idx;
-- WHERE group_id = $1 AND (expense_date, first_seq) < ($2, $3) ORDER BY expense_date DESC, first_seq DESC LIMIT $4
CREATE INDEX expenses_history_keyset_idx ON expenses (group_id, expense_date DESC, first_seq DESC)
  WHERE superseded_by_id IS NULL AND revision_kind <> 'delete';

-- The operation id is unique per author, like the idempotency key it comes from (primary key user_id, key).
DROP INDEX expenses_client_op_unique;
CREATE UNIQUE INDEX expenses_client_op_unique ON expenses (created_by, client_op_id) WHERE client_op_id IS NOT NULL;

-- 2. A revision continues its predecessor, and pointers lead to the real successor. Checked at COMMIT, because the
--    new revision and the pointer on the old one are written one after the other.
CREATE FUNCTION expenses_chain_consistent() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p expenses%ROWTYPE;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.currency <> (SELECT currency FROM groups WHERE id = NEW.group_id) THEN
      RAISE EXCEPTION 'expense % is not in the currency of its group', NEW.id USING ERRCODE = '23514';
    END IF;
    IF EXISTS (
      SELECT 1 FROM (
        SELECT user_id FROM expense_payers WHERE expense_id = NEW.id
        UNION
        SELECT user_id FROM expense_splits WHERE expense_id = NEW.id
      ) x
      WHERE NOT EXISTS (SELECT 1 FROM group_members m WHERE m.group_id = NEW.group_id AND m.user_id = x.user_id)
    ) THEN
      RAISE EXCEPTION 'expense % has a participant outside its group', NEW.id USING ERRCODE = '23514';
    END IF;
    IF NEW.version > 1 THEN
      SELECT * INTO p FROM expenses WHERE id = NEW.supersedes_id;
      IF p.group_id <> NEW.group_id
         OR p.expense_key <> NEW.expense_key
         OR p.version <> NEW.version - 1
         OR p.first_seq <> NEW.first_seq
         OR p.revision_kind = 'delete'
         OR p.superseded_by_id IS DISTINCT FROM NEW.id THEN
        RAISE EXCEPTION 'expense revision % does not follow its predecessor', NEW.id USING ERRCODE = '23514';
      END IF;
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM expenses WHERE id = NEW.superseded_by_id AND supersedes_id = NEW.id) THEN
    RAISE EXCEPTION 'expense % points to a revision that does not replace it', NEW.id USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER expenses_chain AFTER INSERT OR UPDATE ON expenses
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION expenses_chain_consistent();

-- 3. The ledger matches its expense. "Sums to zero" is not enough: an expense with all signs swapped also sums to zero,
--    and the ledger is append-only, so the mistake would stay forever.
CREATE FUNCTION ledger_matches_expense() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind = 'expense' AND EXISTS (
    SELECT 1 FROM (
      SELECT user_id, amount_minor AS a FROM ledger_entries WHERE ledger_txn_id = NEW.id
      UNION ALL
      SELECT user_id, -paid_minor FROM expense_payers WHERE expense_id = NEW.expense_id
      UNION ALL
      SELECT user_id, owed_minor FROM expense_splits WHERE expense_id = NEW.expense_id
    ) x
    GROUP BY user_id HAVING SUM(a) <> 0
  ) THEN
    RAISE EXCEPTION 'ledger transaction % does not match its expense', NEW.id USING ERRCODE = '23514';
  END IF;
  IF NEW.kind = 'expense_reversal' AND (
    NOT EXISTS (
      SELECT 1 FROM ledger_transactions o
      WHERE o.id = NEW.reverses_txn_id AND o.kind = 'expense'
        AND o.expense_id = NEW.expense_id AND o.group_id = NEW.group_id
    )
    OR EXISTS (
      SELECT 1 FROM ledger_entries WHERE ledger_txn_id IN (NEW.id, NEW.reverses_txn_id)
      GROUP BY user_id HAVING SUM(amount_minor) <> 0
    )
  ) THEN
    RAISE EXCEPTION 'ledger transaction % is not the exact reverse of %', NEW.id, NEW.reverses_txn_id USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER ledger_transactions_match AFTER INSERT ON ledger_transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger_matches_expense();

-- 4. Idempotency keys are claimed first and answered last, inside one transaction. The answer is therefore missing for a
--    moment, but a key without an answer can never be committed.
ALTER TABLE idempotency_keys
  ALTER COLUMN response_status DROP NOT NULL,
  ALTER COLUMN response_body DROP NOT NULL;
CREATE FUNCTION idempotency_must_be_answered() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM idempotency_keys
    WHERE user_id = NEW.user_id AND key = NEW.key AND (response_status IS NULL OR response_body IS NULL)
  ) THEN
    RAISE EXCEPTION 'idempotency key committed without a response' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER idempotency_answered AFTER INSERT ON idempotency_keys
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION idempotency_must_be_answered();
