-- Adversarial checks for the database invariants (docs/schema.md "Invariants").
-- Run against a freshly migrated, EMPTY database:
--   psql "$DATABASE_URL" -f apps/api/scripts/invariants.sql
-- Every case prints "CASE n ... EXPECT ..." followed by psql's result. Cases marked EXPECT ERROR must
-- show an ERROR line; cases marked EXPECT OK must not.
-- CI runs this same file: test/integration/invariants.test.ts also checks that each case fails for the right reason.
\set VERBOSITY terse
\set A '00000000-0000-0000-0000-00000000000a'
\set B '00000000-0000-0000-0000-00000000000b'
\set C '00000000-0000-0000-0000-00000000000c'
\set G '00000000-0000-0000-0000-000000000001'
\set E1 '00000000-0000-0000-0000-0000000000e1'
\set T1 '00000000-0000-0000-0000-0000000000f1'

\echo SETUP
INSERT INTO users(id,email,password_hash,display_name) VALUES
 (:'A','a@x.com','h','A'), (:'B','b@x.com','h','B'), (:'C','c@x.com','h','C');
INSERT INTO groups(id,name,currency,created_by) VALUES (:'G','trip','INR',:'A');
INSERT INTO group_members(group_id,user_id,role) VALUES (:'G',:'A','owner'),(:'G',:'B','member');
-- C is deliberately NOT a member.
INSERT INTO group_members(group_id,user_id,role) VALUES (:'G',:'C','member');
UPDATE group_members SET left_at = now() WHERE user_id = :'C'; -- soft-left but still resolvable

\echo CASE 1 EXPECT OK: group_sequences row auto-created by trigger
SELECT last_seq FROM group_sequences WHERE group_id = :'G';

\echo CASE 2 EXPECT OK: valid expense A pays 300, equal split A/B/C; ledger sums to 0; balances sum to 0
BEGIN;
UPDATE group_sequences SET last_seq = last_seq + 1 WHERE group_id = :'G';
INSERT INTO expenses(id,group_id,expense_key,version,revision_kind,description,currency,total_minor,split_type,expense_date,created_by,group_seq,first_seq)
 VALUES (:'E1',:'G',gen_random_uuid(),1,'create','dinner','INR',30000,'equal','2026-11-01',:'A',1,1);
INSERT INTO expense_payers VALUES (:'E1',:'A',30000);
INSERT INTO expense_splits(expense_id,user_id,owed_minor) VALUES (:'E1',:'A',10000),(:'E1',:'B',10000),(:'E1',:'C',10000);
INSERT INTO ledger_transactions(id,group_id,kind,expense_id,group_seq) VALUES (:'T1',:'G','expense',:'E1',1);
INSERT INTO ledger_entries(ledger_txn_id,group_id,user_id,amount_minor,currency) VALUES
 (:'T1',:'G',:'A',30000,'INR'),(:'T1',:'G',:'A',-10000,'INR'),(:'T1',:'G',:'B',-10000,'INR'),(:'T1',:'G',:'C',-10000,'INR');
INSERT INTO balances(group_id,user_id,currency,balance_minor,updated_seq) VALUES
 (:'G',:'A','INR',20000,1),(:'G',:'B','INR',-10000,1),(:'G',:'C','INR',-10000,1);
COMMIT;

\echo CASE 3 EXPECT ERROR: ledger transaction that does not sum to zero
BEGIN;
INSERT INTO ledger_transactions(id,group_id,kind,expense_id,reverses_txn_id,group_seq) VALUES ('00000000-0000-0000-0000-0000000000f9',:'G','expense_reversal',:'E1',:'T1',2);
INSERT INTO ledger_entries(ledger_txn_id,group_id,user_id,amount_minor,currency) VALUES ('00000000-0000-0000-0000-0000000000f9',:'G',:'A',50,'INR');
SET CONSTRAINTS ledger_entries_zero_sum IMMEDIATE; -- this check alone, before the others get a say
COMMIT;

\echo CASE 4 EXPECT ERROR: empty ledger transaction header
BEGIN;
INSERT INTO ledger_transactions(group_id,kind,expense_id,reverses_txn_id,group_seq) VALUES (:'G','expense_reversal',:'E1',:'T1',2);
SET CONSTRAINTS ledger_transactions_non_empty IMMEDIATE;
COMMIT;

