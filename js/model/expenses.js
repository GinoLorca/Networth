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
 * - A bill is counted once: in the month when the bank charges it, or when the owner ticks a payment they send that the bank
 *   does not show (handpaid.js), else among the bills still to come (ledger.billsDue).
 * - Every line is fixed (it has to be paid as it is) or flexible (it can be tightened): the bills' categories are fixed and
 *   the everyday ones flexible, unless the owner says otherwise (spending.js kindSaid). The groups keep their codes, 'bills'
 *   and 'everyday'.
 * - A flexible line's plan (an amount and how often, spending.js) is no spending and no bill: it is only what the spending is
 *   held against, and it enters no total, no bill to come and no figure of cash. Eating out is held to the daily budget.
 * - Transfers and card payments are in no figure, nor is a line of the Book that is no spending (book.idleLines).
 * - A finished month of which another device holds more takes that device's count (months.js), by category: the total is the same
 *   on every device. The purchases behind it stay where they were read, so each line says how much of it (`away`) has none to
 *   list here, and a day holds this device's own rows alone.
 * - A category whose refunds outweigh its purchases in the month counts as 0, as everywhere else; what came back beyond
 *   them is told apart (`back`), so the days add up to the month less it.
 *
 * Pure: no clock (`nowMs` is given), no DOM, no storage.
 */

import { CATEGORIES, klassOf } from './schema.js';
import { addDays, addMonthsYm, diffDays, endOfMonth, isYmd, monthOf, startOfMonth } from './dates.js';
import { makeLedger } from './ledger.js';
import { byHandStandingOf, idleLines, runsByHand } from './book.js';
import { billCategory } from './handpaid.js';
import { kindSaid, monthlyOf, planFor, planIn } from './spending.js';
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

