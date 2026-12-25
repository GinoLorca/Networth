/**
 * Everything Networth works out for itself from the bank feed: the Book (recurring bills),
 * income streams, the habit baseline, sweeps.
 * See ARCHITECTURE.md sections 3.2 (step 5), 4.7, 4.8 and 6.
 * Pure (mutates only the state it is given). Imports: schema, dates, money, classify, book, ledger, payrule (the cadence fit
 * and the payday rule, which pay streams are read by).
 */

import { ACCOUNT_TYPES, CADENCES, CATEGORIES, PURPOSES, klassOf, makeRecurring, makeStream } from './schema.js';
import { addDays, addMonths, diffDays, eachDay, gameDayStartMs, isYmd, maxYmd, weekStart } from './dates.js';
import { roundCents } from './money.js';
import { reclassify } from './classify.js';
import { makeLedger, todayOf } from './ledger.js';
import { runsByHand } from './book.js';
import { claimByHand, payeeKey, unpaidByPayee } from './byhand.js';
import { incomeClaimedRows, rebuildIncome } from './income.js';
import { applyCorrections } from './corrections.js';
import { applyFlows, domGap, domOf, floorOf, isNotPay, letEarlyBack, notPayKeys } from './flowsection.js';
import { FIT_OCCURRENCES, FIT_SHARE, MAX_TEXT, PAYROLL_WORDS, fitCadence, readStream } from './payrule.js';

/*
 * How the specification is read where it leaves a choice (each is implemented where it is named):
 *  - A charge is money out as a spend, or as a payment from a cash account (a loan payment, a standing
 *    card payment). Transfers, game-class stops and rows already recorded as sweeps are never charges.
 *  - Intervals "fit" a cadence when at least three in four of the newest twelve fall in its window, so
 *    one skipped or late charge does not end an entry. Where two cadences fit (every two weeks, twice
 *    a month) the one nearest the usual interval wins.
 *  - An amount is steady when it holds its level within 10% (or $2), allowing a price change now and
 *    then; otherwise the bill is variable when at least three in four of its amounts are within 35% of
 *    the one before, so a utility that swings with the seasons stays one bill. A variable bill must be
 *    monthly or slower: a weekly charge whose amount moves is shopping, not a bill.
 *  - When the charges of one merchant on one account fit no cadence together they are split by amount,
 *    so two subscriptions billed under one name are two entries. A series found that way needs three
 *    charges at a steady amount and a cadence of a month or less: among a merchant's other charges, a
 *    few like amounts some months apart are as likely a coincidence as a renewal.
 *  - An entry that exists keeps the charges near its amount even when the pattern is momentarily lost;
 *    an entry the owner dismissed takes none and blocks a new one.
 *  - A pattern that had already ended when it was first seen becomes an inactive entry and is not
 *    reported as added; an entry whose charges resume is reported as added again.
 */

/* --------------------------------------------------------------- constants */

const BILL_MIN_OCCURRENCES = { weekly: 4, biweekly: 4, semimonthly: 4, monthly: 3, quarterly: 2, semiannual: 2, annual: 2 };
/** Two monthly charges are enough when their amounts are equal to the cent. */
const EQUAL_MONTHLY_OCCURRENCES = 2;
/** The fewest charges that make a series when a merchant's charges had to be split by amount. */
const SPLIT_MIN_OCCURRENCES = 3;
/** Cadences too short for a bill whose amount moves. */
const STEADY_ONLY_CADENCES = new Set(['weekly', 'biweekly', 'semimonthly']);

/** The cadences pay comes at, and the only ones trusted in a series split off by amount. */
const MONTHLY_OR_SHORTER = new Set(['weekly', 'biweekly', 'semimonthly', 'monthly']);
const PAY_MIN_OCCURRENCES = 3;
const STREAM_MIN_DEPOSITS = 2;

const STEADY_SHARE = 0.10;
const STEADY_FLOOR = 200;
const VARIABLE_SHARE = 0.35;
const PAY_SHARE = 0.15;
/** A detected line within this share of a payment the owner sends to the same payee is that payment. */
const SAME_PAYMENT_SHARE = 0.10;
/** A row this near an occurrence of a payment the owner sends is on that payment's day (E9 F1). */
const ON_ITS_DAY_DAYS = 5;
/** The expected amount is the median of this many newest amounts. */
const TYPICAL_COUNT = 3;

const BILL_LAPSE_PERIODS = 1.5;
/** Locks that say the owner edited the entry's terms: detection never ends such an entry. */
const OWNER_HELD = ['cadence', 'amount', 'name', 'anchor'];
/** A pay stream is given a whole missed period plus one before it is taken as ended. */
const PAY_LAPSE_PERIODS = 2;
/** Regular deposits smaller than this accrue only when they are worded as pay (interest and rewards are regular too). */
const MIN_ACCRUING_PAY = 10000;

const ESSENTIAL_CATEGORIES = new Set(['housing', 'utilities', 'insurance', 'phone_internet', 'debt_service']);
const LOAN_CATEGORY = 'debt_service';
const PAYCHECK_RULE = 'builtin:paycheck';
/** Words too common in loan names to tell one loan from another. */
const VAGUE_WORDS = new Set(['loan', 'loans', 'payment', 'pymt', 'pmt', 'bank', 'the', 'and', 'inc', 'llc', 'account', 'financial', 'finance']);
const MIN_WORD = 3;

const MIN_HISTORY_DAYS = 14;
/**
 * The day on record (the first transaction's day is day 1, today included) from which the match is
 * played: Habit is measured over at least 14 completed days, so round 1 falls on day 15.
 * The interface states its threshold with this number and keeps no copy of its own.
 */
export const MATCH_FROM_DAY = MIN_HISTORY_DAYS + 1;
const HABIT_WINDOW_DAYS = 60;
const TARGET_SCORE = 0.4;
const WIN_LOWEST = 0.25;
const WIN_HIGHEST = 0.75;
const DOLLAR = 100;

const WEEK_DAYS = 7;
/** Completed weeks looked back over for a sweep the app was not open to see. A reading can reach 176 days back; sweeps are looked for over 13 weeks by choice. */
const SWEEP_LOOKBACK_WEEKS = 13;
const SWEEP_SHARE = 0.9;

/* ------------------------------------------------------------------ public */

/**
 * Detect recurring charges and keep state.recurring in step with them (ARCHITECTURE section 6):
 * add new entries (source 'detected'), refresh amount / anchor / confidence of existing ones without
 * touching locked fields, mark entries not seen for 1.5 periods inactive, and link every matching
 * transaction (`recurringId`; klass 'book' unless klass is locked). Entries the owner dismissed
 * (active false with 'active' in locks) are never re-created.
 * @param {object} state  (mutated)
 * @param {number} nowMs
 * @returns {{ added: string[], repriced: { id: string, from: number, to: number }[], lapsed: string[] }}  ids
 */
export function detectRecurring(state, nowMs) {
  const report = { added: [], repriced: [], lapsed: [] };
  if (!isObject(state)) return report;
  const entries = listIn(state, 'recurring');
  const ctx = readContext(state, nowMs);
  // The payments the owner sends take their rows first: such a row is never a charge of another line,
  // and a detected line of the same payment gives way, so nothing is counted twice.
  const claims = claimByHand(state, ctx.today, nowMs);
  const sentByOwner = byHandPayees(entries);
  const owedByOwner = unpaidByPayee(state, claims, ctx.today);
  const held = heldRows(state, claims);
  for (let i = entries.length - 1; i >= 0; i--) {
    if (isSamePayment(sentByOwner, entries[i]) || isOwnersLine(sentByOwner, owedByOwner, entries[i], held)) entries.splice(i, 1);
  }
  const known = entries.filter(hasKey);
  const anchorsBefore = new Map(known.map((entry) => [entry, entry.anchor]));
  // a row on the day of a payment the owner sends that the bank has not settled is that payment at
  // another amount (E9 F1): it is left free, for the checklist to offer, and joins no line, unless a
  // line of the payee that stays takes it (an amount within 10% of the line's): then it is that line's row
  const matched = new Set();
  // each group with the lines it may be of; a payee with several lines is told apart by line first
  const groups = [];
  for (const rows of groupRows(ctx.rows.filter((tx) => !claims.has(tx.id) && isCharge(ctx, tx) &&
    (!isOnOwedDay(owedByOwner, tx, [tx]) || isLineRow(known, tx))))) {
    const lines = known.filter((entry) => serves(entry, rows[0]));
    const told = tellApart(rows, lines, ctx.today);
    if (!told) { groups.push({ rows, lines }); continue; }
    groups.push(...told.groups);
    for (const entry of told.out) matched.add(entry);
  }

  for (const { rows, lines, rest } of groups) {
    const open = lines.filter((entry) => !matched.has(entry));
    for (const { series, entry } of pairUp(findSeries(rows, rest), open)) {
      if (entry) {
        matched.add(entry);
        if (isDismissed(entry)) continue;
        refreshEntry(ctx, entry, series, report);
        claim(claims, series.rows, entry.id);
      } else {
        const created = newEntry(ctx, series);
        if (isSamePayment(sentByOwner, created)) continue; // the owner's line of this payment stands; no second one is made
        if (isOnOwedDay(owedByOwner, created, series.rows)) continue; // the owner sends another amount now and has not said so yet
        entries.push(created);
        claim(claims, series.rows, created.id);
        if (created.active) report.added.push(created.id);
      }
    }
  }
  for (const entry of known) {
    if (!matched.has(entry) && !isDismissed(entry)) holdCharges(entry, groups, claims, report);
  }
  for (const entry of known) settleEntry(ctx, entry, anchorsBefore.get(entry), report);
  linkCharges(state, claims);
  return report;
}

