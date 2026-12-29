-- SplitLedger Phase 0: initial PostgreSQL schema (no business logic beyond invariants).
-- Source of truth for the schema. The Drizzle schema (../schema.ts) is the typed mirror.
-- Money = BIGINT minor units (paise). Cap per expense/settlement: 100_000_000_000 (10^11 paise = INR 1 billion).
-- See docs/schema.md for the purpose of every table, column and index, and docs/adr for the decisions.

-- ============================================================================
-- Identity and sessions
-- ============================================================================

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text NOT NULL,
  display_name  text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  disabled_at   timestamptz,
  CONSTRAINT users_email_normalized CHECK (email = lower(email) AND email = btrim(email)),
  CONSTRAINT users_email_unique UNIQUE (email),
  CONSTRAINT users_display_name_len CHECK (char_length(display_name) BETWEEN 1 AND 80)
);

CREATE TABLE refresh_token_families (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id),
  device_label   text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_used_at   timestamptz NOT NULL DEFAULT now(),
  revoked_at     timestamptz,
  revoked_reason text,
  CONSTRAINT rtf_revoked_reason_valid CHECK (
    revoked_reason IS NULL OR revoked_reason IN ('logout', 'logout_all', 'reuse_detected', 'expired', 'password_changed')
  ),
  CONSTRAINT rtf_revocation_consistent CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL))
);
-- "Revoke all my live families" (logout-all) and "list my sessions".
CREATE INDEX rtf_user_live_idx ON refresh_token_families (user_id) WHERE revoked_at IS NULL;

CREATE TABLE refresh_tokens (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id  uuid NOT NULL REFERENCES refresh_token_families(id) ON DELETE CASCADE,
  token_hash bytea NOT NULL,                     -- sha256 of the opaque token; the token itself is never stored
  parent_id  uuid REFERENCES refresh_tokens(id), -- the token that was rotated to produce this one
  issued_at  timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,                        -- set exactly once, when rotated. A second use = reuse detected.
  CONSTRAINT refresh_tokens_hash_len CHECK (octet_length(token_hash) = 32),
  CONSTRAINT refresh_tokens_hash_unique UNIQUE (token_hash),
  CONSTRAINT refresh_tokens_expiry_after_issue CHECK (expires_at > issued_at)
);
-- Invariant: a family has at most ONE live (unused) token at any time.
CREATE UNIQUE INDEX refresh_tokens_one_live_per_family ON refresh_tokens (family_id) WHERE used_at IS NULL;
-- Cleanup job: delete expired tokens.
CREATE INDEX refresh_tokens_expires_idx ON refresh_tokens (expires_at);

-- ============================================================================
-- Groups, membership, invites
-- ============================================================================

CREATE TABLE groups (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  currency    char(3) NOT NULL,                  -- one currency per group (no FX in scope)
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CONSTRAINT groups_name_len CHECK (char_length(name) BETWEEN 1 AND 100),
  CONSTRAINT groups_currency_iso CHECK (currency ~ '^[A-Z]{3}$')
);

CREATE TABLE group_members (
  group_id  uuid NOT NULL REFERENCES groups(id),
  user_id   uuid NOT NULL REFERENCES users(id),
  role      text NOT NULL,
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at   timestamptz,                         -- soft leave: ledger history must keep resolving
  PRIMARY KEY (group_id, user_id),
  CONSTRAINT group_members_role_valid CHECK (role IN ('owner', 'member'))
);
-- "List my groups" (active memberships only).
CREATE INDEX group_members_user_active_idx ON group_members (user_id) WHERE left_at IS NULL;

CREATE TABLE group_invites (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id   uuid NOT NULL REFERENCES groups(id),
  code_hash  bytea NOT NULL,                     -- sha256 of the join code; the code is shown once
  created_by uuid NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  max_uses   integer,
  use_count  integer NOT NULL DEFAULT 0,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT group_invites_hash_len CHECK (octet_length(code_hash) = 32),
  CONSTRAINT group_invites_hash_unique UNIQUE (code_hash),
  CONSTRAINT group_invites_max_uses_positive CHECK (max_uses IS NULL OR max_uses > 0),
  CONSTRAINT group_invites_use_count_valid CHECK (use_count >= 0 AND (max_uses IS NULL OR use_count <= max_uses))
);
CREATE INDEX group_invites_group_idx ON group_invites (group_id);