/** The group a row stands in: where the owner put it, else its category's own. */
export function groupOfRow(state, key) {
  const own = groupOf((BUNDLES[key] || [key])[0]);
  const said = own === 'unfiled' ? null : kindSaid(state, key);
  return said ? (said === 'fixed' ? 'bills' : 'everyday') : own;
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
 *   and: `hand` the payments ticked that the bank does not show, `asks` those the bank may show already (handpaid.js), `gaps` a
 *   payment the owner sends that the month may lack ('none' not ticked, 'moved' counted in another month, 'before' from before
 *   the app followed it), `plan` the flexible lines that have one, together: { cents, spent, left, est } or null.
 *   a row: { key, cents, day, est, dayEst, parts: { category, cents, day, est }[], txs, bills, plan }; `bills` what it holds of the
 *   recurring bills: { id, name, cents, day, state: 'paid'|'ticked'|'due'|'late', due, how, said }; `plan` null or { from: 'set'|'daily'|'bills',
 *   cents, spent, left, est, parts: { category, cents, times, every, amount }[] }; `away` (of the month and of a row) what it holds, above or below this device's own rows, by another
 *   device's count, 0 with none; `late` the first day of the month
 *   the bank may still add to; `partial` the record starts inside the month; `prev` and `next` the days that open the months
 *   beside it, null past either end of the record.
 */
export function monthExpenses(state, nowMs, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const ledger = o.ledger || makeLedger(state, nowMs);
  const today = ledger.today;
  const floor = floorOf(state) || today;
  const ticks = ledger.paidByHand().ticks;
  const day = isYmd(o.day) && o.day <= today && o.day >= floor ? o.day : today;
  const ym = monthOf(day);
  const current = ym === monthOf(today);
  const end = endOfMonth(ym);
  const from = startOfMonth(ym) < floor ? (floor <= end ? floor : startOfMonth(ym)) : startOfMonth(ym);
  const to = current ? today : end;

  const txs = ledger.ownSpendRows(from, to);
  const counted = ledger.spendRows(from, to);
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
  for (const tx of counted) add(net, categoryOf(tx), signed(tx));
  const elsewhere = ledger.elsewhere(from, to).months.length > 0;
  const mine = new Map();
  for (const tx of txs) {
    const category = known(categoryOf(tx));
    const cents = signed(tx);
    add(mine, category, cents);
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
    if (groupOfRow(state, key) === 'bills') one.bills += cents;
    if (isUnposted(tx)) one.est = true;
    byDay.set(tx.day, one);
  }
  const back = -sum([...net.values()], (cents) => Math.min(0, cents));

  // a line that is no spending when it is charged (a card's payment, a transfer) is no bill to come either
  const idle = current ? idleLines(state, today) : null;
  const lines = new Map((Array.isArray(state.recurring) ? state.recurring : []).filter(Boolean).map((rec) => [rec.id, rec]));
  const due = current ? ledger.billsDue(end).filter((one) => { const why = idle(lines.get(one.id)); return !why || why === 'debt'; }) : [];
  const dueCents = sum(due, (one) => one.amount);

  // (one the app has no spending category for, a payment to a card say, is on the list alone)
  const placed = due.filter((one) => Object.hasOwn(CATEGORIES, one.category));
  const dueIn = (key) => placed.filter((one) => rowOf(one.category) === key);

  const rows = new Map();
  for (const key of ALWAYS) rows.set(key, null);
  for (const one of placed) rows.set(rowOf(one.category), null);
  for (const category of Object.keys(CATEGORIES)) if (category !== UNFILED && groupOf(category) !== 'unfiled' && planOn(state, category, ym, today)) rows.set(rowOf(category), null);
  for (const category of new Set([...month.keys(), ...onDay.keys(), ...(elsewhere ? mine.keys() : [])])) rows.set(rowOf(category), null);
  for (const key of rows.keys()) {
    const parts = (BUNDLES[key] || [key]).map((category) => ({
      category, cents: month.get(category) || 0, day: onDay.get(category) || 0, est: unsure.has(category), dayEst: unsureDay.has(category),
    })).filter((one) => !BUNDLES[key] || one.cents !== 0 || one.day !== 0);
    const row = {
      key, parts, cents: sum(parts, (one) => one.cents), day: sum(parts, (one) => one.day), est: parts.some((one) => one.est),
      dayEst: parts.some((one) => one.dayEst),
      away: elsewhere ? sum(BUNDLES[key] || [key], (category) => (month.get(category) || 0) - Math.max(0, mine.get(category) || 0)) : 0, txs: (byRow.get(key) || []).slice().reverse(),
    };
    row.bills = billsOf(row, lines, dueIn(key), ticks);
    row.plan = planOfRow(state, ledger, row, { ym, today, end, month, current });
    rows.set(key, row);
  }
  const place = (key) => { const i = ALWAYS.indexOf(key); return i < 0 ? ALWAYS.length : i; };
  const order = (a, b) => place(a.key) - place(b.key) || b.cents - a.cents || (a.key < b.key ? -1 : 1);
  const groups = GROUPS.map((key) => {
    const list = [...rows.values()].filter((row) => groupOfRow(state, row.key) === key).sort(order);
    return { key, rows: list, cents: sum(list, (row) => row.cents), day: sum(list, (row) => row.day), est: list.some((row) => row.est), dayEst: list.some((row) => row.dayEst) };
  });

  const pending = txs.filter((tx) => isUnposted(tx) && !tx.hand);
  const byTick = txs.filter((tx) => tx.hand);
  const planned = groups.find((group) => group.key === 'everyday').rows.filter((row) => row.plan && row.plan.from !== 'bills').map((row) => row.plan);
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
    groups, total, est: pending.length > 0 || byTick.length > 0, everyday, back, daysIn, partial: from > startOfMonth(ym),
    perDay: daysIn > 0 ? Math.round(everyday / daysIn) : null,
    due, dueCents, full: total + dueCents,
    unposted: { count: pending.length, cents: sum(pending, signed) }, cash: month.get('cash_withdrawal') || 0, late, days,
    away: elsewhere ? sum([...rows.values()], (row) => row.away) : 0, elsewhere,
    hand: { count: byTick.length, cents: sum(byTick, signed) },
    asks: ledger.paidByHand().asks.filter((one) => current || monthOf(one.on) === ym),
    gaps: gapsOf(state, ledger, ym, today, rows),
    plan: planned.length ? { cents: sum(planned, (one) => one.cents), spent: sum(planned, (one) => one.spent), left: sum(planned, (one) => one.left), est: planned.some((one) => one.est) } : null,
  };
}

/** The recurring bills a row holds: those paid in the month, then those still to come. */
function billsOf(row, lines, due, ticks) {
  const out = [];
  for (const tx of row.txs) {
    if (tx.recurringId == null || tx.flow === 'in' || !lines.has(tx.recurringId)) continue;
    const rec = lines.get(tx.recurringId);
    const tick = ticks.find((one) => (tx.hand ? one.id === tx.recurringId && one.day === tx.due : one.txId === tx.id));
    out.push({
      id: rec.id, name: rec.name || tx.merchant || '', cents: Math.round(tx.amount), day: tx.day, state: tx.hand ? 'ticked' : 'paid',
      due: tick ? tick.day : null, how: tick ? tick.how : null, said: !!tick && tick.how !== null, byHand: rec.byHand === true,
    });
  }
  out.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.name < b.name ? -1 : 1));
  return out.concat(due.map((one) => ({ id: one.id, name: one.name, cents: one.amount, day: one.day, state: one.overdue ? 'late' : 'due', due: one.day, how: null, said: false, byHand: one.byHand })));
}