/**
 * Detect income streams from deposits (kind 'income') and keep state.streams in step.
 * A group of deposits from one payer (merchant key + account) with a regular cadence (weekly,
 * biweekly, semimonthly, monthly), at least 3 occurrences and amounts within 15% is a `salary`
 * stream with `accrue: true` (unless `accrue` is locked). Other payers seen at least twice become
 * non-accruing streams (kind 'other'); single deposits stay unlinked. Links matching transactions (`streamId`).
 * Read with some give: "within 15%" holds for three deposits in four (a bonus is not a pay cut), a
 * regular credit under $100 accrues only when it is worded as pay (interest is regular too), a payer
 * worded as pay is a 'salary' even before it is regular, and another payer whose deposits are tagged
 * coaching or studio is a stream of the coaching kind or the 'creative' kind rather than 'other'.
 * The cadence, the steadiness, the amount and the anchor are read from the payer's paydays (payrule.js: one payday a
 * pay period, read from its deposits on or after the shared floor, as of this refresh's game day), so a bonus or a
 * correction worded as the payroll never ends its stream, and the anchor is its last payday.
 * @param {object} state  (mutated)
 * @param {number} nowMs
 * @returns {{ added: string[], updated: string[] }}
 */
export function detectStreams(state, nowMs) {
  const report = { added: [], updated: [] };
  if (!isObject(state)) return report;
  const streams = listIn(state, 'streams');
  const ctx = readContext(state, nowMs);
  const known = streams.filter(hasKey);
  const taken = new Set();
  const claims = new Map();
  const notPay = notPayKeys(state);
  // the payday rule reads every payer from the shared floor to this refresh's game day (payrule.js): read once
  const reading = { floor: floorOf(state), today: ctx.today };

  for (const rows of groupRows(ctx.rows.filter((tx) => isDeposit(ctx, tx)))) {
    const stream = payerOf(known, taken, rows[0]);
    if (stream) taken.add(stream);
    if (stream ? isDismissed(stream) : rows.length < STREAM_MIN_DEPOSITS) continue;
    // a stream the owner said is not salary never accrues (G.7.2, PAYDAYS (b): by payee key and account); a setting
    // made by hand still wins
    const pay = payProfile(rows, ctx.reported, isNotPay(notPay, rows[0]), paydaysRead(rows, reading));
    if (stream) {
      if (refreshStream(ctx, stream, pay)) report.updated.push(stream.id);
      claim(claims, rows, stream.id);
    } else {
      const created = makeStream({ ...pay, mkey: rows[0].mkey, accountId: rows[0].accountId, source: 'detected' });
      created.active = !isLapsed(created, ctx.today, PAY_LAPSE_PERIODS);
      streams.push(created);
      claim(claims, rows, created.id);
      report.added.push(created.id);
    }
  }
  linkDeposits(state, claims);
  // the streams now follow the bank rows reported payments claim (followIncome)
  if (isObject(state.income)) delete state.income.restream;
  return report;
}

/**
 * Compute a habit segment from the days fromDay..toDay inclusive (ARCHITECTURE 4.7).
 * Returns null when the window holds fewer than 14 days of transaction history.
 * @param {object} state
 * @param {string} fromDay
 * @param {string} toDay
 * @returns {Omit<import('./schema.js').HabitSegment, 'from'>|null}
 */
export function computeHabit(state, fromDay, toDay) {
  if (!isObject(state) || !isYmd(fromDay) || !isYmd(toDay)) return null;
  const first = firstHistoryDay(state);
  if (first === null) return null;
  const from = maxYmd(fromDay, first);
  if (diffDays(from, toDay) + 1 < MIN_HISTORY_DAYS) return null;

  // Read as on the morning after the window, when every day in it is over.
  const ledger = makeLedger(state, gameDayStartMs(addDays(toDay, 1), rolloverOf(state)));
  const rounds = eachDay(from, toDay).map((day) => ({ type: ledger.dayType(day), conv: ledger.convOn(day), bye: isBye(state, day) }));
  const workRounds = rounds.filter((played) => played.type === 'work');
  const offRounds = rounds.filter((played) => played.type !== 'work');
  const overall = meanConv(rounds);
  const work = workRounds.length ? meanConv(workRounds) : overall;
  const off = offRounds.length ? meanConv(offRounds) : overall;
  const winWork = winLineFor(work, workRounds);
  const winOff = winLineFor(off, offRounds);
  return {
    work,
    off,
    winWork,
    winOff,
    basis: 'computed',
    window: { from, to: toDay, workDays: workRounds.length, offDays: offRounds.length },
    backtest: { score: scoreOf(workRounds, work, winWork) + scoreOf(offRounds, off, winOff), rounds: rounds.length },
  };
}

/**
 * Start the match if it has not started: when at least 14 days of history exist, set
 * meta.matchStart to today's game day and push the first habit segment (window: up to the 60 days
 * before today, limited to the history available).
 * @param {object} state  (mutated)
 * @param {number} nowMs
 * @returns {boolean} true when the match was started by this call
 */
export function startMatch(state, nowMs) {
  if (!isObject(state) || !isObject(state.meta) || isYmd(state.meta.matchStart)) return false;
  const today = todayOf(state, nowMs);
  const segment = computeHabit(state, addDays(today, -HABIT_WINDOW_DAYS), addDays(today, -1));
  if (!segment) return false;
  state.meta.matchStart = today;
  const habits = listIn(state, 'habits');
  habits.push({ from: today, ...segment });
  habits.sort((a, b) => (fromOf(a) < fromOf(b) ? -1 : fromOf(a) > fromOf(b) ? 1 : 0));
  return true;
}

/**
 * Record sweeps that happened by themselves (ARCHITECTURE 4.8): for each completed week with a
 * suggestion and no sweep yet, look for a qualifying card payment or transfer to a reserve account
 * in the 7 days after that week and push { weekOf, amount, day, txId, via: 'auto' }.
 * @param {object} state  (mutated)
 * @param {number} nowMs
 * @returns {number} sweeps recorded
 */
export function detectSweeps(state, nowMs) {
  if (!isObject(state) || !isObject(state.meta) || !isYmd(state.meta.matchStart)) return 0;
  const sweeps = listIn(state, 'sweeps');
  const ctx = readContext(state, nowMs);
  const newestWeek = addDays(weekStart(ctx.today), -WEEK_DAYS);
  let recorded = 0;
  for (let back = SWEEP_LOOKBACK_WEEKS - 1; back >= 0; back--) {
    const weekOf = addDays(newestWeek, -WEEK_DAYS * back);
    if (addDays(weekOf, WEEK_DAYS - 1) < state.meta.matchStart || sweeps.some((sweep) => isObject(sweep) && sweep.weekOf === weekOf)) continue;
    const moves = sweepMovesAfter(ctx, sweeps, weekOf);
    if (!moves.length) continue;
    // The newest week is read as the owner sees it now; an older one as on the Monday it was offered.
    const asOf = back === 0 ? nowMs : gameDayStartMs(addDays(weekOf, WEEK_DAYS), rolloverOf(state));
    const offer = makeLedger(state, asOf).edge().sweep;
    if (!offer || offer.weekOf !== weekOf) continue;
    const move = moveCovering(moves, offer.amount);
    if (!move) continue;
    sweeps.push({ weekOf, amount: offer.amount, day: move.day, txId: move.id, via: 'auto' });
    recorded += 1;
  }
  return recorded;
}

