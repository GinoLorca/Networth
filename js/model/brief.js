/**
 * The brief (ARCHITECTURE.md section 3.13): what the owner's financial helper outside the app needs to answer "can I
 * cover this?", as one small file per device. The figures are the app's own (ledger, book, flows, forecast, stocks); the
 * one thing worked out here is cash day by day for the next 30 days, which no screen shows. Pure: the record in, the file out.
 *
 *   brief/<device>.json  the format brief/2 (model/briefform.js has every field and the strict reader; the newer parts
 *                        are made in model/briefparts.js)
 *
 * What is in it: whole cents, dates and codes. What never is: a name of a bank, an account, a merchant, a payer, a stock
 * or a bill, an account id, a note, a single transaction. An account is its type and a letter (accountLetters), a bill its
 * category; a bill the owner named themselves is one of briefform.BY_HAND_KINDS, read from the name on the device.
 *
 * Cash day by day (`ahead`), from today through 30 days on:
 *  - it starts from the cash on hand (ledger.clock) and takes off `everyday` each day, then the day's bills;
 *  - `everyday` is what left the cash accounts in a day over the last 60 days, less what the dated bills already are
 *    (everydayOf), so a bill is never counted twice; null, and nothing is taken off, below 14 days on record;
 *  - each expected payday brings the smallest of the last 3 paychecks, after the day's bills: `low` is the day before
 *    that money, `end` the day with it. No other income is counted;
 *  - what is overdue leaves today (`now`), or on the next payday once it is in (`wait`; null when nothing is overdue).
 *
 * The file says how things stood when the game day began wherever a figure moves by the minute (4.5), so it is not
 * written again with each minute that passes.
 */

import { ACCOUNT_TYPES, CATEGORIES, defaultState, isGone } from './schema.js';
import { addDays, addMonths, addMonthsYm, diffDays, gameDayStartMs, isYmd, maxYmd, monthOf, startOfMonth } from './dates.js';
import { byHandStandingOf, earlyDays, runsByHand, upcoming } from './book.js';
import { payeeKey } from './byhand.js';
import { firstTransactionDay } from './cards.js';
import { inAndOut, leaks, repertoire, whereItWent } from './flows.js';
import { incomeLadder } from './forecast.js';
import { incomePayments } from './income.js';
import { investmentOf, isAside } from './stocks.js';
import { makeLedger } from './ledger.js';
import { BRIEF_AHEAD_DAYS, BRIEF_FORMAT, DUE_CODES, SYMBOL } from './briefform.js';
import { budgetOf, earnsOf, expensesOf, healthOf, nowOf, planOf, sourcesOf } from './briefparts.js';

const BURN_DAYS = 60;
const BURN_MIN_DAYS = 14;
const WINDOWS = [30, 90];
const PAYCHECKS = 3;
const DAY_MS = 86400000;
/** What the words of a bill's own name say it is; the first that fits. The name itself is never written. */
const NAMED = [
  [/\binsurance\b/i, 'insurance'],
  [/\bstudio\b/i, 'studio'],
  [/\b(rent|house|home|apartment|room|mortgage)\b/i, 'home'],
  [/\b(phone|mobile|internet|wi-?fi)\b/i, 'phone'],
  [/\bloan\b/i, 'loan'],
];

const isObject = (x) => x !== null && typeof x === 'object';
const listOf = (x) => (Array.isArray(x) ? x.filter(isObject) : []);
const whole = (n) => (Number.isFinite(n) ? Math.round(n) || 0 : 0);
const orNull = (n) => (Number.isFinite(n) ? Math.round(n) || 0 : null);
const isoOf = (ms) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null);
const dayOrNull = (day) => (isYmd(day) ? day : null);
const sumOf = (rows, pick) => rows.reduce((n, row) => n + pick(row), 0);
const groupOf = (account) => (account && Object.hasOwn(ACCOUNT_TYPES, account.type) ? ACCOUNT_TYPES[account.type].group : null);
const dueDayOf = (account) => (Number.isInteger(account.dueDay) && account.dueDay >= 1 && account.dueDay <= 31 ? account.dueDay : null);
const above = (n) => (Number.isFinite(n) && n > 0 ? Math.round(n) : null);

