/**
 * How many of a thing one entry stands for (account.qty): two of the same module are one entry at the worth of one,
 * counted twice. Only things slow to sell have a count (equipment, a vehicle, another asset).
 *
 * The record always holds the TOTAL: account.balance and every history entry are what all of them are worth together,
 * so whatever reads a figure (the ledger, Material, the Board, a build from before the count) reads the right one, and
 * the worth of one is worked back out of it here. An entry with no count is one. Amounts are integer cents.
 */

/** The most one entry may count. */
export const QTY_MAX = 9999;

function isCount(n) {
  return Number.isInteger(n) && n >= 1 && n <= QTY_MAX;
}

/** How many an account stands for: its count, and 1 when it has none (or one that is not a count). */
export function countOf(account) {
  return account && isCount(account.qty) ? account.qty : 1;
}

/** A typed count: a whole number from 1 to QTY_MAX ("1,000" is one); undefined for anything else, nothing typed included. */
export function parseCount(text) {
  const s = String(text == null ? '' : text).trim();
  if (!/^(\d{1,6}|\d{1,3},\d{3})$/.test(s)) return undefined;
  const n = Number(s.replace(',', ''));
  return isCount(n) ? n : undefined;
}

/** What one of `n` is worth when all of them are worth `total`, to the cent. */
export function eachOf(total, n) {
  return Math.round(total / n);
}

/** Whether `total` is a whole number of cents for each of `n` (a purchase counted into an entry can leave a part of one). */
export function isEven(total, n) {
  return eachOf(total, n) * n === total;
}

/**
 * What `n` of them are worth together: `each` times n when the worth of one was typed, else what the record holds
 * for `was` of them, taken to n; null when neither is known.
 * @param {{ each: number|null, n: number, standing: number|null, was: number }} f
 */
export function totalOf({ each, n, standing, was }) {
  if (each != null) return each * n;
  return standing == null ? null : n === was ? standing : Math.round((standing * n) / was);
}