/**
 * The one call to make after every merge (and after the owner changes a rule or a setting that
 * affects detection): the owner's corrections this device holds (3.8: a rule, a row, a stream, made here or on
 * another device, for a row that may only now have arrived), reclassify unlocked rows, detectRecurring,
 * detectStreams (and the corrections again, for a stream detected just now), startMatch, detectSweeps.
 * @param {object} state  (mutated)
 * @param {number} nowMs
 * @returns {{ reclassified: number, recurring: object, streams: object, matchStarted: boolean, sweeps: number }}
 */
export function refresh(state, nowMs) {
  applyCorrections(state, nowMs);
  const reclassified = isObject(state) ? reclassify(state) : 0;
  // the payments another app reported, matched to the bank rows just classified (ARCHITECTURE 3.7)
  rebuildIncome(state, nowMs);
  // the owner's decisions on lines (3.11): a subscription confirmed elsewhere gets its line before detection links charges,
  // and "not a recurring bill" said elsewhere finds its line among all of the payee's
  if (letEarlyBack(state, nowMs)) detectRecurring(state, nowMs);
  applyFlows(state, nowMs, true);
  const recurring = detectRecurring(state, nowMs);
  const streams = detectStreams(state, nowMs);
  applyCorrections(state, nowMs);
  // and they reach the lines this run found
  applyFlows(state, nowMs, true);
  return {
    reclassified,
    recurring,
    streams,
    matchStarted: startMatch(state, nowMs),
    sweeps: detectSweeps(state, nowMs),
  };
}

/**
 * What runs after every change of the document (the store's update hook, app.js): rebuild income, and when the bank
 * rows that reported payments claim changed since the streams were last decided (`income.restream`, set by the
 * rebuild), decide the streams again in the same step. A payer whose payments are matched stops accruing at once, and
 * accrues again once none of its rows is claimed (3.7). The reader's update, the answers and the new game day all pass
 * through it.
 * @param {object} state  (mutated)
 * @param {number} nowMs
 * @returns {{ changed: boolean }}
 */
export function followIncome(state, nowMs) {
  const result = rebuildIncome(state, nowMs);
  if (isObject(state) && isObject(state.income) && state.income.restream === true) detectStreams(state, nowMs);
  return result;
}

/* ------------------------------------------------------------- the document */

/** What every detector reads first: today, the usable accounts, the rows the bank reported and the moves recorded as sweeps. */
function readContext(state, nowMs) {
  const accounts = new Map();
  for (const account of listOf(state.accounts)) {
    if (!isObject(account) || typeof account.id !== 'string' || !Object.hasOwn(ACCOUNT_TYPES, account.type)) continue;
    if (!accounts.has(account.id)) accounts.set(account.id, account);
  }
  const today = todayOf(state, nowMs);
  const rows = listOf(state.txs).filter((tx) => isBankRow(tx) && tx.day <= today && isShown(accounts.get(tx.accountId)));
  const swept = new Set(listOf(state.sweeps).filter(isObject).map((sweep) => sweep.txId).filter((id) => id != null));
  // bank rows a payment another app reported claims (a history one included): their stream is counted on arrival (3.7)
  const reported = incomeClaimedRows(state);
  return { today, accounts, rows, byId: new Map(rows.map((tx) => [tx.id, tx])), swept, reported };
}

/** A row the bank reported that counts: not a move the owner tapped in, not a decline, not superseded. */
function isBankRow(tx) {
  return isObject(tx) && typeof tx.id === 'string' && tx.source !== 'manual' && tx.kind !== 'decline' && !tx.matchId
    && isYmd(tx.day) && Number.isFinite(tx.amount) && tx.amount > 0 && typeof tx.mkey === 'string';
}

function isShown(account) {
  return !!account && !account.hidden;
}

function groupOf(account) {
  return account ? ACCOUNT_TYPES[account.type].group : null;
}

/** Rows that share a merchant key and an account, each group oldest first, in the order first met. */
function groupRows(rows) {
  const groups = new Map();
  for (const tx of rows) {
    const key = tx.accountId + '|' + tx.mkey;
    const group = groups.get(key);
    if (group) group.push(tx);
    else groups.set(key, [tx]);
  }
  return [...groups.values()].map((group) => group.sort(byDay));
}

function byDay(a, b) {
  return a.day < b.day ? -1 : a.day > b.day ? 1 : 0;
}

/** An entry or stream that can be matched to rows at all. */
function hasKey(item) {
  return isObject(item) && typeof item.id === 'string' && typeof item.mkey === 'string' && item.mkey !== '';
}

/** True when an entry or stream is the one a row of this merchant and account belongs to. */
function serves(item, row) {
  return item.mkey === row.mkey && (item.accountId == null || item.accountId === row.accountId);
}

function hasLock(item, field) {
  return Array.isArray(item.locks) && item.locks.includes(field);
}

/** Switched off by the owner, not by a lapse: it stays off and nothing takes its place. */
function isDismissed(item) {
  return !item.active && hasLock(item, 'active');
}

/** A line detection never ends: on by the owner's word, its cadence, amount, name or anchor the owner's, or made for a confirmed subscription. */
function isKept(item) {
  return hasLock(item, 'active') || OWNER_HELD.some((field) => hasLock(item, field)) || typeof item.madeFor === 'string';
}

/** Set a field the owner has not locked. @returns {boolean} true when the value changed */
function setFree(item, field, value) {
  if (hasLock(item, field) || item[field] === value) return false;
  item[field] = value;
  return true;
}

function claim(claims, rows, id) {
  for (const row of rows) claims.set(row.id, id);
}

function hasCadence(item) {
  return typeof item.cadence === 'string' && Object.hasOwn(CADENCES, item.cadence);
}

/** Not seen for more than `periods` of its own cadence. Without a cadence or an anchor there is no telling. */
function isLapsed(item, today, periods) {
  return hasCadence(item) && isYmd(item.anchor) && diffDays(item.anchor, today) > periods * CADENCES[item.cadence].days;
}

/** The latest row's display name; the merchant key when the bank gave nothing to show. */
function nameOf(row) {
  return typeof row.merchant === 'string' && row.merchant ? row.merchant : row.mkey;
}

function purposeOf(row) {
  return PURPOSES.includes(row.purpose) ? row.purpose : 'personal';
}

/* ---------------------------------------------------------------- patterns */

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function isNear(amount, reference, share) {
  return Math.abs(amount - reference) <= Math.max(share * reference, STEADY_FLOOR);
}

/**
 * How the amounts of a run of charges behave, oldest first: 'steady' when they hold a level (a price
 * change starts a new level, and at most one charge in three may do so), 'variable' when at least
 * three in four are within 35% of the charge before, else null.
 */
function amountShape(amounts) {
  let level = amounts[0];
  let changes = 0;
  let gentleSteps = 0;
  amounts.forEach((amount, i) => {
    if (i > 0 && isNear(amount, amounts[i - 1], VARIABLE_SHARE)) gentleSteps += 1;
    if (isNear(amount, level, STEADY_SHARE)) return;
    level = amount;
    changes += 1;
  });
  if (changes <= Math.floor(amounts.length / 3)) return 'steady';
  return gentleSteps / (amounts.length - 1) >= FIT_SHARE ? 'variable' : null;
}

/** Between 0 and 1: half from how often it was seen, the rest from how regular and how steady it is. */
function confidenceOf(count, minimum, regularity, steady) {
  const seen = Math.min(1, count / (2 * minimum));
  return Math.round((0.5 * seen + 0.3 * regularity + (steady ? 0.2 : 0.1)) * 100) / 100;
}

function typicalAmount(rows) {
  return roundCents(median(rows.slice(-TYPICAL_COUNT).map((row) => row.amount)));
}

/* ---------------------------------------------------------------- the Book */

