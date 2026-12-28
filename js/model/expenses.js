/**
 * Expenses: what a calendar month cost, and what one of its days did. The first section of money in and out (views/expenses.js)
 * and the block under net worth on the Board. It counts nothing of its own: every sum is the ledger's (spendingByCategory,
 * spendRows), as "Where it went" and the Scoresheet count, so two screens never disagree.
 *
 *   monthExpenses(state, nowMs, { ledger, day })   a month through its last day or today, the day asked for beside it, by
 *                                                  row: the necessities (the bills' categories), the everyday spending, the
 *                                                  one-off purchases and what has no category; then the bills still to come
 *   BUNDLES                                        the categories read as one figure (Transportation), each still its own
 *
 * - A bill is counted once: in the month when the bank charges it, else among the bills still to come (ledger.billsDue).
 * - Transfers and card payments are in no figure, nor is a line of the Book that is no spending (book.idleLines).
 * - A category whose refunds outweigh its purchases in the month counts as 0, as everywhere else; what came back beyond
 *   them is told apart (`back`), so the days add up to the month less it.
 *
 * Pure: no clock (`nowMs` is given), no DOM, no storage.
 */

import { CATEGORIES, klassOf } from './schema.js';
import { addDays, addMonthsYm, diffDays, endOfMonth, isYmd, monthOf, startOfMonth } from './dates.js';
import { makeLedger } from './ledger.js';
import { idleLines } from './book.js';
import { floorOf } from './flowsection.js';

const UNFILED = 'other';

/** Categories the owner reads as one figure; each keeps its own beside it. */
export const BUNDLES = Object.freeze({
  transport: Object.freeze(['transit', 'tolls_parking', 'fuel_auto', 'rideshare']),
  recreation: Object.freeze(['social', 'entertainment']),
  food: Object.freeze(['cafe', 'eating_out', 'convenience', 'delivery']),
});
const BUNDLE_OF = new Map(Object.entries(BUNDLES).flatMap(([key, list]) => list.map((category) => [category, key])));
/** The rows that keep their place and stand at $0.00 too: a figure asked for is always there to read. */
const ALWAYS = Object.freeze(['groceries', 'transport', 'laundry', 'food', 'recreation']);
export const GROUPS = Object.freeze(['bills', 'everyday', 'oneoff', 'unfiled']);

/** The row a category is read in: its bundle, else itself. */
export function rowOf(category) {
  return BUNDLE_OF.get(category) || category;
}

/** The group of a category: the bills' own, one-off purchases, none yet, else everyday spending. */
export function groupOf(category) {
  if (category === UNFILED || !Object.hasOwn(CATEGORIES, category)) return 'unfiled';
  const klass = klassOf(category);
  return klass === 'book' ? 'bills' : klass === 'oneoff' ? 'oneoff' : 'everyday';
}

/** As flows.js: a counted row the bank has not posted. A figure that holds one is an estimate. */
const isUnposted = (tx) => !!tx.pending || tx.source === 'manual';
const signed = (tx) => (tx.flow === 'in' ? -1 : 1) * Math.round(tx.amount);
const categoryOf = (tx) => (typeof tx.category === 'string' && tx.category ? tx.category : UNFILED);
const sum = (list, pick) => list.reduce((n, one) => n + pick(one), 0);

/**
 * @param {object} state
 * @param {number} nowMs
 * @param {{ ledger?: object, day?: string }} [opts]  `day`: the day shown beside its month; today when absent, ahead or
 *   before the record
 * @returns {{
 *   today: string, ym: string, from: string, to: string, end: string, current: boolean, prev: string|null, next: string|null,
 *   day: string, dayCents: number, dayEst: boolean, dayPrev: string|null, dayNext: string|null, dayStatus: string|null,
 *   groups: { key: string, cents: number, day: number, est: boolean, dayEst: boolean, rows: object[] }[],
 *   total: number, est: boolean, everyday: number, back: number, perDay: number|null, daysIn: number, partial: boolean,
 *   due: object[], dueCents: number, full: number,
 *   unposted: { count: number, cents: number }, cash: number, late: string|null,
 *   days: { day: string, cents: number, bills: number, est: boolean, status: string|null }[] }}
 *   a row: { key, cents, day, est, dayEst, parts: { category, cents, day, est }[], txs }; `late` the first day of the month
 *   the bank may still add to; `partial` the record starts inside the month; `prev` and `next` the days that open the months
 *   beside it, null past either end of the record.
 */