-- ============================================================================
-- Per-group change sequence (safe changes-feed cursor). See ADR-004 and ADR-005.
-- Every write transaction on a group does UPDATE group_sequences ... RETURNING last_seq.
-- That UPDATE takes the row lock, serializing writers per group, so seq order == commit order.
-- ============================================================================

CREATE TABLE group_sequences (
  group_id uuid PRIMARY KEY REFERENCES groups(id),
  last_seq bigint NOT NULL DEFAULT 0,
  CONSTRAINT group_sequences_non_negative CHECK (last_seq >= 0)
);

CREATE FUNCTION create_group_sequence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO group_sequences (group_id) VALUES (NEW.id);
  RETURN NEW;
END $$;
CREATE TRIGGER groups_create_sequence AFTER INSERT ON groups
  FOR EACH ROW EXECUTE FUNCTION create_group_sequence();

CREATE TABLE group_changes (
  group_id    uuid NOT NULL REFERENCES groups(id),
  seq         bigint NOT NULL,
  entity_type text NOT NULL,
  entity_id   uuid NOT NULL,
  op          text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, seq),                   -- the PK index IS the changes-feed index
  CONSTRAINT group_changes_seq_positive CHECK (seq > 0),
  CONSTRAINT group_changes_entity_valid CHECK (entity_type IN ('expense', 'settlement', 'member')),
  CONSTRAINT group_changes_op_valid CHECK (op IN ('create', 'update', 'delete'))
);

-- ============================================================================
-- Expenses (append-only revisions), payers, splits
-- ============================================================================

CREATE TABLE expenses (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id         uuid NOT NULL REFERENCES groups(id),
  expense_key      uuid NOT NULL,                -- logical expense id, client-generated, shared by all revisions
  version          integer NOT NULL,
  supersedes_id    uuid REFERENCES expenses(id),
  superseded_by_id uuid REFERENCES expenses(id), -- WRITE-ONCE pointer (NULL -> value), enforced by trigger
  revision_kind    text NOT NULL,
  description      text NOT NULL,
  category         text,
  currency         char(3) NOT NULL,
  total_minor      bigint NOT NULL,
  split_type       text NOT NULL,
  expense_date     date NOT NULL,
  created_by       uuid NOT NULL REFERENCES users(id),
  client_op_id     uuid,                         -- the Idempotency-Key / offline op id that created this revision
  group_seq        bigint NOT NULL,              -- value allocated from group_sequences in the same transaction
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT expenses_total_positive_capped CHECK (total_minor > 0 AND total_minor <= 100000000000),
  CONSTRAINT expenses_version_positive CHECK (version >= 1),
  CONSTRAINT expenses_currency_iso CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT expenses_kind_valid CHECK (revision_kind IN ('create', 'edit', 'delete')),
  CONSTRAINT expenses_split_type_valid CHECK (split_type IN ('equal', 'exact', 'percentage', 'shares')),
  CONSTRAINT expenses_description_len CHECK (char_length(description) BETWEEN 1 AND 200),
  CONSTRAINT expenses_first_revision_has_no_parent CHECK ((version = 1) = (supersedes_id IS NULL)),
  CONSTRAINT expenses_kind_matches_version CHECK ((revision_kind = 'create') = (version = 1)),
  CONSTRAINT expenses_key_version_unique UNIQUE (expense_key, version)
);
-- A revision can be superseded by at most one successor (linear history, no forks).
CREATE UNIQUE INDEX expenses_supersedes_unique ON expenses (supersedes_id) WHERE supersedes_id IS NOT NULL;
-- Idempotent replay of the same offline op within a group.
CREATE UNIQUE INDEX expenses_client_op_unique ON expenses (group_id, client_op_id) WHERE client_op_id IS NOT NULL;
-- Keyset-paginated history of CURRENT, non-deleted expenses:
--   WHERE group_id = $1 AND superseded_by_id IS NULL AND revision_kind <> 'delete'
--     AND (expense_date, id) < ($2, $3) ORDER BY expense_date DESC, id DESC LIMIT $4
CREATE INDEX expenses_history_keyset_idx ON expenses (group_id, expense_date DESC, id DESC)
  WHERE superseded_by_id IS NULL AND revision_kind <> 'delete';