/**
 * A letter for each account, the same on every device and whatever accounts come or go: read from a one-way fingerprint
 * of the bank link's own id (or of the entry's, for one typed in, which travels). Two of a type that fall on one letter
 * take the next free one, in the order of their fingerprints.
 * @returns {Map<string, string>} account id -> letter
 */
export function accountLetters(accounts) {
  const letters = new Map();
  const used = new Set();
  const keyed = accounts.map((account) => ({ account, key: payeeKey(String(account.ext && account.ext.id ? account.ext.id : account.id)) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const { account, key } of keyed) {
    let n = Number(BigInt('0x' + (key.slice(1) || '0')) % 26n);
    for (let i = 0; i < 25 && used.has(account.type + n); i++) n = (n + 1) % 26;
    used.add(account.type + n);
    letters.set(account.id, String.fromCharCode(65 + n));
  }
  return letters;
}

/** What a bill the owner keeps by hand is, from the words of its name. */
export function kindOfName(name) {
  const found = NAMED.find(([words]) => words.test(typeof name === 'string' ? name : ''));
  return found ? found[1] : 'by_hand';
}

/**
 * The device's brief file.
 * @param {object} state
 * @param {number} nowMs
 * @param {string} device  the device's own id (wrap.js deviceId)
 */
export function exportBrief(state, nowMs, device) {
  const ledger = makeLedger(state, nowMs);
  const today = ledger.today;
  const settings = isObject(state.settings) ? state.settings : {};
  const rollover = Number.isFinite(settings.rolloverHour) && settings.rolloverHour >= 0 && settings.rolloverHour < 24 ? settings.rolloverHour : 0;
  const clock = ledger.clock();
  const at = gameDayStartMs(today, rollover);
  const opening = makeLedger(state, at);
  const start = opening.position();
  const live = !!(start.smoothing || start.provisional > 0 || start.provisionalIn > 0);
  const daySeconds = Math.max(1, (gameDayStartMs(addDays(today, 1), rollover) - at) / 1000);

  // the accounts that count, things slow to sell aside: those are one total
  const counted = listOf(state.accounts).filter((a) => !a.hidden && !isGone(a) && !isAside(a) && groupOf(a) !== null);
  const things = counted.filter((a) => groupOf(a) === 'asset' && a.type !== 'investment');
  const kept = counted.filter((a) => !things.includes(a));
  const letters = accountLetters(kept);
  const placeOf = new Map(kept.map((a, i) => [a.id, i]));
  const place = (id) => (id != null && placeOf.has(id) ? placeOf.get(id) : null);
  const valueOf = (a) => whole(ledger.accountValueOn(a.id, today));

  const pay = payOf(state, ledger, clock);
  const due = dueOf(state, ledger, clock, kept, place);
  const everyday = everydayOf(state, today, kept, due);
  const paths = aheadOf({ today, cash: whole(clock.cash), everyday: everyday.cents, due: due.dated, pay });
  const worthDay = whole(live ? start.live : start.bank);
  const parts = {
    cash: whole(start.cash), investments: whole(start.investments), things: whole(start.slowAssets), cards: whole(start.cards), loans: whole(start.loans),
    pay: whole(start.receivable), bills: whole(-start.payable), pencil: whole(start.provisionalIn - start.provisional),
  };
  // rounding stays in the pay earned, so the parts always add up to the figure
  parts.pay += worthDay - Object.values(parts).reduce((n, v) => n + v, 0);
  if (!live) { parts.cash += parts.pay; parts.pay = 0; }

  return {
    format: BRIEF_FORMAT,
    device,
    writtenAt: isoOf(nowMs),
    dataAt: isoOf(ledger.position().feedAt ?? ledger.position().dataAt),
    day: today,
    worth: { cents: worthDay, perDay: whole(live ? start.rate * daySeconds : 0), live, parts },
    things: {
      count: things.length,
      cents: sumOf(things, valueOf),
      quick: sumOf(things, (a) => (Number.isFinite(a.quickSale) ? Math.round(valueOf(a) * a.quickSale) : 0)),
      unrated: things.filter((a) => !Number.isFinite(a.quickSale)).length,
    },
    accounts: kept.map((a) => {
      const cash = groupOf(a) === 'cash';
      const loan = isObject(a.loan) ? a.loan : null;
      return {
        kind: a.type, letter: letters.get(a.id), cents: valueOf(a),
        available: cash && a.source === 'bank' ? orNull(a.available) : null,
        pending: pendingOf(state, a, settings),
        asOf: isoOf(a.asOf), basis: ['bank', 'statement', 'estimate'].includes(a.basis) ? a.basis : 'estimate', reserve: cash && a.reserve === true,
        apr: Number.isFinite(a.apr) && a.apr >= 0 ? a.apr : null, limit: above(a.limit),
        payment: above(groupOf(a) === 'card' ? a.minPayment : loan ? loan.payment : null), dueDay: cash || a.type === 'investment' ? null : dueDayOf(a),
      };
    }),
    due: due.dated,
    undated: due.undated,
    pay,
    cash: {
      cents: whole(clock.cash),
      lastsTo: Number.isInteger(clock.runwayDays) && clock.runwayDays >= 0 ? addDays(today, Math.min(clock.runwayDays, 3650)) : null,
      trouble: !!clock.trouble, usual: above(clock.burn), everyday: everyday.cents, over: everyday.over,
    },
    ahead: paths,
    flows: WINDOWS.map((days) => flowOf(state, nowMs, days, ledger, kept)),
    changes: WINDOWS.map((days) => changeOf(state, days, ledger, worthDay)).filter(Boolean),
    subs: subsOf(state, nowMs, ledger),
    invest: kept.filter((a) => a.type === 'investment').map((a) => investOf(a, valueOf(a), today, place)),
    income: incomeOf(state, nowMs, ledger, rollover),
    goals: goalsOf(state),
    // brief/2 (briefparts.js)
    expenses: expensesOf(state, nowMs, ledger, billCodes(state)),
    earns: earnsOf(state, counted, valueOf),
    now: nowOf(opening, counted),
    health: healthOf(state, at, opening),
    budget: budgetOf(state, ledger),
    plan: planOf(state, nowMs, ledger),
    sources: sourcesOf(state, nowMs, ledger),
  };
}

/** Pending bank rows in the balance of an account, signed: money that has not posted. */
function pendingOf(state, account, settings) {
  if (settings.countPending === false) return 0;
  return whole(sumOf(listOf(state.txs).filter((tx) => tx.accountId === account.id && tx.pending && tx.source === 'bank' && tx.kind !== 'decline'),
    (tx) => (tx.flow === 'in' ? tx.amount : -tx.amount)));
}

/* --------------------------------------------------------------------------------------------- pay */

/** The next paydays inside the 30 days, and what the last paychecks came to (the main pay stream's own paydays). */
function payOf(state, ledger, clock) {
  const none = { next: null, days: [], awaited: null, low: null, high: null, seen: 0 };
  if (!isYmd(clock.nextPayday)) return none;
  const until = addDays(ledger.today, BRIEF_AHEAD_DAYS);
  const id = ledger.payMain();
  const stream = listOf(state.streams).find((s) => s.id === id);
  const read = ledger.paydays().get(id);
  const ids = read ? read.paydays : null;
  const has = (txId) => (ids instanceof Set || ids instanceof Map ? ids.has(txId) : Array.isArray(ids) && ids.includes(txId));
  const checks = listOf(state.txs).filter((tx) => tx.streamId === id && tx.kind === 'income' && tx.source !== 'manual' && isYmd(tx.day) && has(tx.id))
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0)).slice(-PAYCHECKS).map((tx) => Math.round(tx.amount));
  const usual = stream ? above(stream.amount) : null;
  return {
    next: clock.nextPayday,
    days: [clock.nextPayday, ...(Array.isArray(clock.laterPaydays) ? clock.laterPaydays : [])].filter((day) => isYmd(day) && day <= until),
    awaited: dayOrNull(clock.payAwaited),
    low: checks.length ? Math.min(...checks) : usual,
    high: checks.length ? Math.max(...checks) : usual,
    seen: checks.length,
  };
}

