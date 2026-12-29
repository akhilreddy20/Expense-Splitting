-- Phase 1 migration: auth and groups invariants (design: docs/design/phase-1-lld.md section 2.1).
-- Forward-only. Every rule here has an adversarial case in apps/api/scripts/invariants.sql.

-- Refresh tokens: a linear chain. A token has at most one child, and is immutable except the one-time used_at
-- (and parent_id, which becomes NULL when the purge deletes the parent).
CREATE UNIQUE INDEX refresh_tokens_parent_unique ON refresh_tokens (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX refresh_tokens_used_idx ON refresh_tokens (used_at) WHERE used_at IS NOT NULL;

-- Every used token has a child pointing at it, so without SET NULL the 7-day purge could never delete anything.
ALTER TABLE refresh_tokens DROP CONSTRAINT refresh_tokens_parent_id_fkey;
ALTER TABLE refresh_tokens ADD CONSTRAINT refresh_tokens_parent_id_fkey
  FOREIGN KEY (parent_id) REFERENCES refresh_tokens (id) ON DELETE SET NULL;

CREATE FUNCTION refresh_tokens_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.family_id IS DISTINCT FROM OLD.family_id
     OR NEW.token_hash IS DISTINCT FROM OLD.token_hash
     OR NEW.issued_at IS DISTINCT FROM OLD.issued_at
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'refresh_tokens: only used_at may change' USING ERRCODE = '23514';
  END IF;
  -- parent_id may only become NULL, and only because the purge deleted the parent (the FK's ON DELETE SET NULL).
  IF NEW.parent_id IS DISTINCT FROM OLD.parent_id
     AND (NEW.parent_id IS NOT NULL OR EXISTS (SELECT 1 FROM refresh_tokens WHERE id = OLD.parent_id)) THEN
    RAISE EXCEPTION 'refresh_tokens: parent_id is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.used_at IS NOT NULL AND NEW.used_at IS DISTINCT FROM OLD.used_at THEN
    RAISE EXCEPTION 'refresh_tokens: a used token cannot be changed or un-used' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER refresh_tokens_guard BEFORE UPDATE ON refresh_tokens
  FOR EACH ROW EXECUTE FUNCTION refresh_tokens_guard();

-- Families: a revoked family stays revoked, with the original reason and time.
CREATE FUNCTION rtf_revocation_final() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.revoked_at IS NOT NULL
     AND (NEW.revoked_at IS DISTINCT FROM OLD.revoked_at OR NEW.revoked_reason IS DISTINCT FROM OLD.revoked_reason) THEN
    RAISE EXCEPTION 'refresh_token_families: a revoked family stays revoked' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rtf_revocation_final BEFORE UPDATE ON refresh_token_families
  FOR EACH ROW EXECUTE FUNCTION rtf_revocation_final();

-- Groups: currency and creator never change (the ledger depends on the currency).
CREATE FUNCTION groups_immutable_core() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.currency IS DISTINCT FROM OLD.currency OR NEW.created_by IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION 'groups: currency and created_by are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER groups_immutable_core BEFORE UPDATE ON groups
  FOR EACH ROW EXECUTE FUNCTION groups_immutable_core();

-- Members: rows are history (never deleted), and a group always keeps an active owner (checked at COMMIT).
CREATE TRIGGER group_members_no_delete BEFORE DELETE ON group_members
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE FUNCTION group_keeps_active_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM group_members WHERE group_id = NEW.group_id AND role = 'owner' AND left_at IS NULL
  ) THEN
    RAISE EXCEPTION 'group % must keep an active owner', NEW.group_id USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER group_members_keep_owner AFTER INSERT OR UPDATE ON group_members
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION group_keeps_active_owner();