CREATE TABLE expense_payers (
  expense_id uuid NOT NULL REFERENCES expenses(id),
  user_id    uuid NOT NULL REFERENCES users(id),
  paid_minor bigint NOT NULL,
  PRIMARY KEY (expense_id, user_id),
  CONSTRAINT expense_payers_paid_positive CHECK (paid_minor > 0 AND paid_minor <= 100000000000)
);
-- "Expenses this user paid for" (profile/stat queries) and FK lookups.
CREATE INDEX expense_payers_user_idx ON expense_payers (user_id);

CREATE TABLE expense_splits (
  expense_id  uuid NOT NULL REFERENCES expenses(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  owed_minor  bigint NOT NULL,                   -- the final rounded share, after largest-remainder
  input_value bigint,                            -- what the user entered: basis points (percentage) or share count (shares)
  PRIMARY KEY (expense_id, user_id),
  CONSTRAINT expense_splits_owed_non_negative CHECK (owed_minor >= 0 AND owed_minor <= 100000000000),
  CONSTRAINT expense_splits_input_non_negative CHECK (input_value IS NULL OR input_value >= 0)
);
CREATE INDEX expense_splits_user_idx ON expense_splits (user_id);

-- ============================================================================
-- Settlements (payment state machine)
-- ============================================================================

CREATE TABLE settlements (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id             uuid NOT NULL REFERENCES groups(id),
  from_user_id         uuid NOT NULL,            -- the debtor, who pays
  to_user_id           uuid NOT NULL,            -- the creditor, who receives
  amount_minor         bigint NOT NULL,
  currency             char(3) NOT NULL,
  method               text NOT NULL,
  status               text NOT NULL DEFAULT 'created',
  failure_reason       text,
  razorpay_order_id    text,
  razorpay_payment_id  text,
  requested_by         uuid NOT NULL REFERENCES users(id),
  client_op_id         uuid,
  group_seq            bigint NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  paid_at              timestamptz,
  recorded_at          timestamptz,
  FOREIGN KEY (group_id, from_user_id) REFERENCES group_members (group_id, user_id),
  FOREIGN KEY (group_id, to_user_id)   REFERENCES group_members (group_id, user_id),
  CONSTRAINT settlements_amount_positive_capped CHECK (amount_minor > 0 AND amount_minor <= 100000000000),
  CONSTRAINT settlements_not_self CHECK (from_user_id <> to_user_id),
  CONSTRAINT settlements_method_valid CHECK (method IN ('razorpay', 'manual')),
  CONSTRAINT settlements_status_valid CHECK (status IN ('created', 'pending', 'paid', 'recorded', 'failed')),
  CONSTRAINT settlements_currency_iso CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT settlements_razorpay_only CHECK (method = 'razorpay' OR (razorpay_order_id IS NULL AND razorpay_payment_id IS NULL)),
  CONSTRAINT settlements_failed_has_reason CHECK (status <> 'failed' OR failure_reason IS NOT NULL),
  CONSTRAINT settlements_order_unique UNIQUE (razorpay_order_id),
  CONSTRAINT settlements_payment_unique UNIQUE (razorpay_payment_id)
);
CREATE UNIQUE INDEX settlements_client_op_unique ON settlements (group_id, client_op_id) WHERE client_op_id IS NOT NULL;
-- "Settlements in this group, newest first, optionally by status".
CREATE INDEX settlements_group_status_idx ON settlements (group_id, status, created_at DESC);
-- "Settlements awaiting MY confirmation" (receiver inbox for the manual flow).
CREATE INDEX settlements_receiver_pending_idx ON settlements (to_user_id, created_at DESC) WHERE status = 'pending';

-- Legal state transitions only (defense in depth; the service layer is the primary guard).
--   created -> pending | failed;  pending -> paid | failed;  paid -> recorded;  recorded and failed are terminal.
CREATE FUNCTION settlements_guard_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW.group_id <> OLD.group_id OR NEW.from_user_id <> OLD.from_user_id
     OR NEW.to_user_id <> OLD.to_user_id OR NEW.amount_minor <> OLD.amount_minor
     OR NEW.currency <> OLD.currency OR NEW.method <> OLD.method THEN
    RAISE EXCEPTION 'settlement % core fields are immutable', OLD.id USING ERRCODE = '23514';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'created' AND NEW.status IN ('pending', 'failed')) OR
       (OLD.status = 'pending' AND NEW.status IN ('paid', 'failed')) OR
       (OLD.status = 'paid'    AND NEW.status = 'recorded')
     ) THEN
    RAISE EXCEPTION 'illegal settlement transition % -> %', OLD.status, NEW.status USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER settlements_transition_guard BEFORE UPDATE ON settlements
  FOR EACH ROW EXECUTE FUNCTION settlements_guard_transition();