\echo CASE 5 EXPECT ERROR (x2): ledger entries are append-only (UPDATE then DELETE)
UPDATE ledger_entries SET amount_minor = 1 WHERE id = (SELECT min(id) FROM ledger_entries);
DELETE FROM ledger_entries WHERE id = (SELECT min(id) FROM ledger_entries);

\echo CASE 6 EXPECT ERROR (x2): total must be positive and within the cap
INSERT INTO expenses(group_id,expense_key,version,revision_kind,description,currency,total_minor,split_type,expense_date,created_by,group_seq,first_seq)
 VALUES (:'G',gen_random_uuid(),1,'create','zero','INR',0,'equal','2026-11-01',:'A',9,9);
INSERT INTO expenses(group_id,expense_key,version,revision_kind,description,currency,total_minor,split_type,expense_date,created_by,group_seq,first_seq)
 VALUES (:'G',gen_random_uuid(),1,'create','huge','INR',100000000001,'equal','2026-11-01',:'A',9,9);

\echo CASE 7 EXPECT ERROR: payers/splits must reconcile with total (splits sum 29999 vs total 30000)
BEGIN;
INSERT INTO expenses(id,group_id,expense_key,version,revision_kind,description,currency,total_minor,split_type,expense_date,created_by,group_seq,first_seq)
 VALUES ('00000000-0000-0000-0000-0000000000e2',:'G',gen_random_uuid(),1,'create','bad','INR',30000,'equal','2026-11-01',:'A',3,3);
INSERT INTO expense_payers VALUES ('00000000-0000-0000-0000-0000000000e2',:'A',30000);
INSERT INTO expense_splits(expense_id,user_id,owed_minor) VALUES ('00000000-0000-0000-0000-0000000000e2',:'A',15000),('00000000-0000-0000-0000-0000000000e2',:'B',14999);
COMMIT;

\echo CASE 8 EXPECT ERROR: a ledger transaction can be reversed only once
BEGIN;
INSERT INTO ledger_transactions(id,group_id,kind,expense_id,reverses_txn_id,group_seq) VALUES ('00000000-0000-0000-0000-0000000000f2',:'G','expense_reversal',:'E1',:'T1',2);
INSERT INTO ledger_entries(ledger_txn_id,group_id,user_id,amount_minor,currency) VALUES
 ('00000000-0000-0000-0000-0000000000f2',:'G',:'A',-30000,'INR'),('00000000-0000-0000-0000-0000000000f2',:'G',:'A',10000,'INR'),
 ('00000000-0000-0000-0000-0000000000f2',:'G',:'B',10000,'INR'),('00000000-0000-0000-0000-0000000000f2',:'G',:'C',10000,'INR');
INSERT INTO ledger_transactions(id,group_id,kind,expense_id,reverses_txn_id,group_seq) VALUES ('00000000-0000-0000-0000-0000000000f3',:'G','expense_reversal',:'E1',:'T1',3);
COMMIT;

\echo CASE 9 EXPECT ERROR: balances in a group must sum to zero at commit
BEGIN;
UPDATE balances SET balance_minor = balance_minor + 1 WHERE group_id = :'G' AND user_id = :'A';
COMMIT;

\echo CASE 10 EXPECT ERROR: ledger entry for a user who is not a member of the group (FK)
INSERT INTO users(id,email,password_hash,display_name) VALUES ('00000000-0000-0000-0000-00000000000d','d@x.com','h','D');
BEGIN;
INSERT INTO ledger_transactions(id,group_id,kind,expense_id,reverses_txn_id,group_seq) VALUES ('00000000-0000-0000-0000-0000000000f4',:'G','expense_reversal',:'E1',:'T1',4);
INSERT INTO ledger_entries(ledger_txn_id,group_id,user_id,amount_minor,currency) VALUES
 ('00000000-0000-0000-0000-0000000000f4',:'G','00000000-0000-0000-0000-00000000000d',5,'INR'),('00000000-0000-0000-0000-0000000000f4',:'G',:'A',-5,'INR');
COMMIT;

\echo CASE 11 EXPECT ERROR: expenses are append-only (editing a financial column)
UPDATE expenses SET total_minor = 1 WHERE id = :'E1';

