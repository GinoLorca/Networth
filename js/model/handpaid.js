/**
 * The payments the owner sends themselves, as spending: which category each is, and that each one counts once.
 *
 *   paidByHand(state, today, rollover)   how the ledger's spending reads them
 *
 * - The bank's own row, once the app has matched it (byhand.claimByHand), is the payment: it counts at what the bank charged,
 *   on the bank's day, in the payment's category, also when it left as a transfer to someone. The tick then counts nothing.
 * - A payment ticked with no such row counts on the day it was ticked, at its amount, as an estimate. Until the owner says how
 *   it was paid it stands on its own; when what the bank already shows could be that payment (a row of the same amount or of
 *   the same category near its day, or enough cash taken out before it), it is among the `asks`, so nothing is guessed.
 * - "With cash taken out": the payment takes its amount out of the withdrawals before it, nearest first, so the money counts
 *   once, as what it paid. "This row": the bank's row is the payment. "Paid another way": it stands on its own.
 * - "Cash" and "paid another way" hold for the later ticks of that payment too, until the owner says otherwise.
 *
 * It moves no balance: net worth and the clock read the ledger's own rules (indexTicks), not this.
 * Pure: no clock, no DOM, no storage. Imports nothing of the ledger, which imports it.
 */

import { ACCOUNT_TYPES, CATEGORIES, klassOf } from './schema.js';
import { addDays, diffDays, gameDay, isYmd } from './dates.js';
import { byHandStandingOf } from './book.js';
import { accountKeys, rowWhere } from './corrections.js';
import { billSaid, paidSaid } from './spending.js';

/** How far from a payment's day a bank row may be and still be asked about, and how far back cash is looked for. */
const REACH_DAYS = 16;
const ASKED_ROWS = 3;
const CASH = 'cash_withdrawal';

/** What the words of a payment's own name say it is; the first that fits. */
const NAMED = [
  [/\binsurance\b/i, 'insurance'],
  [/\bstudio\b/i, 'studio'],
  [/\b(rent|house|home|apartment|flat|room|mortgage)\b/i, 'home'],
  [/\b(phone|mobile|internet|wi-?fi)\b/i, 'phone'],
  [/\bloan\b/i, 'loan'],
  [/\b(electric|electricity|gas bill|heating|water bill|utilities)\b/i, 'utilities'],
];
const CATEGORY_OF = { insurance: 'insurance', studio: 'housing', home: 'housing', phone: 'phone_internet', loan: 'debt_service', utilities: 'utilities', by_hand: 'other' };

export function kindOfName(name) {
  const found = NAMED.find(([words]) => words.test(typeof name === 'string' ? name : ''));
  return found ? found[1] : 'by_hand';
}

/** The category of a payment the owner sends: the one they chose, else what its name says, else none yet. */
export function billCategory(state, entry) {
  return billSaid(state, entry.id) || CATEGORY_OF[kindOfName(entry.name)];
}

const isObject = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const listOf = (x) => (Array.isArray(x) ? x.filter(isObject) : []);
const byDay = (a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.id < b.id ? -1 : 1);

/**
 * @param {object} state
 * @param {string} today      the game day
 * @param {number} rollover   the hour the game day begins
 * @param {{ id: string, day: string }|null} [again]   a tick to read as if nobody had said how it was paid, to ask it again
 * @param {{ settled: Set<string>, cash: Map<string, number> }} [away]   what another device's rows paid already ('<payment>|<day>'),
 *   for the months whose count is that device's (months.js elect): such a payment is in that count, and no tick counts beside it
 * @returns {{
 *   as: Map<string, { category: string, entry: object }>,   bank rows that are a payment: row id -> the payment
 *   cut: Map<string, number>,                               cents of a withdrawal that paid payments: row id -> cents
 *   rows: object[],                                         the payments only the tick shows, as spending, by day
 *   ticks: { id: string, name: string, category: string, day: string, on: string, cents: number, how: string|null, txId: string|null }[],
 *   asks: { id: string, name: string, category: string, day: string, on: string, cents: number, cash: boolean, rows: { tx: object, key: string }[] }[],
 *   by: Map<string, string>,                                each payment a bank row paid, ticked or not: '<payment>|<day>' -> row id
 *   cuts: { key: string, id: string, cents: number }[] }}   what a withdrawal (its row id) paid of a payment
 *   `day` is the day a payment is due, `on` the day it counts; `how` as in spending.js, or carried over from an earlier tick
 *   of the payment.
 */