/* --------------------------------------------------------------------------------------------- due */

/**
 * What draws on cash from today through 30 days on, everything overdue included: the Book's bills (not one charged to a
 * card: the card's own payment is what leaves cash), the owner's own payments, card minimums and loan payments with a due
 * day. `undated`: a card or a debt that is owed and has no due day, or no amount, on record; it is in no projection.
 */
function dueOf(state, ledger, clock, kept, place) {
  const today = ledger.today;
  const until = addDays(today, BRIEF_AHEAD_DAYS);
  const entries = new Map(listOf(state.recurring).map((rec) => [rec.id, rec]));
  const byId = new Map(listOf(state.accounts).map((a) => [a.id, a]));
  const fromCash = (id) => id == null || !byId.has(id) || (groupOf(byId.get(id)) === 'cash' && !byId.get(id).hidden);
  const last = lastPosted(state);
  const dated = [];
  const inBook = new Set();
  const add = (rec, row, overdue) => {
    const pays = rec && rec.toAccountId != null ? byId.get(rec.toAccountId) : null;
    if (rec && rec.toAccountId != null) inBook.add(rec.toAccountId);
    dated.push({ day: row.day, what: codeOf(rec, pays), cents: Math.max(0, whole(row.amount)), from: place(rec ? rec.accountId : null), to: place(rec ? rec.toAccountId : null), overdue, varies: !!(rec && rec.variable) });
  };
  for (const item of clock.due) if (item.overdue && entries.has(item.id)) add(entries.get(item.id), item, true);
  for (const row of upcoming(state, today, BRIEF_AHEAD_DAYS + 1)) {
    const rec = entries.get(row.id);
    if (!fromCash(row.accountId)) continue;
    // paid a few days early: the clock's own test (ledger isCharged)
    if (!(rec && rec.byHand) && last.has(row.id) && last.get(row.id) >= addDays(row.day, -earlyDays(rec))) continue;
    add(rec, row, false);
  }
  const undated = [];
  for (const a of kept) {
    const group = groupOf(a);
    if ((group !== 'card' && group !== 'debt') || inBook.has(a.id)) continue;
    const owes = -whole(ledger.accountValueOn(a.id, today));
    if (owes <= 0) continue;
    const amount = above(group === 'card' ? a.minPayment : isObject(a.loan) ? a.loan.payment : null);
    const dueDay = dueDayOf(a);
    if (amount === null || dueDay === null) { undated.push({ account: place(a.id), cents: amount === null ? null : Math.min(amount, owes) }); continue; }
    for (let ym = monthOf(today); ym <= monthOf(until); ym = addMonthsYm(ym, 1)) {
      const day = addMonths(startOfMonth(ym), 0, dueDay);
      if (day < today || day > until) continue;
      dated.push({ day, what: group === 'card' ? 'card_minimum' : 'loan_payment', cents: Math.min(amount, owes), from: null, to: place(a.id), overdue: false, varies: false });
    }
  }
  dated.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : b.cents - a.cents || (a.what < b.what ? -1 : 1)));
  return { dated: dated.slice(0, 200), undated, inBook };
}