\echo CASE 12 EXPECT OK then ERROR: superseded_by_id is write-once (second revision, then re-point)
BEGIN;
INSERT INTO expenses(id,group_id,expense_key,version,supersedes_id,revision_kind,description,currency,total_minor,split_type,expense_date,created_by,group_seq,first_seq)
 SELECT '00000000-0000-0000-0000-0000000000e3',group_id,expense_key,2,id,'edit','dinner v2','INR',20000,'equal','2026-11-01',created_by,5,first_seq FROM expenses WHERE id = :'E1';
INSERT INTO expense_payers VALUES ('00000000-0000-0000-0000-0000000000e3',:'A',20000);
INSERT INTO expense_splits(expense_id,user_id,owed_minor) VALUES ('00000000-0000-0000-0000-0000000000e3',:'A',10000),('00000000-0000-0000-0000-0000000000e3',:'B',10000);
UPDATE expenses SET superseded_by_id = '00000000-0000-0000-0000-0000000000e3' WHERE id = :'E1';
COMMIT;
UPDATE expenses SET superseded_by_id = NULL WHERE id = :'E1';

\echo CASE 13 EXPECT OK then ERROR: settlement created->pending is legal; pending->recorded is illegal
INSERT INTO settlements(id,group_id,from_user_id,to_user_id,amount_minor,currency,method,requested_by,group_seq)
 VALUES ('00000000-0000-0000-0000-0000000000a1',:'G',:'B',:'A',10000,'INR','manual',:'B',6);
UPDATE settlements SET status = 'pending' WHERE id = '00000000-0000-0000-0000-0000000000a1';
UPDATE settlements SET status = 'recorded' WHERE id = '00000000-0000-0000-0000-0000000000a1';

\echo CASE 14 EXPECT ERROR: a refresh-token family may have only one live token
INSERT INTO refresh_token_families(id,user_id) VALUES ('00000000-0000-0000-0000-0000000000b1',:'A');
INSERT INTO refresh_tokens(family_id,token_hash,expires_at) VALUES ('00000000-0000-0000-0000-0000000000b1',decode(repeat('aa',32),'hex'),now()+interval '30 days');
INSERT INTO refresh_tokens(family_id,token_hash,expires_at) VALUES ('00000000-0000-0000-0000-0000000000b1',decode(repeat('bb',32),'hex'),now()+interval '30 days');

\echo CASE 15 EXPECT OK: bigint stays exact beyond 2^53 in SQL
SELECT (9007199254740993::bigint + 0)::text AS exact;

\echo CASE 16 EXPECT OK: final balances still sum to zero
SELECT COALESCE(SUM(balance_minor),0) AS sum_must_be_0 FROM balances WHERE group_id = :'G';

-- ---------------------------------------------------------------------------------------------
-- Phase 1 (migration 0001) adversarial cases
-- ---------------------------------------------------------------------------------------------

\echo CASE 17 EXPECT ERROR: the expiry of a refresh token cannot be changed
UPDATE refresh_tokens SET expires_at = now() + interval '900 days' WHERE token_hash = decode(repeat('aa',32),'hex');

\echo CASE 18 EXPECT OK then ERROR: used_at may be set once, never cleared
UPDATE refresh_tokens SET used_at = now() WHERE token_hash = decode(repeat('aa',32),'hex');
UPDATE refresh_tokens SET used_at = NULL WHERE token_hash = decode(repeat('aa',32),'hex');

\echo CASE 19 EXPECT OK then ERROR: a token has at most one child (even across families)
INSERT INTO refresh_tokens(family_id,token_hash,parent_id,expires_at)
 SELECT family_id, decode(repeat('cc',32),'hex'), id, now()+interval '30 days' FROM refresh_tokens WHERE token_hash = decode(repeat('aa',32),'hex');
INSERT INTO refresh_token_families(id,user_id) VALUES ('00000000-0000-0000-0000-0000000000b2',:'B');
INSERT INTO refresh_tokens(family_id,token_hash,parent_id,expires_at)
 SELECT '00000000-0000-0000-0000-0000000000b2', decode(repeat('dd',32),'hex'), id, now()+interval '30 days' FROM refresh_tokens WHERE token_hash = decode(repeat('aa',32),'hex');

\echo CASE 20 EXPECT OK then ERROR: a revoked family stays revoked (reason and time frozen)
UPDATE refresh_token_families SET revoked_at = now(), revoked_reason = 'reuse_detected' WHERE id = '00000000-0000-0000-0000-0000000000b2';
UPDATE refresh_token_families SET revoked_reason = 'logout' WHERE id = '00000000-0000-0000-0000-0000000000b2';