/**
 * A stop in the daily game is never a bill (ARCHITECTURE 6). A charge linked earlier carries klass
 * 'book', so it is read by its category unless the owner set the class by hand.
 */
function isGameStop(tx) {
  if (tx.klass === 'game') return true;
  return !hasLock(tx, 'klass') && Object.hasOwn(CATEGORIES, tx.category) && CATEGORIES[tx.category].klass === 'game';
}

function isCharge(ctx, tx) {
  if (tx.flow !== 'out' || !tx.mkey || isSweep(ctx, tx)) return false;
  if (tx.kind === 'spend') return !isGameStop(tx);
  return tx.kind === 'payment' && groupOf(ctx.accounts.get(tx.accountId)) === 'cash';
}

/** A move recorded as a sweep, or the other leg of one. */
function isSweep(ctx, tx) {
  return ctx.swept.has(tx.id) || ctx.swept.has(tx.pairId);
}

/** The recurring series among one merchant's charges on one account: all of them (`rest`: what its known lines left), else amount by amount. */
function findSeries(rows, rest = false) {
  const whole = seriesOf(rows, rest);
  if (whole) return [whole];
  return amountClusters(rows).map((cluster) => seriesOf(cluster, true)).filter(Boolean);
}

/** Charges of like amount (each within 10% or $2 of the smallest in its cluster), where that sets some apart from the rest. */
function amountClusters(rows) {
  const clusters = [];
  let cluster = null;
  for (const row of [...rows].sort((a, b) => a.amount - b.amount)) {
    if (!cluster || !isNear(row.amount, cluster[0].amount, STEADY_SHARE)) clusters.push(cluster = []);
    cluster.push(row);
  }
  return clusters.filter((found) => found.length < rows.length).map((found) => found.sort(byDay));
}

/**
 * What a run of charges amounts to as a Book entry, or null when it is not recurring.
 * @param {object[]} rows   oldest first
 * @param {boolean} split   the rows were picked out of a merchant's charges by their amount
 */
function seriesOf(rows, split) {
  const shape = amountShape(rows.slice(-FIT_OCCURRENCES).map((row) => row.amount));
  if (!shape || (split && shape !== 'steady')) return null;
  const variable = shape === 'variable';
  const equal = rows.every((row) => row.amount === rows[0].amount);
  const fit = fitCadence(rows.map((row) => row.day), (cadence) => {
    if (variable && STEADY_ONLY_CADENCES.has(cadence)) return null;
    if (split) return MONTHLY_OR_SHORTER.has(cadence) ? Math.max(SPLIT_MIN_OCCURRENCES, BILL_MIN_OCCURRENCES[cadence]) : null;
    return cadence === 'monthly' && equal ? EQUAL_MONTHLY_OCCURRENCES : BILL_MIN_OCCURRENCES[cadence];
  });
  if (!fit) return null;
  return {
    rows,
    cadence: fit.cadence,
    variable,
    // A fixed price is whatever the bank charged last (a new price holds from its first charge);
    // a bill that moves is expected at the median of its newest three.
    amount: variable ? typicalAmount(rows) : roundCents(rows[rows.length - 1].amount),
    anchor: rows[rows.length - 1].day,
    confidence: confidenceOf(rows.length, BILL_MIN_OCCURRENCES[fit.cadence], fit.regularity, !variable),
  };
}

/** Give each series the open entry nearest its amount; a series left over is new. */
function pairUp(found, entries) {
  const options = [];
  for (const entry of entries) {
    for (const series of found) {
      const gap = Number.isFinite(entry.amount) ? Math.abs(entry.amount - series.amount) : Number.MAX_VALUE;
      options.push({ entry, series, gap });
    }
  }
  options.sort((a, b) => a.gap - b.gap);
  const entryOf = new Map();
  const taken = new Set();
  for (const { entry, series } of options) {
    if (taken.has(entry) || entryOf.has(series)) continue;
    taken.add(entry);
    entryOf.set(series, entry);
  }
  return found.map((series) => ({ series, entry: entryOf.get(series) || null }));
}

/** What the newest charge says the entry is: its name, category, purpose and the debt it pays down. */
function describe(ctx, series) {
  const latest = series.rows[series.rows.length - 1];
  const category = latest.kind === 'payment' ? LOAN_CATEGORY : Object.hasOwn(CATEGORIES, latest.category) ? latest.category : 'other';
  return { name: nameOf(latest), category, purpose: purposeOf(latest), toAccountId: debtPaidBy(ctx, series, category) };
}

function refreshEntry(ctx, entry, series, report) {
  const before = { amount: entry.amount, variable: !!entry.variable };
  for (const field of ['variable', 'cadence', 'anchor']) setFree(entry, field, series[field]);
  if (entry.source === 'detected') setFree(entry, 'confidence', series.confidence);
  for (const [field, value] of Object.entries(describe(ctx, series))) setFree(entry, field, value);
  const repriced = setFree(entry, 'amount', series.amount);
  if (repriced && !before.variable && !entry.variable && before.amount > 0) {
    report.repriced.push({ id: entry.id, from: before.amount, to: entry.amount });
  }
}

function newEntry(ctx, series) {
  const { rows, ...pattern } = series;
  const described = describe(ctx, series);
  const entry = makeRecurring({
    ...pattern,
    ...described,
    mkey: rows[0].mkey,
    accountId: rows[0].accountId,
    essential: ESSENTIAL_CATEGORIES.has(described.category),
    source: 'detected',
  });
  entry.active = !isLapsed(entry, ctx.today, BILL_LAPSE_PERIODS);
  return entry;
}

/** Telling a payee's lines apart: what another price than a line's own counts for, in days off its billing day. */
const OTHER_PRICE_DAYS = 4;
/** Days off its billing day (a quarter of a short period) at which a charge still comes on a line's day. */
const ON_DAY = 3;
/** The same for a line taken out of the Book, charged a price near its own. */
const NEAR_DAY = 7;
/** Periods after its last charge from which a line's own is late, and one at another price may be it. */
const LATE_PERIODS = 1.2;
/**
 * Times a payee's lines are read again at one bank check, at most: as many charges as a closed device may have missed. Odd,
 * so that where two readings give each other in turn the line stays as the last bank check left it.
 */
const MOST_TURNS = 29;

/**
 * One payee's charges on one account, told apart by line, where detection found several: read by their amounts alone, a line
 * whose price moves would lose its charges until the third at the new one, and one beside a line taken out of the Book would
 * take a charge of that one, or lose its own to it when the two prices meet.
 * A payee charges a line once a period, so each charge goes to the line it suits best, the billing day and the line's own
 * price first (`farFrom`), a line taking one a period. Between a line taken out and one in the Book the price comes before
 * the day (`isOthers`), or a bill would be lost to the other when that one stops as its own day moves, or when the two change
 * days. A charge left over at a line's price, after one of its own at it, goes with it too (within 10% of the price of one
 * taken out, or at any it was charged); the others stay together, where a new line may be found.
 * What goes to a line taken out is no series' and no line's, at its new price as at its old one, so it stays out. A charge
 * that an entry the owner made or confirmed could hold is left to the series, as at every other payee.
 * Once a line taken out has ended (`endedOn`), the lines in the Book come first and it has what they leave, or it would take
 * the charges of one that runs as soon as that one is charged near its day.
 * A line in the Book whose own charge is late is given what it would hold were the lines not told apart (`readTogether`), of
 * the charges no line has, so none ends here that is kept at every other payee: one that moves by cents and comes on another
 * day each month, or that comes back at almost its price after a month without a charge. What it holds so it keeps, or it
 * could be in the Book at one check of the bank and out at the next.
 * @param {object[]} rows   the payee's charges on the account, oldest first
 * @param {object[]} lines  the entries that serve them
 * @param {string} today
 * @returns {{ groups: { rows: object[], lines: object[], rest?: boolean }[], out: object[] }|null}  the charges by the
 *   lines they may be of, `rest` those of none, and the lines taken out that have some; null when there is nothing to tell apart
 */