/** What a line of the Book is, as a code: from the name for one kept by hand, else what it pays, else its category. */
function codeOf(rec, pays) {
  if (rec && rec.byHand === true) return kindOfName(rec.name);
  if (groupOf(pays) === 'card') return 'card_payment';
  if (groupOf(pays) === 'debt') return 'loan_payment';
  return rec && DUE_CODES.has(rec.category) ? rec.category : 'other';
}

/** The same code, asked by a line's id (briefparts.expensesOf). */
function billCodes(state) {
  const lines = new Map(listOf(state.recurring).map((rec) => [rec.id, rec]));
  const accounts = new Map(listOf(state.accounts).map((a) => [a.id, a]));
  return (id) => { const rec = lines.get(id); return codeOf(rec, rec && rec.toAccountId != null ? accounts.get(rec.toAccountId) : null); };
}

/** The day of the latest money out linked to each Book entry. */
function lastPosted(state) {
  const last = new Map();
  for (const tx of listOf(state.txs)) {
    if (tx.recurringId == null || tx.kind === 'decline' || tx.flow === 'in' || tx.matchId || !isYmd(tx.day)) continue;
    if (!last.has(tx.recurringId) || last.get(tx.recurringId) < tx.day) last.set(tx.recurringId, tx.day);
  }
  return last;
}