\echo CASE 21 EXPECT ERROR: the currency of a group never changes
UPDATE groups SET currency = 'USD' WHERE id = :'G';

\echo CASE 22 EXPECT ERROR: membership rows are history and cannot be deleted
DELETE FROM group_members WHERE group_id = :'G' AND user_id = :'B';

\echo CASE 23 EXPECT ERROR at COMMIT: the last active owner cannot leave
BEGIN;
UPDATE group_members SET left_at = now() WHERE group_id = :'G' AND user_id = :'A';
COMMIT;

\echo CASE 24 EXPECT OK: ownership can move to another member in one transaction
BEGIN;
UPDATE group_members SET role = 'owner' WHERE group_id = :'G' AND user_id = :'B';
UPDATE group_members SET role = 'member', left_at = now() WHERE group_id = :'G' AND user_id = :'A';
COMMIT;
SELECT user_id, role, left_at IS NOT NULL AS left FROM group_members WHERE group_id = :'G' ORDER BY user_id;

-- ---------------------------------------------------------------------------------------------
-- Phase 2 (migration 0003) adversarial cases. Group G2: A and B are members, D is not.
-- X1 is a valid expense: A pays 200, A and B share it.
-- ---------------------------------------------------------------------------------------------
\set D '00000000-0000-0000-0000-00000000000d'
\set G2 '00000000-0000-0000-0000-000000000002'
\set KX '00000000-0000-0000-0000-0000000000c1'
\set X1 '00000000-0000-0000-0000-0000000000d1'
\set X2 '00000000-0000-0000-0000-0000000000d2'
\set X3 '00000000-0000-0000-0000-0000000000d3'
\set X4 '00000000-0000-0000-0000-0000000000d4'
\set L1 '00000000-0000-0000-0000-0000000001f1'
\set L2 '00000000-0000-0000-0000-0000000001f2'
\set L3 '00000000-0000-0000-0000-0000000001f3'

\echo CASE 25 EXPECT OK: a valid expense passes every check
BEGIN;
INSERT INTO groups(id,name,currency,created_by) VALUES (:'G2','flat','INR',:'A');
INSERT INTO group_members(group_id,user_id,role) VALUES (:'G2',:'A','owner'),(:'G2',:'B','member');
INSERT INTO expenses(id,group_id,expense_key,version,revision_kind,description,currency,total_minor,split_type,expense_date,created_by,group_seq,first_seq)
 VALUES (:'X1',:'G2',:'KX',1,'create','taxi','INR',200,'equal','2026-12-31',:'A',1,1);
INSERT INTO expense_payers VALUES (:'X1',:'A',200);
INSERT INTO expense_splits(expense_id,user_id,owed_minor) VALUES (:'X1',:'A',100),(:'X1',:'B',100);
INSERT INTO ledger_transactions(id,group_id,kind,expense_id,group_seq) VALUES (:'L1',:'G2','expense',:'X1',1);
INSERT INTO ledger_entries(ledger_txn_id,group_id,user_id,amount_minor,currency) VALUES
 (:'L1',:'G2',:'A',200,'INR'),(:'L1',:'G2',:'A',-100,'INR'),(:'L1',:'G2',:'B',-100,'INR');
COMMIT;

\echo CASE 26 EXPECT ERROR: all ledger signs swapped (it still sums to zero)
BEGIN;
INSERT INTO expenses(id,group_id,expense_key,version,revision_kind,description,currency,total_minor,split_type,expense_date,created_by,group_seq,first_seq)
 VALUES (:'X4',:'G2',gen_random_uuid(),1,'create','swapped','INR',200,'equal','2026-12-31',:'A',2,2);
INSERT INTO expense_payers VALUES (:'X4',:'A',200);
INSERT INTO expense_splits(expense_id,user_id,owed_minor) VALUES (:'X4',:'A',100),(:'X4',:'B',100);
INSERT INTO ledger_transactions(id,group_id,kind,expense_id,group_seq) VALUES (:'L3',:'G2','expense',:'X4',2);
INSERT INTO ledger_entries(ledger_txn_id,group_id,user_id,amount_minor,currency) VALUES (:'L3',:'G2',:'A',-100,'INR'),(:'L3',:'G2',:'B',100,'INR');
COMMIT;