-- ============================================================================
-- Ledger (append-only, signed minor units). See ADR-006.
-- Sign convention: amount_minor > 0  => the group owes this user (they are a creditor).
--                  amount_minor < 0  => this user owes the group (they are a debtor).
-- ============================================================================

CREATE TABLE ledger_transactions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id        uuid NOT NULL REFERENCES groups(id),
  kind            text NOT NULL,
  expense_id      uuid REFERENCES expenses(id),
  settlement_id   uuid REFERENCES settlements(id),
  reverses_txn_id uuid REFERENCES ledger_transactions(id),
  group_seq       bigint NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ledger_txn_kind_valid CHECK (kind IN ('expense', 'expense_reversal', 'settlement')),
  CONSTRAINT ledger_txn_refs_match_kind CHECK (
    (kind = 'settlement' AND settlement_id IS NOT NULL AND expense_id IS NULL AND reverses_txn_id IS NULL) OR
    (kind = 'expense' AND expense_id IS NOT NULL AND settlement_id IS NULL AND reverses_txn_id IS NULL) OR
    (kind = 'expense_reversal' AND expense_id IS NOT NULL AND settlement_id IS NULL AND reverses_txn_id IS NOT NULL)
  ),
  -- Lets ledger_entries carry group_id with a composite FK that proves it matches the header.
  CONSTRAINT ledger_txn_id_group_unique UNIQUE (id, group_id),
  -- A transaction can be reversed at most once.
  CONSTRAINT ledger_txn_reversed_once UNIQUE (reverses_txn_id),
  -- One 'expense' and at most one 'expense_reversal' transaction per expense revision; one per settlement.
  CONSTRAINT ledger_txn_expense_kind_unique UNIQUE (expense_id, kind),
  CONSTRAINT ledger_txn_settlement_unique UNIQUE (settlement_id)
);

CREATE TABLE ledger_entries (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ledger_txn_id  uuid NOT NULL,
  group_id       uuid NOT NULL,
  user_id        uuid NOT NULL,
  amount_minor   bigint NOT NULL,
  currency       char(3) NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (ledger_txn_id, group_id) REFERENCES ledger_transactions (id, group_id),
  FOREIGN KEY (group_id, user_id)       REFERENCES group_members (group_id, user_id),
  CONSTRAINT ledger_entries_non_zero CHECK (amount_minor <> 0),
  CONSTRAINT ledger_entries_currency_iso CHECK (currency ~ '^[A-Z]{3}$')
);
-- Balance derivation / reconciliation: SELECT user_id, SUM(amount_minor) ... WHERE group_id = $1 GROUP BY user_id
-- (covering index enables an index-only scan).
CREATE INDEX ledger_entries_group_user_idx ON ledger_entries (group_id, user_id) INCLUDE (amount_minor);
-- Zero-sum check and reversal lookup by transaction.
CREATE INDEX ledger_entries_txn_idx ON ledger_entries (ledger_txn_id);

-- Append-only: no UPDATE or DELETE, ever, on ledger tables.
CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% on % is forbidden: table is append-only', TG_OP, TG_TABLE_NAME USING ERRCODE = '23514';
END $$;
CREATE TRIGGER ledger_entries_append_only BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER ledger_transactions_append_only BEFORE UPDATE OR DELETE ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER expense_payers_append_only BEFORE UPDATE OR DELETE ON expense_payers
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER expense_splits_append_only BEFORE UPDATE OR DELETE ON expense_splits
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Zero-sum invariant: checked at COMMIT (deferred), once per inserted entry row.
-- SUM(bigint) returns numeric in PostgreSQL, so the check itself cannot overflow.
CREATE FUNCTION ledger_txn_must_sum_to_zero() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s numeric;
BEGIN
  SELECT COALESCE(SUM(amount_minor), 0) INTO s FROM ledger_entries WHERE ledger_txn_id = NEW.ledger_txn_id;
  IF s <> 0 THEN
    RAISE EXCEPTION 'ledger transaction % does not sum to zero (sum=%)', NEW.ledger_txn_id, s USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER ledger_entries_zero_sum AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger_txn_must_sum_to_zero();