function tellApart(rows, lines, today) {
  const found = lines.filter((line) => line.source === 'detected' && typeof line.madeFor !== 'string' && hasCadence(line) && isYmd(line.anchor) && line.amount > 0);
  if (found.length < 2) return null;
  const outs = found.filter(isDismissed);
  const owned = lines.filter((line) => !found.includes(line) && !isDismissed(line));
  const free = rows.filter((row) => !owned.some((line) => couldHold(line, row)));
  // what a line in the Book holds at the price of one taken out was put there by mistake, unless the price is its own by now
  const linked = (row, line) => row.recurringId === line.id && (row.amount === line.amount || !outs.some((one) => one.amount === row.amount));
  const share = (ownOf, priced) => {
    const give = (ends) => shareOut(free, rows, found, (line) => (isDismissed(line) ? [] : rows.filter((row) => ownOf(row, line))), { today, priced, ends });
    const given = give(new Map());
    const ends = new Map(outs.map((line) => [line, endedOn(line, rows.filter((row) => given.get(row) === line))]).filter(([, end]) => end));
    return ends.size ? give(ends) : given;
  };
  let lineOf = share(linked, false);
  // a line is known by a charge it is given now, and one that held another's is not known by that: each is read again from
  // what it was given, its price too, until nothing changes (after months without a reading of the bank a line is followed
  // from one charge to the next)
  if (free.some((row) => lineOf.has(row) && row.recurringId !== lineOf.get(row).id && (!isDismissed(lineOf.get(row)) || found.some((line) => line.id === row.recurringId)))) {
    for (let turn = 0, given = null; turn < MOST_TURNS && (!given || free.some((row) => given.get(row) !== lineOf.get(row))); turn++) {
      given = lineOf;
      lineOf = share((row, line) => given.get(row) === line, true);
    }
  }
  const kept = found.filter((line) => !isDismissed(line));
  const late = kept.map((line) => ({ line, last: rows.reduce((day, row) => (lineOf.get(row) === line ? row.day : day), line.anchor) }))
    .filter(({ line, last }) => diffDays(last, today) > LATE_PERIODS * CADENCES[line.cadence].days);
  const together = late.length ? readTogether(rows, lines) : null;
  for (const { line, last } of late) {
    const own = together.get(line);
    for (const row of rows) if (row.day > last && !lineOf.has(row) && (row.recurringId === line.id || own.includes(row))) lineOf.set(row, line);
  }
  const groups = kept.map((line) => ({ rows: rows.filter((row) => lineOf.get(row) === line), lines: [line] }));
  const charged = new Set(lineOf.values());
  groups.push({ rows: rows.filter((row) => !lineOf.has(row)), lines: lines.filter((line) => !charged.has(line)), rest: true });
  return { groups: groups.filter((group) => group.rows.length), out: outs.filter((line) => charged.has(line)) };
}

/**
 * What each of a payee's lines would hold were they not told apart, as `detectRecurring` gives it at every other payee: the
 * series nearest its amount, else the charges near it that no series has.
 * @returns {Map<object, object[]>}
 */
function readTogether(rows, lines) {
  const held = new Map();
  const taken = new Set();
  const take = (line, own) => {
    for (const row of own) taken.add(row);
    if (line) held.set(line, own);
  };
  for (const { series, entry } of pairUp(findSeries(rows), lines)) take(entry, series.rows);
  for (const line of lines) if (!held.has(line)) take(line, rows.filter((row) => !taken.has(row) && couldHold(line, row)));
  return held;
}

/** The day of a line's last charge before a period and a half without one, `given` being its charges, oldest first; '' when there is none. */
function endedOn(line, given) {
  let last = line.anchor;
  for (const row of given) {
    if (row.day <= last) continue;
    if (diffDays(last, row.day) > BILL_LAPSE_PERIODS * CADENCES[line.cadence].days) return last;
    last = row.day;
  }
  return '';
}

/**
 * Which line each charge goes to (`tellApart`), a Map; `ownOf` gives the charges a line is known by, whose newest sets its
 * price when `priced`. `ends` has the day a line taken out ended: a later charge is its own only when no line in the Book
 * takes it and it is at its price. A charge that suits none is left out.
 */
function shareOut(free, rows, found, ownOf, { today, priced, ends }) {
  const outs = found.filter(isDismissed);
  const known = new Map(found.map((line) => [line, knownBy(line, rows, ownOf(line), priced)]));
  const offBy = (line, row) => Math.min(...known.get(line)(row).prices.map((price) => Math.abs(row.amount - price)));
  const samePeriod = (line, a, b) => Math.abs(diffDays(a.day, b.day)) * 2 < CADENCES[line.cadence].days;
  const nearer = (line, row) => found.some((one) => isDismissed(one) !== isDismissed(line) && offBy(one, row) < offBy(line, row));
  const atPrice = new Map(found.map((line) => [line, !outs.length ? [] : free.filter((row) =>
    known.get(line)(row).prices.some((price) => isNear(row.amount, price, STEADY_SHARE)) && !nearer(line, row))]));
  // Of a line taken out and one in the Book, a charge is first of the one whose price it is nearer to. But the one taken out may
  // have stopped as the other went to its price, so the one in the Book gives way only while its own price is charged too.
  const isOthers = (line, row) => nearer(line, row) && (isDismissed(line) || atPrice.get(line).some((one) => samePeriod(line, one, row)));
  const pairs = [];
  for (const line of found) {
    for (const row of free) {
      const far = ends.get(line) < row.day ? null : farFrom(line, known.get(line)(row), row, outs, today);
      if (far !== null) pairs.push({ row, line, far, second: isOthers(line, row) });
    }
  }
  pairs.sort((a, b) => Number(a.second) - Number(b.second) || a.far - b.far || Number(isDismissed(a.line)) - Number(isDismissed(b.line)));
  const of = new Map(found.map((line) => [line, []]));
  const lineOf = new Map();
  for (const { row, line } of pairs) {
    if (lineOf.has(row) || of.get(line).some((one) => samePeriod(line, one, row))) continue;
    lineOf.set(row, line);
    of.get(line).push(row);
  }
  for (const row of free) {
    if (lineOf.has(row)) continue;
    const off = (line) => Math.abs(row.amount - known.get(line)(row).price);
    const paid = (line, upTo) => of.get(line).some((one) => one.amount === row.amount && one.day <= upTo);
    const like = found.filter((line) => (isDismissed(line) ? paid(line, today) || isNear(row.amount, line.amount, STEADY_SHARE) : paid(line, row.day) && off(line) === 0));
    like.sort((a, b) => off(a) - off(b) || Number(isDismissed(b)) - Number(isDismissed(a)));
    if (like.length) lineOf.set(row, like[0]);
  }
  return lineOf;
}

/**
 * What a line is known by as each charge is judged, from its own charges (`own`, oldest first; the newest sets its price
 * when `priced`): its price and those before, its billing day (the one of its newest charges the others lie nearest to)
 * and its last day. One charge at another price is no price of the line yet, so on a line with a price (half of its newest
 * charges have it) such a charge is judged by the others: a purchase near the billing day gives way once the line's own
 * charge is posted, whichever came first. A bill that moves every month is known by all it holds. A line taken out holds none: its own are those at its price up to its last.
 * @returns {(row: object) => { price: number, prices: number[], dom: number, last: string }}
 */
function knownBy(line, rows, own, priced) {
  const held = own.length ? own : rows.filter((row) => row.amount === line.amount && row.day <= line.anchor);
  const times = (amount, charges = held) => charges.filter((row) => row.amount === amount).length;
  const facts = (charges, price) => {
    const newest = charges.slice(-FIT_OCCURRENCES);
    const days = newest.map((row) => domOf(line.cadence, row.day)).reverse();
    if (!days.length) days.push(domOf(line.cadence, line.anchor));
    const spread = (day) => days.reduce((sum, other) => sum + domGap(line.cadence, day, other), 0);
    return {
      price,
      dom: days.reduce((best, day) => (spread(day) < spread(best) ? day : best)),
      last: newest.length ? newest[newest.length - 1].day : line.anchor,
    };
  };
  const price = priced && own.length ? own[own.length - 1].amount : line.amount;
  const all = { ...facts(held, price), prices: [...new Set([price, ...own.map((row) => row.amount)])] };
  const newest = own.slice(-FIT_OCCURRENCES);
  const lone = own.filter((row) => times(row.amount) === 1);
  if (!lone.length || !newest.some((row) => times(row.amount, newest) > 1 && times(row.amount, newest) * 2 >= newest.length - 1)) return () => all;
  return (row) => {
    const others = lone.includes(row) ? own.filter((one) => one !== row) : own;
    const now = others.length && lone.some((one) => one.amount === price && (one === row || one.day >= row.day)) ? others[others.length - 1].amount : price;
    return { ...facts(others, now), prices: [...new Set([now, ...others.map((one) => one.amount)])] };
  };
}