/* ---------------------------------------------------------------------------------- cash day by day */

/**
 * What leaves the cash accounts on an ordinary day: everything that left them over the last 60 days (purchases, fees,
 * card and loan payments, money sent to someone) less refunds, without what the dated list already holds: the charges of
 * a Book line, payments to a card or a loan with a dated payment, and each payment the owner ticked as sent that no bank
 * row was matched to (its row is among the purchases, unnamed). Moves between the owner's own accounts never count.
 * @returns {{ cents: number|null, over: number }}  `over` the days it is read over
 */
function everydayOf(state, today, kept, due) {
  const cash = new Set(kept.filter((a) => groupOf(a) === 'cash').map((a) => a.id));
  const settings = isObject(state.settings) ? state.settings : {};
  const txs = listOf(state.txs);
  const byId = new Map(txs.map((tx) => [tx.id, tx]));
  const rows = txs.filter((tx) => tx.source !== 'manual' && cash.has(tx.accountId) && tx.kind !== 'decline' && isYmd(tx.day) && !(tx.pending && settings.countPending === false));
  const first = rows.reduce((day, tx) => (day === null || tx.day < day ? tx.day : day), null);
  const yesterday = addDays(today, -1);
  if (first === null || first > yesterday) return { cents: null, over: 0 };
  const from = maxYmd(first, addDays(today, -BURN_DAYS));
  const over = diffDays(from, yesterday) + 1;
  if (over < BURN_MIN_DAYS) return { cents: null, over };
  const running = new Set(listOf(state.recurring).filter((rec) => rec.active && !(rec.byHand === true && !runsByHand(rec))).map((rec) => rec.id));
  const scheduled = new Set([...due.inBook, ...kept.filter((a, i) => due.dated.some((d) => d.to === i)).map((a) => a.id)]);
  let total = 0;
  for (const tx of rows) {
    if (tx.day < from || tx.day > yesterday) continue;
    if (tx.flow === 'in') {
      if (tx.kind === 'refund') total -= Math.round(tx.amount);
      continue;
    }
    if (tx.recurringId != null && running.has(tx.recurringId)) continue;
    const other = tx.pairId != null ? byId.get(tx.pairId) : null;
    if (tx.kind === 'transfer' && other) continue;
    if (tx.kind === 'payment' && other && scheduled.has(other.accountId)) continue;
    total += Math.round(tx.amount);
  }
  for (const rec of listOf(state.recurring)) {
    if (!runsByHand(rec)) continue;
    for (const item of byHandStandingOf(state, rec, yesterday)) if (item.day >= from && item.row === null && item.tick && item.tick.paid) total -= Math.round(rec.amount);
  }
  return { cents: Math.max(0, Math.round(total / over)), over };
}