-- A ledger transaction header must have at least one entry by commit time.
CREATE FUNCTION ledger_txn_must_have_entries() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM ledger_entries WHERE ledger_txn_id = NEW.id) THEN
    RAISE EXCEPTION 'ledger transaction % has no entries', NEW.id USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER ledger_transactions_non_empty AFTER INSERT ON ledger_transactions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger_txn_must_have_entries();

-- ----------------------------------------------------------------------------
-- Expense integrity: write-once supersession pointer, and payers/splits must reconcile with the total.
-- (Whether the LEDGER entries equal payers-minus-splits is application logic, proven by the
--  reconciliation test; it is deliberately not duplicated in SQL. See ADR-006.)
-- ----------------------------------------------------------------------------

CREATE FUNCTION expenses_guard_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.superseded_by_id IS NOT NULL THEN
    RAISE EXCEPTION 'expense % is already superseded', OLD.id USING ERRCODE = '23514';
  END IF;
  IF NEW.superseded_by_id IS NULL
     OR (to_jsonb(NEW) - 'superseded_by_id') IS DISTINCT FROM (to_jsonb(OLD) - 'superseded_by_id') THEN
    RAISE EXCEPTION 'expenses are append-only: only superseded_by_id may be set (once)' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER expenses_update_guard BEFORE UPDATE ON expenses
  FOR EACH ROW EXECUTE FUNCTION expenses_guard_update();
CREATE TRIGGER expenses_no_delete BEFORE DELETE ON expenses
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE FUNCTION check_expense_totals(p_expense_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE e RECORD; payers numeric; splits numeric;
BEGIN
  SELECT revision_kind, total_minor INTO e FROM expenses WHERE id = p_expense_id;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT COALESCE(SUM(paid_minor), 0) INTO payers FROM expense_payers WHERE expense_id = p_expense_id;
  SELECT COALESCE(SUM(owed_minor), 0) INTO splits FROM expense_splits WHERE expense_id = p_expense_id;
  IF e.revision_kind = 'delete' THEN
    IF payers <> 0 OR splits <> 0 THEN
      RAISE EXCEPTION 'delete revision % must not have payers or splits', p_expense_id USING ERRCODE = '23514';
    END IF;
  ELSIF payers <> e.total_minor OR splits <> e.total_minor THEN
    RAISE EXCEPTION 'expense % does not reconcile: total=% payers=% splits=%', p_expense_id, e.total_minor, payers, splits
      USING ERRCODE = '23514';
  END IF;
END $$;

CREATE FUNCTION expenses_totals_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM check_expense_totals(NEW.id); RETURN NULL; END $$;
CREATE FUNCTION expense_children_totals_trigger() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN PERFORM check_expense_totals(NEW.expense_id); RETURN NULL; END $$;

CREATE CONSTRAINT TRIGGER expenses_totals_reconcile AFTER INSERT ON expenses
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION expenses_totals_trigger();
CREATE CONSTRAINT TRIGGER expense_payers_totals_reconcile AFTER INSERT ON expense_payers
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION expense_children_totals_trigger();
CREATE CONSTRAINT TRIGGER expense_splits_totals_reconcile AFTER INSERT ON expense_splits
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION expense_children_totals_trigger();

-- ============================================================================
-- Balances: a DERIVED, rebuildable projection of ledger_entries (never the source of truth).
-- ============================================================================

CREATE TABLE balances (
  group_id      uuid NOT NULL,
  user_id       uuid NOT NULL,
  currency      char(3) NOT NULL,
  balance_minor bigint NOT NULL DEFAULT 0,
  updated_seq   bigint NOT NULL DEFAULT 0,       -- group_seq of the last write that touched this row
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id),
  FOREIGN KEY (group_id, user_id) REFERENCES group_members (group_id, user_id),
  CONSTRAINT balances_currency_iso CHECK (currency ~ '^[A-Z]{3}$')
);

-- All balances in a group must sum to zero at commit time (a rebuildable projection that is
-- also self-checking). Groups are small (tens of members) so the aggregate is cheap.
CREATE FUNCTION balances_group_must_sum_to_zero() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s numeric;
BEGIN
  SELECT COALESCE(SUM(balance_minor), 0) INTO s FROM balances WHERE group_id = NEW.group_id;
  IF s <> 0 THEN
    RAISE EXCEPTION 'balances of group % do not sum to zero (sum=%)', NEW.group_id, s USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER balances_zero_sum AFTER INSERT OR UPDATE ON balances
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION balances_group_must_sum_to_zero();