function planOn(state, category, ym, today) {
  const plan = planFor(state, category);
  return plan && klassOf(category) !== 'game' ? planIn(plan, ym, today) : null;
}

/** What a row is held to in the month: the owner's plans for its categories, the daily budget for eating out, else its own bills. */
function planOfRow(state, ledger, row, { ym, today, end, month, current }) {
  const make = (from, cents, spent, parts) => ({ from, cents, spent, left: cents - spent, est: row.est, parts });
  const list = BUNDLES[row.key] || [row.key];
  if (list.every((category) => klassOf(category) === 'game')) {
    if (!current) return null;
    let cents = 0;
    for (let day = startOfMonth(ym); day <= end; day = addDays(day, 1)) {
      const { segment } = ledger.habitFor(today);
      if (!segment) return null;
      const line = ledger.dayType(day) === 'work' ? segment.winWork : segment.winOff;
      cents += Number.isFinite(line) && line > 0 ? Math.round(line) : 0;
    }
    return cents > 0 ? make('daily', cents, row.cents, []) : null;
  }
  const parts = [];
  for (const category of list) {
    const plan = planFor(state, category);
    const one = plan && klassOf(category) !== 'game' ? planIn(plan, ym, today) : null;
    if (one) parts.push({ category, cents: one.cents, times: one.times, every: plan.every, amount: plan.cents, spent: month.get(category) || 0 });
  }
  if (parts.length) return make('set', sum(parts, (one) => one.cents), sum(parts, (one) => one.spent), parts);
  const waiting = sum(row.bills.filter((one) => one.state === 'due' || one.state === 'late'), (one) => one.cents);
  return waiting > 0 ? make('bills', row.cents + waiting, row.cents, []) : null;
}

/** The payments the owner sends that a month may lack, so its total never passes for whole when a rent is missing. */
function gapsOf(state, ledger, ym, today, rows) {
  const gaps = [];
  const from = startOfMonth(ym);
  const end = endOfMonth(ym);
  const counted = new Map(ledger.paidByHand().ticks.map((one) => [one.id + '|' + one.day, one]));
  for (const entry of Array.isArray(state.recurring) ? state.recurring : []) {
    if (!entry || !runsByHand(entry)) continue;
    const base = { id: entry.id, name: entry.name, category: billCategory(state, entry), cents: Math.round(entry.amount) };
    const marked = Object.keys(entry.marks || {}).filter((day) => isYmd(day) && entry.marks[day] && entry.marks[day].paid === true).sort();
    const start = [entry.since, ...marked].filter(isYmd).sort()[0];
    if (!start || end < start) {
      const row = rows.get(rowOf(known(base.category)));
      if (start && !(row && row.cents > 0)) gaps.push({ ...base, kind: 'before', day: null, on: start });
      continue;
    }
    for (const day of marked) {
      const tick = counted.get(entry.id + '|' + day);
      if (tick && day >= from && day <= end && monthOf(tick.on) !== ym) gaps.push({ ...base, cents: tick.cents, kind: 'moved', day, on: tick.on });
    }
    for (const item of byHandStandingOf(state, entry, end)) {
      if (item.day < from || item.day >= today || item.row !== null || (item.tick && item.tick.paid)) continue;
      gaps.push({ ...base, kind: 'none', day: item.day, on: null });
    }
  }
  return gaps.sort((a, b) => ((a.day || '') < (b.day || '') ? -1 : (a.day || '') > (b.day || '') ? 1 : a.name < b.name ? -1 : 1));
}

const SUGGEST_DAYS = 90;
const SUGGEST_MIN = 14;
/**
 * What a category has cost a month lately, for the owner to take or change: its spending over the last 90 days, from its first
 * purchase in them. Null with fewer than 14 such days.
 * @returns {{ month: number, days: number }|null}
 */
export function usualOf(ledger, category) {
  const to = addDays(ledger.today, -1);
  let from = addDays(ledger.today, -SUGGEST_DAYS);
  // a month held here in part, of which another device holds more, would read low: the days begin after it
  for (const ym of ledger.elsewhere(from, to).short) from = addDays(endOfMonth(ym), 1);
  const rows = ledger.spendRows(from, to).filter((tx) => known(categoryOf(tx)) === category);
  if (!rows.length) return null;
  const days = diffDays(rows[0].day, to) + 1;
  const cents = sum(rows, signed);
  return days >= SUGGEST_MIN && cents > 0 ? { month: Math.round(cents / days * 365.25 / 12), days } : null;
}

/** That usual cost as an amount every so often, in whole dollars, in cents. */
export function usualEvery(month, every) {
  return Math.max(100, Math.round(month / (monthlyOf(1200, every) / 1200) / 100) * 100);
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