\echo CASE 27 EXPECT ERROR: revision 2 without retiring revision 1
BEGIN;
INSERT INTO expenses(id,group_id,expense_key,version,supersedes_id,revision_kind,description,currency,total_minor,split_type,expense_date,created_by,group_seq,first_seq)
 VALUES (:'X2',:'G2',:'KX',2,:'X1','delete','taxi','INR',200,'equal','2026-12-31',:'A',3,1);
COMMIT;

\echo CASE 28 EXPECT ERROR: a pointer to a revision of another expense
UPDATE expenses SET superseded_by_id = (SELECT id FROM expenses WHERE group_id = :'G' AND version = 2) WHERE id = :'X1';

\echo CASE 29 EXPECT ERROR: an expense in another currency than its group
BEGIN;
INSERT INTO expenses(id,group_id,expense_key,version,revision_kind,description,currency,total_minor,split_type,expense_date,created_by,group_seq,first_seq)
 VALUES (:'X4',:'G2',gen_random_uuid(),1,'create','dollars','USD',100,'equal','2026-12-31',:'A',2,2);
INSERT INTO expense_payers VALUES (:'X4',:'A',100);
INSERT INTO expense_splits(expense_id,user_id,owed_minor) VALUES (:'X4',:'A',100);
COMMIT;

\echo CASE 30 EXPECT ERROR: a participant from outside the group, even with a share of zero
BEGIN;
INSERT INTO expenses(id,group_id,expense_key,version,revision_kind,description,currency,total_minor,split_type,expense_date,created_by,group_seq,first_seq)
 VALUES (:'X4',:'G2',gen_random_uuid(),1,'create','outsider','INR',100,'equal','2026-12-31',:'A',2,2);
INSERT INTO expense_payers VALUES (:'X4',:'A',100);
INSERT INTO expense_splits(expense_id,user_id,owed_minor) VALUES (:'X4',:'A',100),(:'X4',:'D',0);
COMMIT;

\echo CASE 31 EXPECT ERROR: a reversal that sums to zero but is not the exact opposite
BEGIN;
INSERT INTO ledger_transactions(id,group_id,kind,expense_id,reverses_txn_id,group_seq) VALUES (:'L2',:'G2','expense_reversal',:'X1',:'L1',4);
INSERT INTO ledger_entries(ledger_txn_id,group_id,user_id,amount_minor,currency) VALUES (:'L2',:'G2',:'A',-50,'INR'),(:'L2',:'G2',:'B',50,'INR');
COMMIT;

\echo CASE 32 EXPECT OK then ERROR: a valid delete commits, and a deleted expense cannot be edited
BEGIN;
INSERT INTO expenses(id,group_id,expense_key,version,supersedes_id,revision_kind,description,currency,total_minor,split_type,expense_date,created_by,group_seq,first_seq)
 VALUES (:'X2',:'G2',:'KX',2,:'X1','delete','taxi','INR',200,'equal','2026-12-31',:'A',3,1);
UPDATE expenses SET superseded_by_id = :'X2' WHERE id = :'X1';
INSERT INTO ledger_transactions(id,group_id,kind,expense_id,reverses_txn_id,group_seq) VALUES (:'L2',:'G2','expense_reversal',:'X1',:'L1',3);
INSERT INTO ledger_entries(ledger_txn_id,group_id,user_id,amount_minor,currency)
 SELECT :'L2',group_id,user_id,-amount_minor,currency FROM ledger_entries WHERE ledger_txn_id = :'L1';
COMMIT;
BEGIN;
INSERT INTO expenses(id,group_id,expense_key,version,supersedes_id,revision_kind,description,currency,total_minor,split_type,expense_date,created_by,group_seq,first_seq)
 VALUES (:'X3',:'G2',:'KX',3,:'X2','edit','taxi','INR',200,'equal','2026-12-31',:'A',4,1);
INSERT INTO expense_payers VALUES (:'X3',:'A',200);
INSERT INTO expense_splits(expense_id,user_id,owed_minor) VALUES (:'X3',:'A',100),(:'X3',:'B',100);
UPDATE expenses SET superseded_by_id = :'X3' WHERE id = :'X2';
COMMIT;

\echo CASE 33 EXPECT ERROR: an idempotency key without an answer
INSERT INTO idempotency_keys(user_id,key,request_hash,method,path,expires_at) VALUES (:'A','key-00000001',decode(repeat('aa',32),'hex'),'POST','/x',now());