export function monthExpenses(state, nowMs, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const ledger = o.ledger || makeLedger(state, nowMs);
  const today = ledger.today;
  const floor = floorOf(state) || today;
  const day = isYmd(o.day) && o.day <= today && o.day >= floor ? o.day : today;
  const ym = monthOf(day);
  const current = ym === monthOf(today);
  const end = endOfMonth(ym);
  const from = startOfMonth(ym) < floor ? (floor <= end ? floor : startOfMonth(ym)) : startOfMonth(ym);
  const to = current ? today : end;

  const txs = ledger.spendRows(from, to);
  const add = (map, key, cents) => map.set(key, (map.get(key) || 0) + cents);
  const month = new Map();
  for (const one of ledger.spendingByCategory(from, to)) add(month, known(one.category), one.amount);
  const total = sum([...month.values()], (cents) => cents);
  const net = new Map();
  const onDay = new Map();
  const unsure = new Set();
  const unsureDay = new Set();
  const byRow = new Map();
  const byDay = new Map();
  for (const tx of txs) {
    const category = known(categoryOf(tx));
    const cents = signed(tx);
    add(net, categoryOf(tx), cents);
    if (isUnposted(tx)) unsure.add(category);
    if (tx.day === day) {
      add(onDay, category, cents);
      if (isUnposted(tx)) unsureDay.add(category);
    }
    const key = rowOf(category);
    if (!byRow.has(key)) byRow.set(key, []);
    byRow.get(key).push(tx);
    const one = byDay.get(tx.day) || { cents: 0, bills: 0, est: false };
    one.cents += cents;
    if (groupOf(category) === 'bills') one.bills += cents;
    if (isUnposted(tx)) one.est = true;
    byDay.set(tx.day, one);
  }
  const back = -sum([...net.values()], (cents) => Math.min(0, cents));

  const rows = new Map();
  for (const key of ALWAYS) rows.set(key, null);
  for (const category of new Set([...month.keys(), ...onDay.keys()])) rows.set(rowOf(category), null);
  for (const key of rows.keys()) {
    const parts = (BUNDLES[key] || [key]).map((category) => ({
      category, cents: month.get(category) || 0, day: onDay.get(category) || 0, est: unsure.has(category), dayEst: unsureDay.has(category),
    })).filter((one) => !BUNDLES[key] || one.cents !== 0 || one.day !== 0);
    rows.set(key, {
      key, parts, cents: sum(parts, (one) => one.cents), day: sum(parts, (one) => one.day), est: parts.some((one) => one.est),
      dayEst: parts.some((one) => one.dayEst), txs: (byRow.get(key) || []).slice().reverse(),
    });
  }
  const place = (key) => { const i = ALWAYS.indexOf(key); return i < 0 ? ALWAYS.length : i; };
  const order = (a, b) => place(a.key) - place(b.key) || b.cents - a.cents || (a.key < b.key ? -1 : 1);
  const groups = GROUPS.map((key) => {
    const list = [...rows.values()].filter((row) => groupOf((BUNDLES[row.key] || [row.key])[0]) === key).sort(order);
    return { key, rows: list, cents: sum(list, (row) => row.cents), day: sum(list, (row) => row.day), est: list.some((row) => row.est), dayEst: list.some((row) => row.dayEst) };
  });

  // a line that is no spending when it is charged (a card's payment, a transfer) is no bill to come either
  const idle = current ? idleLines(state, today) : null;
  const lines = new Map((Array.isArray(state.recurring) ? state.recurring : []).filter(Boolean).map((rec) => [rec.id, rec]));
  const due = current ? ledger.billsDue(end).filter((one) => { const why = idle(lines.get(one.id)); return !why || why === 'debt'; }) : [];
  const dueCents = sum(due, (one) => one.amount);

  const pending = txs.filter(isUnposted);
  const everyday = groups.find((group) => group.key === 'everyday').cents;
  const daysIn = diffDays(from, to) + 1;
  const days = [];
  let late = null;
  let filling = true; // from the last day back to the first one the bank is done with
  for (let d = to; d >= from; d = addDays(d, -1)) {
    const one = byDay.get(d) || { cents: 0, bills: 0, est: false };
    const status = ledger.dataStatus(d);
    filling = filling && status !== 'final';
    if (filling) late = d;
    days.push({ day: d, ...one, status });
  }
  const prevYm = addMonthsYm(ym, -1);
  const nextYm = addMonthsYm(ym, 1);
  return {
    today, ym, from, to, end, current,
    prev: endOfMonth(prevYm) >= floor ? endOfMonth(prevYm) : null,
    next: current ? null : nextYm === monthOf(today) ? today : endOfMonth(nextYm),
    day, dayCents: sum([...onDay.values()], (cents) => cents), dayEst: unsureDay.size > 0,
    dayPrev: addDays(day, -1) >= floor ? addDays(day, -1) : null, dayNext: day < today ? addDays(day, 1) : null, dayStatus: ledger.dataStatus(day),
    groups, total, est: pending.length > 0, everyday, back, daysIn, partial: from > startOfMonth(ym),
    perDay: daysIn > 0 ? Math.round(everyday / daysIn) : null,
    due, dueCents, full: total + dueCents,
    unposted: { count: pending.length, cents: sum(pending, signed) }, cash: month.get('cash_withdrawal') || 0, late, days,
  };
}

/** What one day cost, net of refunds, with how completely the bank has reported it. */
export function dayExpenses(ledger, day) {
  const rows = ledger.spendRows(day, day);
  return { day, cents: sum(rows, signed), est: rows.some(isUnposted), status: ledger.dataStatus(day) };
}

/** A category the app has no name for is read with what has none yet. */
function known(category) {
  return Object.hasOwn(CATEGORIES, category) ? category : UNFILED;
}