/** Cash on each day from today through 30 days on: `low` before the day's pay, `end` with it. */
function aheadOf({ today, cash, everyday, due, pay }) {
  const late = sumOf(due.filter((d) => d.overdue), (d) => d.cents);
  const billsOn = new Map();
  for (const d of due) if (!d.overdue) billsOn.set(d.day, (billsOn.get(d.day) || 0) + d.cents);
  const walk = (waits) => {
    const path = [];
    let left = cash;
    let owed = late;
    for (let i = 0; i <= BRIEF_AHEAD_DAYS; i++) {
      const day = addDays(today, i);
      left -= (everyday || 0) + (billsOn.get(day) || 0);
      if (!waits && owed) { left -= owed; owed = 0; }
      const low = left;
      if (pay.days.includes(day)) {
        left += pay.low || 0;
        if (owed) { left -= owed; owed = 0; }
      }
      path.push({ low, end: left });
    }
    return path;
  };
  return { now: walk(false), wait: late > 0 && pay.days.length ? walk(true) : null };
}

/* -------------------------------------------------------------------------------- money in and out */

/** One period: what came in and went out as In and out counts it (flows.inAndOut), where it went, and what cash did. */
function flowOf(state, nowMs, days, ledger, kept) {
  const both = inAndOut(state, nowMs, days, { ledger });
  const w = both.window;
  const where = whereItWent(state, nowMs, days, { ledger });
  const fees = leaks(state, nowMs, days, { ledger }).fees;
  const cash = kept.filter((a) => groupOf(a) === 'cash');
  const inCash = new Set(cash.map((a) => a.id));
  const settings = isObject(state.settings) ? state.settings : {};
  const ids = new Set(listOf(state.txs).map((tx) => tx.id));
  const total = { paid: 0, sent: 0, moved: 0 };
  for (const tx of listOf(state.txs)) {
    if (tx.source === 'manual' || tx.flow !== 'out' || !inCash.has(tx.accountId) || !isYmd(tx.day) || tx.day < w.from || tx.day > w.to) continue;
    if (tx.pending && settings.countPending === false) continue;
    if (tx.kind === 'payment') total.paid += Math.round(tx.amount);
    else if (tx.kind === 'transfer') total[tx.pairId != null && ids.has(tx.pairId) ? 'moved' : 'sent'] += Math.round(tx.amount);
  }
  const eve = addDays(w.from, -1);
  const known = w.firstDay !== null && w.firstDay <= eve;
  return {
    days, from: w.from, to: w.to, covered: w.covered,
    in: whole(both.in.cents), out: whole(both.out.cents), inBefore: orNull(both.in.before), outBefore: orNull(both.out.before),
    unposted: !!(both.in.est || both.out.est),
    cash: known ? sumOf(cash, (a) => whole(ledger.accountValueOn(a.id, ledger.today)) - whole(ledger.accountValueOn(a.id, eve))) : null,
    ...total, fees: fees ? Math.max(0, whole(fees.cents)) : 0,
    where: where.groups.flatMap((g) => g.rows).filter((row) => Object.hasOwn(CATEGORIES, row.category) && (row.amount !== 0 || row.before))
      .map((row) => ({ category: row.category, cents: whole(row.amount), before: orNull(row.before) })).sort((a, b) => b.cents - a.cents || (a.category < b.category ? -1 : 1)),
  };
}

/**
 * What changed net worth from the start of a period to today's figure; null when the record begins later than 14 days ago.
 * An account that left with its bank link counts for nothing here on any day, so its going is no change (ledger.departed;
 * one whose balance moved on to an account that counts stays as the ledger has it).
 */