/**
 * How far a charge is from being a line's, in days, or null when it cannot be: the days off its billing day, and for a
 * price the line was not charged before some more. Such a price is
 * - a line taken out's when it is near its own (35%) and comes near its day;
 * - a line's in the Book when it is near its own and on its day. A price from half to twice its own is its new one only on
 *   its day and once its own charge is late (a purchase from the payee is not its new price), and so is the price of a line
 *   taken out, which until then is one more charge of that one. Beside a line taken out, a price near its own is its new
 *   one on another day too, once its own charge is late;
 * - only a running line's: one charged more than a period and a half after the line's last charge is none of a line that
 *   detection ends by then, whether the bank was read in between or not. Such a line comes back at a price it had, or near
 *   its day within a tenth of one: a bill that skipped a month often comes back some cents off, and while its own charge was
 *   refused the late line was given a purchase, then lost it at the next reading. It comes after the lines in the Book, or a
 *   bill that was once taken for two, one of them ended, would show twice.
 */
function farFrom(line, { prices, dom, last }, row, outs, today) {
  const period = CADENCES[line.cadence].days;
  const price = prices.reduce((best, one) => (Math.abs(row.amount - one) < Math.abs(row.amount - best) ? one : best));
  const off = Math.abs(row.amount - price);
  const days = domGap(line.cadence, domOf(line.cadence, row.day), dom);
  if (off === 0) return days;
  const near = isNear(row.amount, price, VARIABLE_SHARE);
  const far = OTHER_PRICE_DAYS + days + off / price;
  const nearDay = days <= Math.min(NEAR_DAY, period / 4);
  if (isDismissed(line)) return near && nearDay ? far : null;
  if (!isKept(line) && diffDays(last, row.day) > BILL_LAPSE_PERIODS * period) {
    return nearDay && isNear(row.amount, price, STEADY_SHARE) && !outs.some((one) => one.amount === row.amount) ? far + OTHER_PRICE_DAYS : null;
  }
  const onDay = days <= Math.min(ON_DAY, period / 4);
  const overdue = diffDays(last, today) > LATE_PERIODS * period;
  const late = overdue || row.day < last;
  if (outs.some((one) => one.amount === row.amount) && !(onDay && late)) return null;
  if (near) return onDay || (late && outs.length > 0) ? far : null;
  return onDay && overdue && row.day > last && row.amount * 2 >= price && off <= price ? far : null;
}

/** A charge near a line's amount, which the line holds when no series does; one with no amount yet holds any. */
function couldHold(line, row) {
  return !(line.amount > 0) || isNear(row.amount, line.amount, VARIABLE_SHARE);
}

/**
 * An entry with no series of its own this time (the owner made it, or noise hides the pattern) keeps
 * the unclaimed charges near its amount, and its anchor follows them. A detected entry at a fixed
 * price takes the newest of them as its amount (a price change holds at once); a variable bill and
 * an entry the owner made keep theirs, so what they hold does not drift from one run to the next.
 */
function holdCharges(entry, groups, claims, report) {
  const held = [];
  for (const { rows, lines } of groups) {
    if (!lines.includes(entry)) continue;
    for (const row of rows) {
      if (!claims.has(row.id) && couldHold(entry, row)) held.push(row);
    }
  }
  if (!held.length) return;
  claim(claims, held, entry.id);
  const latest = held.sort(byDay)[held.length - 1];
  setFree(entry, 'anchor', latest.day);
  if (entry.source !== 'detected' || entry.variable || !(entry.amount > 0)) return;
  const from = entry.amount;
  if (setFree(entry, 'amount', roundCents(latest.amount))) report.repriced.push({ id: entry.id, from, to: entry.amount });
}

/**
 * A detected entry lapses when it has not been charged for 1.5 periods, and returns when a charge
 * later than the one it lapsed on arrives. The owner's own entries and locked ones are left alone:
 * an entry whose cadence, amount, name or anchor the owner set is never ended here, nor a line made
 * for a subscription the owner confirmed (`madeFor`, flowsection.js): its cadence stays free, for a
 * series found later to correct, and the confirmation holds it.
 */
function settleEntry(ctx, entry, anchorBefore, report) {
  if (entry.source !== 'detected' || hasLock(entry, 'active')) return;
  const lapsed = isLapsed(entry, ctx.today, BILL_LAPSE_PERIODS);
  if (entry.active && lapsed) {
    if (isKept(entry)) return;
    entry.active = false;
    report.lapsed.push(entry.id);
  } else if (!entry.active && !lapsed && isYmd(anchorBefore) && isYmd(entry.anchor) && entry.anchor > anchorBefore) {
    entry.active = true;
    report.added.push(entry.id);
  }
}

/** The payees of the payments the owner sends that run (book.runsByHand), each with the amounts sent to it: fingerprint -> cents[]. */
function byHandPayees(entries) {
  const payees = new Map();
  for (const entry of entries) {
    if (!runsByHand(entry) || typeof entry.payee !== 'string' || !entry.payee) continue;
    if (!payees.has(entry.payee)) payees.set(entry.payee, []);
    payees.get(entry.payee).push(entry.amount);
  }
  return payees;
}

/**
 * The rows each line held at the last run that no payment the owner sends has taken in this one:
 * entry id -> rows.
 */
function heldRows(state, claims) {
  const held = new Map();
  for (const tx of listOf(state.txs)) {
    if (!isObject(tx) || typeof tx.recurringId !== 'string' || claims.has(tx.id)) continue;
    if (!held.has(tx.recurringId)) held.set(tx.recurringId, []);
    held.get(tx.recurringId).push(tx);
  }
  return held;
}

/**
 * E9 F1 (b) and (c) for a detected line that exists (E9 F1 (a) is isSamePayment): a line of the payee
 * of a running payment the owner sends that now holds no row at all (every row it had belongs to that
 * payment), or whose every row is on the payment's day while the payment's occurrence nearest its newest
 * row has no bank row. A line the owner dismissed stays, so that it is never made again.
 */
function isOwnersLine(payees, owed, entry, held) {
  if (!payees.size || !isObject(entry) || entry.source !== 'detected' || runsByHand(entry) || isDismissed(entry)) return false;
  if (typeof entry.mkey !== 'string' || !entry.mkey || !payees.has(payeeKey(entry.mkey))) return false;
  const rows = held.get(entry.id) || [];
  if (rows.length === 0) return true;
  // a row the line took of its own amount on the day of an unpaid occurrence (isLineRow) does not by
  // itself make the line the owner's: (c) is read on the rows it had before, when it has any
  const before = rows.filter((row) => !(isOnOwedDay(owed, entry, [row]) && isLineRow([entry], row)));
  return isOnOwedDay(owed, entry, before.length ? before : rows);
}

/**
 * E9 F1 (c): every row is on the day of one payment the owner sends to the same payee (within 5 days of
 * an occurrence of its schedule read both ways), and that payment's occurrence nearest the newest row
 * has no bank row (unpaid, or ticked with no row). The owner has changed what they send and not yet the
 * entry, and a line of these rows would count the payment twice. A second payment to the payee on
 * another day, or on the same day once the owner's own payment is at the bank, keeps its line.
 */
function isOnOwedDay(owed, entry, rows) {
  if (!owed.size || !isObject(entry) || typeof entry.mkey !== 'string' || !entry.mkey || !rows.length) return false;
  const payments = owed.get(payeeKey(entry.mkey));
  if (!payments) return false;
  let last = '';
  for (const row of rows) {
    if (!isObject(row) || !isYmd(row.day)) return false;
    if (row.day > last) last = row.day;
  }
  return payments.some(({ dueDay, days }) =>
    rows.every((row) => nearestOccurrence(dueDay, row.day).gap <= ON_ITS_DAY_DAYS) && days.includes(nearestOccurrence(dueDay, last).day));
}

/**
 * A row a detected line of its payee that survived the removal step would take: the same payee, and an
 * amount within 10% of the line's. Such a row on the day of a payment the owner sends is not held back.
 */
