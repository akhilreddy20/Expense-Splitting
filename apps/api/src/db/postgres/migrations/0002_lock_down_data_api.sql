-- Hosted PostgreSQL such as Supabase publishes the public schema through a REST API with a public key.
-- This app talks to PostgreSQL only through its own API, so that door must be shut for every table (ADR-013).
--
-- Row level security with no policies denies everyone except the table owner (the role that runs migrations and the
-- API) and roles with BYPASSRLS. Two locks: even if a grant reappears, RLS still returns nothing.
-- Only our own objects are touched, by name: the database may be shared with something else.
-- EVERY later migration that creates a table must enable RLS on it; dbInvariants.test.ts fails otherwise.
DO $$
DECLARE
  t text;
  r text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'users', 'refresh_token_families', 'refresh_tokens', 'groups', 'group_members', 'group_invites',
    'group_sequences', 'group_changes', 'expenses', 'expense_payers', 'expense_splits', 'settlements',
    'ledger_transactions', 'ledger_entries', 'balances', 'webhook_events', 'idempotency_keys', 'outbox',
    'devices', 'notification_preferences', 'notification_deliveries'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    -- These roles exist on Supabase only.
    FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') LOOP
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM %I', t, r);
    END LOOP;
  END LOOP;
END $$;