function changeOf(state, days, ledger, worthDay) {
  const first = firstTransactionDay(state);
  if (first === null) return null;
  const from = maxYmd(addDays(ledger.today, -days), addDays(first, 1));
  const yesterday = addDays(ledger.today, -1);
  if (from > yesterday || diffDays(from, yesterday) + 1 < BURN_MIN_DAYS) return null;
  const rows = ledger.closes(from, yesterday);
  if (!rows.length) return null;
  const add = (key) => whole(sumOf(rows, (row) => row[key]));
  const end = whole(rows[rows.length - 1].smooth);
  const out = { days: rows.length, from, earned: add('earned'), bills: -add('bills') || 0, spent: -add('spent') || 0, other: 0, reval: add('reval'), market: add('market'), today: worthDay - end };
  let start = whole(rows[0].smooth - rows[0].result - rows[0].reval - rows[0].market);
  for (const one of ledger.departed()) {
    if (one.moved || one.last < addDays(from, -1)) continue;
    const value = whole(one.value);
    start -= value;
    if (one.last < yesterday) out.reval += value;
    else out.today += value;
  }
  // the rest, rounding included, so the lines always add up
  out.other = end - start - (out.earned + out.bills + out.spent + out.reval + out.market);
  return { days: out.days, from, start, end: worthDay, earned: out.earned, bills: out.bills, spent: out.spent, other: out.other, reval: out.reval, market: out.market, today: out.today };
}

function subsOf(state, nowMs, ledger) {
  const subs = repertoire(state, nowMs, { ledger });
  return { count: subs.list.length + subs.added.length, perMonth: Math.max(0, whole(subs.perMonth)) };
}

/* ------------------------------------------------------------------------------ investments, income, goals */

function investOf(account, value, today, place) {
  const inv = investmentOf(account, value, today);
  const marks = isObject(account.stocks) && Array.isArray(account.stocks.marks) ? account.stocks.marks : [];
  const last = marks[marks.length - 1];
  return {
    account: place(account.id), typed: inv.kind === 'typed',
    cash: orNull(inv.cash), cost: orNull(inv.cost), gain: orNull(inv.gain),
    added: last ? whole(last.added - marks[0].added) : null, since: marks.length ? marks[0].day : null,
    holdings: inv.holdings.slice(0, 100).map((h) => ({
      symbol: typeof h.symbol === 'string' && SYMBOL.test(h.symbol) ? h.symbol : null,
      shares: Number.isFinite(h.shares) ? h.shares : null, cents: whole(h.value), cost: orNull(h.cost),
    })),
  };
}

/** Money received, never a forecast: this year, and over the days the record covers up to a year (forecast.incomeLadder). */
function incomeOf(state, nowMs, ledger, rollover) {
  const ladder = incomeLadder(state, nowMs, { ledger });
  const today = ledger.today;
  const from = ladder.days > 0 ? addDays(today, 1 - ladder.days) : null;
  const yearFrom = from === null ? null : maxYmd(from, today.slice(0, 4) + '-01-01');
  // payments the owner's other apps say were paid, but the ones the owner said never came
  const since = addDays(today, -364);
  const reported = incomePayments(state, rollover).filter((p) => p.how !== 'gone' && isYmd(p.day) && p.day >= since && p.day <= today);
  return {
    year: Number(today.slice(0, 4)), yearFrom, yearCents: yearFrom === null ? 0 : whole(ledger.moneyIn(yearFrom, today).total),
    from, days: ladder.days, cents: whole(ladder.received), steady: whole(ladder.salary), cash: whole(ladder.cash),
    reported: { count: reported.length, cents: whole(sumOf(reported, (p) => p.cents)), from: reported.reduce((day, p) => (day === null || p.day < day ? p.day : day), null) },
  };
}

/** The owner's goals. A reserve target still at the app's own starting figure is not one the owner chose: null. */
function goalsOf(state) {
  const goals = isObject(state.goals) ? state.goals : {};
  const built = defaultState(DAY_MS).goals;
  const target = isObject(goals.reserve) ? above(goals.reserve.target) : null;
  const income = isObject(goals.income) ? goals.income : {};
  const ladder = Array.isArray(income.ladder) ? [...new Set(income.ladder.map(above).filter((n) => n !== null))].sort((a, b) => a - b).slice(0, 12) : [];
  return { reserve: target === built.reserve.target ? null : target, ladder, by: dayOrNull(income.by) };
}