function isLineRow(lines, tx) {
  if (typeof tx.mkey !== 'string' || !tx.mkey || !Number.isFinite(tx.amount)) return false;
  const payee = payeeKey(tx.mkey);
  return lines.some((entry) => entry.source === 'detected' && !runsByHand(entry) && !isDismissed(entry) &&
    typeof entry.mkey === 'string' && payeeKey(entry.mkey) === payee && Number.isFinite(entry.amount) &&
    Math.abs(tx.amount - entry.amount) <= SAME_PAYMENT_SHARE * entry.amount);
}

/** The day of a monthly schedule on `dueDay` (the last day in a shorter month) nearest `day`, the earlier on a tie, read both ways. */
function nearestOccurrence(dueDay, day) {
  let best = null;
  for (const step of [-1, 0, 1]) {
    const occurrence = addMonths(day.slice(0, 8) + '01', step, dueDay);
    const gap = Math.abs(diffDays(occurrence, day));
    if (best === null || gap < best.gap) best = { day: occurrence, gap };
  }
  return best;
}

/** A detected line that is a payment the owner sends: the same payee, and an amount within 10% of it. */
function isSamePayment(payees, entry) {
  if (!payees.size || !isObject(entry) || entry.source !== 'detected' || runsByHand(entry) || typeof entry.mkey !== 'string' || !entry.mkey) return false;
  const amounts = payees.get(payeeKey(entry.mkey));
  return !!amounts && amounts.some((amount) => Math.abs(entry.amount - amount) <= SAME_PAYMENT_SHARE * amount);
}

/** Write the links: a claimed charge joins the Book, one no longer claimed goes back to what its text says. */
function linkCharges(state, claims) {
  const freed = [];
  for (const tx of listOf(state.txs)) {
    if (!isObject(tx) || tx.source === 'manual') continue;
    const entryId = claims.get(tx.id);
    if (entryId !== undefined) {
      tx.recurringId = entryId;
      tx.review = false; // recognised as a line of the Book: nothing left to look at
      if (!hasLock(tx, 'klass')) tx.klass = 'book';
    } else if (tx.recurringId != null) {
      tx.recurringId = null;
      if (tx.klass === 'book' && !hasLock(tx, 'klass')) tx.klass = klassOf(tx.category);
      if (typeof tx.id === 'string') freed.push(tx.id);
    }
  }
  if (freed.length) reclassify(state, freed);
}

/* ------------------------------------------------------------ loan payments */

/**
 * The debt a series pays down (ARCHITECTURE 6): the account its paired leg landed on, else — for a
 * loan payment — the owner's loan that it can only be.
 */
function debtPaidBy(ctx, series, category) {
  for (let i = series.rows.length - 1; i >= 0; i--) {
    const leg = series.rows[i].pairId ? ctx.byId.get(series.rows[i].pairId) : null;
    const group = leg ? groupOf(ctx.accounts.get(leg.accountId)) : null;
    if (group === 'card' || group === 'debt') return leg.accountId;
  }
  return category === LOAN_CATEGORY ? loanFor(ctx, series) : null;
}

/** The one loan whose payment is this amount, else the one named like the merchant, else the only loan there is. */
function loanFor(ctx, series) {
  const loans = [...ctx.accounts.values()].filter((account) => isShown(account) && groupOf(account) === 'debt');
  const latest = series.rows[series.rows.length - 1];
  const merchant = wordsOf(latest.mkey + ' ' + nameOf(latest));
  const tests = [
    (loan) => isObject(loan.loan) && loan.loan.payment > 0 && isNear(series.amount, loan.loan.payment, STEADY_SHARE),
    (loan) => wordsOf([loan.name, loan.nick, loan.institution].join(' ')).some((word) => merchant.includes(word)),
    () => true,
  ];
  for (const test of tests) {
    const fitting = loans.filter(test);
    if (fitting.length === 1) return fitting[0].id;
  }
  return null;
}

function wordsOf(text) {
  return String(text).slice(0, MAX_TEXT).toLowerCase().split(/[^a-z0-9]+/)
    .filter((word) => word.length >= MIN_WORD && !VAGUE_WORDS.has(word));
}

/* ----------------------------------------------------------- income streams */

function isDeposit(ctx, tx) {
  return tx.flow === 'in' && tx.kind === 'income' && !!tx.mkey && !tx.pairId;
}

/** The stream a payer's deposits belong to: one for that very account first, else one for any account. */
function payerOf(streams, taken, row) {
  const open = streams.filter((stream) => !taken.has(stream) && serves(stream, row));
  return open.find((stream) => stream.accountId === row.accountId) || open[0] || null;
}

function isPayroll(tx) {
  if (tx.ruleId === PAYCHECK_RULE) return true;
  return [tx.raw, tx.merchant].some((text) => typeof text === 'string' && PAYROLL_WORDS.test(text.slice(0, MAX_TEXT)));
}

function kindFor(purpose) {
  if (purpose === 'coaching') return 'lessons';
  return purpose === 'studio' ? 'creative' : 'other';
}

/** detectStreams' readings of the payday rule, kept: payer and account -> { key, read } (paydaysRead). */
const READS = new Map();
/** The payers whose readings are kept: past it the memo starts again. */
const READS_MAX = 512;

/**
 * The payday rule's reading of one payer's deposits on one account (payrule.readStream), kept: a reading is a pure
 * function of the floor, the game day and each deposit's id, day and amount from the floor on, so it is made again
 * only when one of them changes. Detection runs after every merge, every filing and on every Undo copy of a sharing
 * round, on deposits that change a few times a month: those runs read the rule once.
 * @param {object[]} rows  the payer's deposits on one account, oldest first
 * @param {{ floor: string|null, today: string }} reading
 * @returns {object}  shared: read it, never change it
 */
function paydaysRead(rows, reading) {
  const { floor, today } = reading;
  let key = floor + '|' + today;
  for (const row of rows) if (floor === null || row.day >= floor) key += '|' + row.id + ' ' + row.day + ' ' + row.amount;
  const slot = rows[0].accountId + '|' + rows[0].mkey;
  let kept = READS.get(slot);
  if (!kept || kept.key !== key) {
    if (READS.size >= READS_MAX && !kept) READS.clear();
    kept = { key, read: readStream(rows, reading) };
    READS.set(slot, kept);
  }
  return kept.read;
}

/**
 * What a payer's deposits amount to as a stream. Regular cadence and stable amounts are what make it
 * accrue; pay wording (or a deposit of $100 or more) is what tells regular pay from regular interest.
 * The cadence, the steadiness, the amount and the anchor are those of its paydays (`read`, payrule.readStream on these
 * rows from the shared floor): the cadence its paydays' days fit, the amounts of its payday deposits, and its last
 * payday as the anchor, which the lapse is measured from. A deposit the rule reads as money (a bonus, a correction, a
 * lump after the pay stopped) stays the payer's and stays linked, and moves none of them. A payday paid in parts (two
 * payday deposits on one day, which the rule reads only for a payer that pays in parts) is one payday at its whole
 * amount. A payer with no deposit on or after the floor is read from all its rows, as before the rule (a deeper
 * device's own history).
 * @param {object[]} rows  the payer's deposits on one account, oldest first
 * @param {Set<string>|null} reported  the bank rows a reported payment claims
 * @param {boolean} notPay  the owner said this payer is not salary
 * @param {{ paydays: Set<string>, fit: object|null, lastPayday: string|null }} read
 */
