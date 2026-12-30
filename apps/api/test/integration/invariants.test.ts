import { readFileSync } from 'node:fs';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Client, Pool } from 'pg';
import { TEST_DATABASE_URL } from '../helpers/env';

/**
 * Runs apps/api/scripts/invariants.sql, the file people run by hand with psql, and checks every case: does it pass or
 * fail as announced, and does it fail for the reason it is about? (A case can go red because of a typo and look fine.)
 */
const REASON: Record<number, RegExp> = {
  3: /does not sum to zero/,
  4: /has no entries/,
  5: /append-only/,
  6: /expenses_total_positive_capped/,
  7: /does not reconcile/,
  8: /ledger_txn_reversed_once/,
  9: /balances of group .* do not sum to zero/,
  10: /ledger_entries_group_id_user_id_fkey/,
  11: /append-only/,
  12: /already superseded/,
  13: /illegal settlement transition/,
  14: /refresh_tokens_one_live_per_family/,
  17: /only used_at may change/,
  18: /cannot be changed or un-used/,
  19: /refresh_tokens_parent_unique/,
  20: /stays revoked/,
  21: /currency and created_by are immutable/,
  22: /append-only/,
  23: /must keep an active owner/,
  26: /does not match its expense/,
  27: /does not follow its predecessor/,
  28: /does not replace it/,
  29: /not in the currency of its group/,
  30: /participant outside its group/,
  31: /not the exact reverse/,
  32: /does not follow its predecessor/,
  33: /without a response/,
};

interface Case {
  no: number;
  title: string;
  statements: string[];
}

function parse(file: string): { setup: string[]; cases: Case[] } {
  const vars = new Map<string, string>();
  const blocks: { title: string; text: string }[] = [];
  for (const line of file.split('\n')) {
    const set = /^\\set (\w+) '([^']*)'/.exec(line);
    if (set) vars.set(set[1]!, set[2]!);
    else if (line.startsWith('\\echo ')) blocks.push({ title: line.slice(6), text: '' });
    else if (!line.startsWith('\\') && blocks.length > 0)
      blocks.at(-1)!.text += `${line.replace(/--.*$/, '')}\n`;
  }
  const split = (text: string) =>
    text
      .replace(/:'(\w+)'/g, (_all, name: string) => {
        const value = vars.get(name);
        if (value === undefined) throw new Error(`unknown psql variable ${name}`);
        return `'${value}'`;
      })
      .split(/;\s*(?:\n|$)/)
      .map((s) => s.trim())
      .filter(Boolean);
  const [setup, ...cases] = blocks;
  return {
    setup: split(setup!.text),
    cases: cases.map((b) => ({
      no: Number(/^CASE (\d+)/.exec(b.title)![1]),
      title: b.title,
      statements: split(b.text),
    })),
  };
}

const { setup, cases } = parse(
  readFileSync(path.join(__dirname, '../../scripts/invariants.sql'), 'utf8'),
);
const url = new URL(TEST_DATABASE_URL);
const name = `${url.pathname.slice(1).replace(/_test$/, '')}_invariants_test`;
const own = new URL(TEST_DATABASE_URL);
own.pathname = `/${name}`;
let db: Client;

beforeAll(async () => {
  const admin = new URL(TEST_DATABASE_URL);
  admin.pathname = '/postgres';
  const a = new Client({ connectionString: admin.toString() });
  await a.connect();
  await a.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await a.query(`CREATE DATABASE "${name}"`);
  await a.end();
  const pool = new Pool({ connectionString: own.toString(), max: 1 });
  await migrate(drizzle(pool), {
    migrationsFolder: path.join(__dirname, '../../src/db/postgres/migrations'),
  });
  await pool.end();
  db = new Client({ connectionString: own.toString() });
  await db.connect();
  for (const s of setup) await db.query(s);
});
afterAll(() => db.end());

describe('invariants.sql', () => {
  it('has 33 cases, numbered without gaps', () => {
    expect(cases.map((c) => c.no)).toEqual(Array.from({ length: 33 }, (_, i) => i + 1));
  });

  // The cases build on each other, so they run in file order.
  it.each(cases.map((c) => [c.title, c] as const))('%s', async (title, c) => {
    const errors: { at: number; message: string }[] = [];
    for (const [at, statement] of c.statements.entries()) {
      try {
        await db.query(statement);
      } catch (err) {
        const e = err as { code?: string; message: string };
        if (e.code !== '25P02') errors.push({ at, message: e.message }); // "transaction is aborted" is an echo
        if (/^COMMIT/.test(statement)) await db.query('ROLLBACK').catch(() => undefined);
      }
    }
    const expected = title.includes('EXPECT ERROR (x2)') ? 2 : title.includes('ERROR') ? 1 : 0;
    expect(errors.map((e) => e.message)).toHaveLength(expected);
    for (const e of errors) expect(e.message).toMatch(REASON[c.no]!);
  });
});