export function paidByHand(state, today, rollover, again, away) {
  const out = { as: new Map(), cut: new Map(), rows: [], ticks: [], asks: [], by: new Map(), cuts: [] };
  const entries = listOf(state.recurring).filter((one) => one.byHand === true && typeof one.id === 'string' && Number.isFinite(one.amount))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
  if (!entries.length) return out;
  const settings = isObject(state.settings) ? state.settings : {};
  const countPending = settings.countPending === undefined ? true : !!settings.countPending;
  const groups = new Map(listOf(state.accounts).filter((a) => !a.hidden && Object.hasOwn(ACCOUNT_TYPES, a.type)).map((a) => [a.id, ACCOUNT_TYPES[a.type].group]));
  const bank = listOf(state.txs).filter((tx) => tx.source !== 'manual' && tx.flow === 'out' && tx.kind !== 'decline' && !tx.matchId && tx.pairId == null
    && isYmd(tx.day) && tx.day <= today && tx.amount > 0 && (countPending || !tx.pending) && (groups.get(tx.accountId) === 'cash' || groups.get(tx.accountId) === 'card'));
  const locked = (tx) => Array.isArray(tx.locks) && tx.locks.includes('category');
  const ids = new Set(entries.map((one) => one.id));

  // the bank's rows the app matched to a payment by itself
  const claimed = new Map();
  for (const tx of bank) {
    if (!ids.has(tx.recurringId)) continue;
    if (!claimed.has(tx.recurringId)) claimed.set(tx.recurringId, []);
    claimed.get(tx.recurringId).push(tx);
  }
  for (const entry of entries) {
    const category = billCategory(state, entry);
    for (const tx of claimed.get(entry.id) || []) out.as.set(tx.id, { category: locked(tx) && Object.hasOwn(CATEGORIES, tx.category) ? tx.category : category, entry });
  }

  // the ticks no such row answers, oldest first
  const ticks = [];
  for (const entry of entries) {
    const days = Object.keys(isObject(entry.marks) ? entry.marks : {}).filter((day) => isYmd(day) && isObject(entry.marks[day]) && entry.marks[day].paid === true && Number.isFinite(entry.marks[day].at));
    if (claimed.has(entry.id)) for (const item of byHandStandingOf(state, entry, today, countPending)) if (item.row !== null) out.by.set(entry.id + '|' + item.day, item.row.id);
    if (!days.length) continue;
    const last = days.reduce((a, b) => (a > b ? a : b), today);
    const standing = new Map(byHandStandingOf(state, entry, last, countPending).map((item) => [item.day, item]));
    const used = new Set([...standing.values()].filter((item) => item.row !== null).map((item) => item.row.id));
    const spare = (claimed.get(entry.id) || []).filter((tx) => !used.has(tx.id));
    let carried = null;
    for (const day of days.sort()) {
      const item = standing.get(day);
      const key = entry.id + '|' + day;
      if (item && item.row !== null) { out.by.set(key, item.row.id); continue; }
      if (!item) {
        // from before the payment's terms last changed: a row of it near that day is that payment
        const near = spare.findIndex((tx) => Math.abs(diffDays(tx.day, day)) <= REACH_DAYS);
        if (near >= 0) { out.by.set(key, spare.splice(near, 1)[0].id); continue; }
      }
      const on = gameDay(entry.marks[day].at, rollover);
      const said = paidSaid(state, entry.id, day);
      const how = again && again.id === entry.id && again.day === day ? null : said.how || carried;
      if (said.how === 'cash' || said.how === 'own') carried = said.how;
      if (away && away.settled.has(key)) continue;
      ticks.push({ id: entry.id, entry, name: entry.name, category: billCategory(state, entry), day, on: on > today ? today : on, cents: Math.round(said.cents === null ? entry.amount : said.cents), how, txId: null });
    }
  }
  if (!ticks.length) return out;
  ticks.sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : a.day < b.day ? -1 : a.day > b.day ? 1 : a.id < b.id ? -1 : 1));

  const accounts = accountKeys(state);
  // the row the owner pointed at is the payment
  if (ticks.some((one) => one.how !== null && one.how !== 'cash' && one.how !== 'own')) {
    const found = new Map();
    for (const tx of bank) {
      const where = rowWhere(tx, accounts);
      if (!where) continue;
      found.set(where.key, tx);
      if (where.fp && !found.has(where.fp)) found.set(where.fp, tx);
    }
    for (const one of ticks) {
      if (one.how === null || one.how === 'cash' || one.how === 'own') continue;
      const tx = found.get(one.how);
      if (!tx || out.as.has(tx.id)) continue; // not on this device yet, or another payment's: the tick stands on its own
      out.as.set(tx.id, { category: one.category, entry: one.entry });
      out.by.set(one.id + '|' + one.day, tx.id);
      Object.assign(one, { txId: tx.id, on: tx.day, cents: Math.round(tx.amount) });
    }
  }

  // cash taken out pays what the owner said it paid
  const withdrawals = bank.filter((tx) => tx.category === CASH && tx.kind === 'spend' && !out.as.has(tx.id)).sort(byDay);
  const leftOf = (tx) => Math.round(tx.amount) - (out.cut.get(tx.id) || 0);
  const cashFor = (one) => {
    const from = addDays(one.day < one.on ? one.day : one.on, -REACH_DAYS);
    return withdrawals.filter((tx) => tx.day >= from && tx.day <= one.on && leftOf(tx) > 0).reverse();
  };
  for (const one of ticks) {
    if (one.how !== 'cash') continue;
    let owed = one.cents - ((away && away.cash.get(one.id + '|' + one.day)) || 0);
    for (const tx of owed > 0 ? cashFor(one) : []) {
      const part = Math.min(owed, leftOf(tx));
      out.cut.set(tx.id, (out.cut.get(tx.id) || 0) + part);
      out.cuts.push({ key: one.id + '|' + one.day, id: tx.id, cents: part });
      owed -= part;
      if (!owed) break;
    }
  }

  for (const one of ticks) {
    if (one.txId === null) {
      out.rows.push({
        id: 'paid:' + one.id + '|' + one.day, source: 'manual', hand: true, day: one.on, at: null, amount: one.cents, flow: 'out', kind: 'spend', category: one.category,
        klass: 'book', purpose: 'personal', merchant: one.name, mkey: 'hand:' + one.id, desc: '', accountId: null, recurringId: one.id, pending: false, locks: [], review: false, due: one.day,
      });
      if (one.how === null) {
        const could = bank.filter((tx) => couldBe(one, tx, out, locked)).sort((a, b) => Math.abs(diffDays(a.day, one.day)) - Math.abs(diffDays(b.day, one.day)) || byDay(a, b))
          .map((tx) => ({ tx, key: (rowWhere(tx, accounts) || {}).key })).filter((row) => row.key).slice(0, ASKED_ROWS);
        const cash = cashFor(one).reduce((n, tx) => n + leftOf(tx), 0) >= one.cents;
        if (could.length || cash) out.asks.push({ id: one.id, name: one.name, category: one.category, day: one.day, on: one.on, cents: one.cents, cash, rows: could });
      }
    }
    const { entry, ...plain } = one;
    out.ticks.push(plain);
  }
  out.rows.sort(byDay);
  return out;
}

/** Whether a bank row could be a payment ticked with none: near its day, and of the same amount or of the same bill's category. */
function couldBe(one, tx, out, locked) {
  if (out.as.has(tx.id)) return false;
  if (Math.abs(diffDays(tx.day, one.day)) > REACH_DAYS && !(tx.day >= addDays(one.on, -7) && tx.day <= one.on)) return false;
  const alike = tx.category === one.category && one.category !== 'other';
  if (tx.recurringId != null && !alike) return false;
  if (alike && klassOf(one.category) === 'book') return true;
  if (Math.round(tx.amount) !== one.cents) return false;
  return alike || (!locked(tx) && ['other', 'transfer', 'card_payment'].includes(tx.category));
}