function payProfile(rows, reported, notPay, read) {
  const ruled = !!read && read.paydays.size > 0;
  const deposits = ruled ? rows.filter((row) => read.paydays.has(row.id)) : rows;
  // where the paydays fit a cadence, the payday deposits of one day are one payday (its parts); else each deposit is
  // read on its own, as before the rule
  const paid = ruled && read.fit ? wholePaydays(deposits) : deposits;
  const amounts = paid.slice(-FIT_OCCURRENCES).map((row) => row.amount);
  const usual = median(amounts);
  const steady = amounts.filter((amount) => Math.abs(amount - usual) <= PAY_SHARE * usual).length / amounts.length >= FIT_SHARE;
  const fit = ruled ? read.fit : fitCadence(rows.map((row) => row.day), (cadence) => (MONTHLY_OR_SHORTER.has(cadence) ? PAY_MIN_OCCURRENCES : null));
  const regular = !!fit && steady;
  const latest = rows[rows.length - 1];
  const payroll = rows.slice(-FIT_OCCURRENCES).some(isPayroll);
  const amount = regular ? typicalAmount(paid) : roundCents(usual);
  // a deposit that confirms a payment another app reported is counted when it is marked, so its stream
  // is counted on arrival and never day by day (unless the owner locked `accrue` on). Only a payday says so: a deposit
  // the rule reads as money (an expense refund through a payroll) can pair with a payment waiting in that app by its
  // cents alone, and moves none of the stream's facts
  const confirmed = !!reported && deposits.some((row) => reported.has(row.id));
  const accrue = regular && (payroll || amount >= MIN_ACCRUING_PAY) && !confirmed && !notPay;
  return {
    name: nameOf(latest),
    kind: accrue || payroll ? 'salary' : kindFor(latest.purpose),
    cadence: fit ? fit.cadence : null,
    anchor: paid[paid.length - 1].day,
    amount,
    accrue,
    confidence: confidenceOf(rows.length, PAY_MIN_OCCURRENCES, fit ? fit.regularity : 0, steady),
  };
}

/** The paydays of some payday deposits, oldest first: the deposits of one day are one payday, which brings what they bring together. */
function wholePaydays(deposits) {
  const paydays = [];
  for (const row of deposits) {
    const last = paydays[paydays.length - 1];
    if (last && last.day === row.day) last.amount += row.amount;
    else paydays.push({ day: row.day, amount: row.amount });
  }
  return paydays;
}

/**
 * Bring a stream in step with its deposits. Like a Book entry, only a stream detection made is
 * switched off when its pay stops, and on again when a later deposit arrives.
 * @returns {boolean} true when anything about the stream changed
 */
function refreshStream(ctx, stream, pay) {
  const anchorBefore = stream.anchor;
  let changed = false;
  for (const [field, value] of Object.entries(pay)) {
    if (field === 'confidence' && stream.source !== 'detected') continue;
    changed = setFree(stream, field, value) || changed;
  }
  if (stream.source !== 'detected' || hasLock(stream, 'active')) return changed;
  const lapsed = isLapsed(stream, ctx.today, PAY_LAPSE_PERIODS);
  const resumed = !lapsed && isYmd(stream.anchor) && (!isYmd(anchorBefore) || stream.anchor > anchorBefore);
  if (stream.active ? lapsed : resumed) {
    stream.active = !stream.active;
    changed = true;
  }
  return changed;
}

/** Write the links. A linked deposit is settled (classification leaves it alone), so it needs no review. */
function linkDeposits(state, claims) {
  const freed = [];
  for (const tx of listOf(state.txs)) {
    if (!isObject(tx) || tx.source === 'manual') continue;
    const streamId = claims.get(tx.id);
    if (streamId !== undefined) {
      tx.streamId = streamId;
      tx.review = false;
    } else if (tx.streamId != null) {
      tx.streamId = null;
      if (typeof tx.id === 'string') freed.push(tx.id);
    }
  }
  if (freed.length) reclassify(state, freed);
}

/* ------------------------------------------------------------------- habit */

/** The first day the bank reported anything: history begins there. */
function firstHistoryDay(state) {
  let first = null;
  for (const tx of listOf(state.txs)) {
    if (!isObject(tx) || tx.source === 'manual' || tx.kind === 'decline' || !isYmd(tx.day)) continue;
    if (first === null || tx.day < first) first = tx.day;
  }
  return first;
}

function isBye(state, day) {
  const days = isObject(state.days) ? state.days : {};
  return Object.hasOwn(days, day) && isObject(days[day]) && !!days[day].bye;
}

function meanConv(rounds) {
  return rounds.length ? roundCents(rounds.reduce((total, played) => total + played.conv, 0) / rounds.length) : 0;
}

/** Points the rounds would have scored against these lines (ARCHITECTURE 4.6). */
function scoreOf(rounds, habit, winLine) {
  const lossLine = Math.ceil(habit / DOLLAR) * DOLLAR;
  let score = 0;
  for (const played of rounds) {
    if (played.bye) score += 0.5;
    else if (played.conv <= winLine) score += 1;
    else if (played.conv <= lossLine) score += 0.5;
  }
  return score;
}

/**
 * The win line (ARCHITECTURE 4.7): among the whole-dollar values from 25% to 75% of habit, the one
 * whose back-tested score is closest to 40%; of equals, the one nearest half of habit, then the lower.
 * A habit too small to hold a whole dollar in that range gets the whole dollar below it.
 */
function winLineFor(habit, rounds) {
  const lowest = Math.ceil(habit * WIN_LOWEST / DOLLAR) * DOLLAR;
  const highest = Math.floor(habit * WIN_HIGHEST / DOLLAR) * DOLLAR;
  if (highest < lowest) return highest;
  const half = Math.min(highest, Math.max(lowest, Math.round(habit / (2 * DOLLAR)) * DOLLAR));
  let best = null;
  for (let line = lowest; line <= highest; line += DOLLAR) {
    const miss = rounds.length ? Math.abs(scoreOf(rounds, habit, line) / rounds.length - TARGET_SCORE) : 0;
    const shift = Math.abs(line - half);
    if (!best || miss < best.miss || (miss === best.miss && shift < best.shift)) best = { line, miss, shift };
  }
  return best.line;
}

function fromOf(segment) {
  return isObject(segment) && typeof segment.from === 'string' ? segment.from : '';
}

/* ------------------------------------------------------------------ sweeps */

/**
 * The moves that could carry out the sweep offered for a week (ARCHITECTURE 4.8): posted in the seven
 * days after it, not part of the Book and not already counted as a sweep. Oldest first.
 */
function sweepMovesAfter(ctx, sweeps, weekOf) {
  const from = addDays(weekOf, WEEK_DAYS);
  const to = addDays(from, WEEK_DAYS - 1);
  const used = new Set(sweeps.filter(isObject).map((sweep) => sweep.txId).filter((id) => id != null));
  return ctx.rows
    .filter((tx) => tx.day >= from && tx.day <= to && !used.has(tx.id) && !used.has(tx.pairId) && isSweepMove(ctx, tx))
    .sort(byDay);
}

/** The earliest move of at least 90% of the offer; of several on that day, the one nearest the offer. */
function moveCovering(moves, amount) {
  let best = null;
  for (const tx of moves) {
    if (tx.amount < SWEEP_SHARE * amount || (best && tx.day > best.day)) continue;
    if (!best || Math.abs(tx.amount - amount) < Math.abs(best.amount - amount)) best = tx;
  }
  return best;
}

/**
 * A posted card payment, or a transfer into a reserve account. Where both legs are linked accounts the
 * leg leaving cash stands for the move; the arriving leg does only when the other side is not linked.
 */
function isSweepMove(ctx, tx) {
  if (tx.pending || tx.recurringId != null) return false;
  const account = ctx.accounts.get(tx.accountId);
  const leg = tx.pairId ? ctx.byId.get(tx.pairId) || null : null;
  const other = leg ? ctx.accounts.get(leg.accountId) : null;
  if (leg && leg.recurringId != null) return false;
  if (tx.flow === 'out') {
    if (groupOf(account) !== 'cash') return false;
    if (tx.kind === 'payment') return leg ? groupOf(other) === 'card' : tx.category === 'card_payment';
    return tx.kind === 'transfer' && isReserve(other) && !isReserve(account);
  }
  if (leg) return false;
  if (tx.kind === 'payment') return groupOf(account) === 'card';
  return tx.kind === 'transfer' && isReserve(account);
}

function isReserve(account) {
  return !!account && groupOf(account) === 'cash' && !!account.reserve;
}

/* ------------------------------------------------------------ small helpers */

function isObject(x) {
  return x !== null && typeof x === 'object';
}

function listOf(x) {
  return Array.isArray(x) ? x : [];
}

/** A list of the document, created when it is missing so there is somewhere to write. */
function listIn(state, key) {
  if (!Array.isArray(state[key])) state[key] = [];
  return state[key];
}

/** The rollover hour as the ledger reads it: midnight when it is not set or is not an hour of the day. */
function rolloverOf(state) {
  const hour = isObject(state.settings) ? state.settings.rolloverHour : null;
  return Number.isFinite(hour) && hour >= 0 && hour < 24 ? hour : 0;
}