-- ============================================================================
-- Reliability tables: webhooks, idempotency, outbox
-- ============================================================================

CREATE TABLE webhook_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider      text NOT NULL,
  event_id      text NOT NULL,                   -- provider's event id (Razorpay: X-Razorpay-Event-Id header)
  event_type    text NOT NULL,
  payload       jsonb NOT NULL,
  settlement_id uuid REFERENCES settlements(id),
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,
  CONSTRAINT webhook_events_provider_valid CHECK (provider IN ('razorpay')),
  CONSTRAINT webhook_events_dedupe UNIQUE (provider, event_id)
);
CREATE INDEX webhook_events_settlement_idx ON webhook_events (settlement_id) WHERE settlement_id IS NOT NULL;

CREATE TABLE idempotency_keys (
  user_id         uuid NOT NULL REFERENCES users(id),
  key             text NOT NULL,
  request_hash    bytea NOT NULL,                -- sha256 over method + path + canonical body
  method          text NOT NULL,
  path            text NOT NULL,
  response_status smallint NOT NULL,
  response_body   jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  PRIMARY KEY (user_id, key),                    -- the unique constraint is the source of truth
  CONSTRAINT idempotency_key_len CHECK (char_length(key) BETWEEN 8 AND 128),
  CONSTRAINT idempotency_hash_len CHECK (octet_length(request_hash) = 32)
);
-- Retention job: DELETE ... WHERE expires_at < now().
CREATE INDEX idempotency_expires_idx ON idempotency_keys (expires_at);

CREATE TABLE outbox (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),  -- also the BullMQ job id and the Mongo eventId
  group_id       uuid,                                       -- NULL for non-group events (e.g. login)
  actor_id       uuid,
  aggregate_type text NOT NULL,
  aggregate_id   uuid NOT NULL,
  event_type     text NOT NULL,
  schema_version smallint NOT NULL DEFAULT 1,
  payload        jsonb NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  published_at   timestamptz,
  attempts       integer NOT NULL DEFAULT 0,
  last_error     text,
  CONSTRAINT outbox_attempts_non_negative CHECK (attempts >= 0)
);
-- The relay's hot query touches ONLY unpublished rows (a tiny, constantly-draining set):
--   SELECT ... FROM outbox WHERE published_at IS NULL ORDER BY created_at, id LIMIT $1 FOR UPDATE SKIP LOCKED
CREATE INDEX outbox_unpublished_idx ON outbox (created_at, id) WHERE published_at IS NULL;
-- Retention purge of published rows: DELETE ... WHERE published_at < now() - interval '7 days'
CREATE INDEX outbox_published_idx ON outbox (published_at) WHERE published_at IS NOT NULL;

-- ============================================================================
-- Notifications
-- ============================================================================

CREATE TABLE devices (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id),
  fcm_token    text NOT NULL,
  platform     text NOT NULL,
  app_version  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT devices_platform_valid CHECK (platform IN ('android', 'ios')),
  CONSTRAINT devices_token_unique UNIQUE (fcm_token)
);
-- "All devices to push to for user X".
CREATE INDEX devices_user_idx ON devices (user_id);

CREATE TABLE notification_preferences (
  user_id      uuid NOT NULL REFERENCES users(id),
  category     text NOT NULL,
  push_enabled boolean NOT NULL DEFAULT true,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, category),
  CONSTRAINT notification_prefs_category_valid CHECK (category IN ('expense', 'settlement', 'reminder'))
);

-- Idempotency record for the notifier consumer. Claimed before sending, so redelivery is detected.
CREATE TABLE notification_deliveries (
  outbox_id  uuid NOT NULL,                      -- no FK: outbox rows are purged; this row outlives them
  user_id    uuid NOT NULL REFERENCES users(id),
  status     text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz,
  PRIMARY KEY (outbox_id, user_id),
  CONSTRAINT notification_deliveries_status_valid CHECK (status IN ('claimed', 'sent', 'skipped_preference', 'no_device', 'failed'))
);
CREATE INDEX notification_deliveries_created_idx ON notification_deliveries (created_at);
