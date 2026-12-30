import { z } from 'zod';

/**
 * Money rules (ADR-007):
 *  - Amounts are integer MINOR units (paise for INR) held as `bigint` in code and BIGINT in PostgreSQL.
 *  - On the JSON wire, minor units are DECIMAL STRINGS ("12345"), never JSON numbers. JSON numbers are
 *    IEEE-754 doubles, and node-postgres returns BIGINT as a string for the same reason.
 *  - Floats are banned for money. Percentages are integer basis points (1% = 100 bp).
 */

/** Largest single expense/settlement: 10^11 paise = INR 1,000,000,000. Mirrors the SQL CHECK constraints. */
export const MAX_AMOUNT_MINOR = 100_000_000_000n;

export const CURRENCY_REGEX = /^[A-Z]{3}$/;
export const currencySchema = z.string().regex(CURRENCY_REGEX, 'ISO 4217 code, e.g. INR');

/** A strictly positive amount on the wire, e.g. an expense total. Parses to bigint. */
export const positiveMinorSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,11}$/, 'positive integer string of minor units')
  .transform((s) => BigInt(s))
  .refine((n) => n <= MAX_AMOUNT_MINOR, `must be <= ${MAX_AMOUNT_MINOR}`);

/**
 * A signed amount on the wire (balances can be negative). Wider than the per-expense cap because a
 * balance is a sum of many entries; bounded to 18 digits (below the BIGINT max of ~9.22e18).
 */
export const signedMinorSchema = z
  .string()
  .regex(/^-?(0|[1-9][0-9]{0,17})$/, 'signed integer string of minor units')
  .transform((s) => BigInt(s));

/** An amount that stays text, for payloads that are stored as JSON (outbox). */
export const minorTextSchema = z.string().regex(/^-?(0|[1-9][0-9]{0,17})$/);

/** Serialize a bigint to its wire form. */
export function minorToWire(n: bigint): string {
  return n.toString(10);
}
