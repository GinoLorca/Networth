/**
 * The four-factor position assessment and the coach's notes. See ARCHITECTURE.md section 8.
 * Every function takes `opts.words`, the words of the interface ('chess' when absent, or 'finance': words.js), and
 * writes its titles, labels, sentences and calls to action in them.
 * Pure. Imports: schema, dates, money, ledger, cards, book, annotate, merge, words.
 */

import { ACCOUNT_TYPES, CADENCES, accountLabel, categoryLabel, hasLeftFeed, isGone } from './schema.js';
import { addDays, addMonthsYm, diffDays, endOfMonth, fmtDate, fmtMonth, gameDay, isYmd, minYmd, monthOf, parts, startOfMonth } from './dates.js';
import { MINUS, fmt, fmtSigned, roundCents } from './money.js';
import { emptiedStreams, makeLedger } from './ledger.js';
import { PACE_FROM_DAY, allCardsMonths, cardsNow, firstTransactionDay, historyDays as daysOnRecord } from './cards.js';
import { annualCost, bookTotals, renewals } from './book.js';
import { reviewRounds } from './annotate.js';
import { absentUntil } from './merge.js';
import { evalName, phrase, say, wordsMode } from './words.js';

/** Evaluation symbols, best to worst, plus 'unclear'. The UI draws each as an SVG glyph. */
export const SYMBOLS = ['winning', 'clear_plus', 'slight_plus', 'equal', 'slight_minus', 'clear_minus', 'losing', 'unclear'];

/** Plain names for the symbols, in Chess words; evalName(symbol, mode) names them in either (words.js). */
export const SYMBOL_LABELS = Object.fromEntries(SYMBOLS.map((symbol) => [symbol, evalName(symbol, 'chess')]));

const UNCLEAR = 'unclear';
const EQUAL_INDEX = SYMBOLS.indexOf('equal');
const WORST_INDEX = SYMBOLS.indexOf('losing');

/** The order factors are named in; it also settles which of two equally distant factors is named. */
const FACTOR_ORDER = ['material', 'time', 'structure', 'initiative'];
const WEIGHTS = { time: 35, structure: 25, material: 20, initiative: 20 };
/** How a factor stands, ahead / level / behind, in the verdict's sentence (words.js 'assess.standing.*'). */
const STANDING = ['ahead', 'level', 'behind'];

const MATERIAL_DAYS = 30;
const MIN_HISTORY_DAYS = 14;
/** The approximately sign an estimated amount carries directly before it in a sentence. */
const APPROX = '≈';
/** A percentage whose magnitude is over this is never printed. */
const MAX_PERCENT = 999;
/** Material steps: percent of a month of take-home pay, and cents when no pay is detected. */
const MATERIAL_SHARES = [30, 15, 4];
const MATERIAL_AMOUNTS = [120000, 60000, 15000];
/** Runway in days below which each symbol applies; at 180 days and beyond the time factor is winning. */
const RUNWAY_STEPS = [[7, 'clear_minus'], [14, 'slight_minus'], [30, 'equal'], [90, 'slight_plus'], [180, 'clear_plus']];
/** Two falling months that cut the card balance by this percent together are a clear advantage. */
const DEEP_CUT_PERCENT = 10;
/** A month on pace to end higher by more than this percent of where it began costs one step. */
const PACE_PERCENT = 2;
/** Retention steps, percent of what was earned (pay and other income — never the money kept against habit). */
const RETENTION_STEPS = [[20, 'clear_plus'], [8, 'slight_plus'], [0, 'equal'], [-10, 'slight_minus']];
const MIN_MONTH_DAYS = 3;

const NOTE_LIMIT = 110;
/** The notes about one account that stopped reporting say what it does to net worth and what to do: they run longer. */
const ACCOUNT_NOTE_LIMIT = 300;
/**
 * An everyday account is quiet when the last good reading is more than this many days later than its balance. The longest
 * a balance stands still by itself is a holiday weekend: from the Wednesday before a Thursday holiday to the next Tuesday
 * morning it is 6 days old.
 */
const QUIET_DAYS = 7;
const DAY_MS = 24 * 3600 * 1000;
const DEFAULT_NOTES = 3;
/** A note is shown for this many days from its first, then rests until NOTE_REST_DAYS after that first day. */
const NOTE_RUN_DAYS = 3;
const NOTE_REST_DAYS = 14;
/** The bank-link and old-data notes, which never rest. */
const PINNED_KEYS = new Set(['relink', 'sync-error', 'bank-problem', 'stale', 'quiet', 'leaving']);
/** Something that happened this recently is news. */
const NEWS_DAYS = 14;
const RENEWAL_DAYS = 21;
const REVIEW_DAYS = 90;
const FIRST_WEEK = 7;
/** Past this many days a day is written with its year. */
const FAR_DAYS = 180;
const DUE_WINDOW_DAYS = 14;
const BILL_LAPSE_PERIODS = 1.5;
const MAX_NAME = 24;
const HOUR_MS = 3600000;
const BRIDGE_URL = 'https://bridge.simplefin.org/';

/*
 * How the specification is read where it leaves a choice:
 *  - Material: history begins on the day of the earliest bank transaction (cards.firstTransactionDay);
 *    the change is the plain difference of smoothed net worth over 30 days, revaluations included,
 *    against a month of pay from every active stream that has a cadence.
 *  - Structure: with one complete month, lower is a slight advantage, higher slightly worse, level
 *    equal. A month that ended where it began counts with the net of the two. "The balance" the
 *    current pace is measured against is what the cards owed when the month began.
 *  - The verdict is the weighted mean rounded to the nearest whole step (a half rounds away from equal).
 *  - The document keeps no record of when a Book entry was added, repriced or ended, so those notes
 *    are read from the charges: new = an untouched detected entry whose series was completed by a
 *    charge in the last 14 days and began inside the history; price change = a charge in the last 14
 *    days that differs from two equal charges before it; ended = an inactive detected entry that
 *    passed 1.5 periods without a charge in the last 14 days.
 *  - A reserve milestone is news when the reserve was below it 14 days ago.
 *  - In the first 7 days of a month the card note is last month's verdict; after that, this month's pace.
 */

/**
 * @typedef {Object} Factor
 * @property {'material'|'time'|'structure'|'initiative'} key
 * @property {string} title        'Material' | 'Time' | 'Structure' | 'Initiative'
 * @property {string} symbol       one of SYMBOLS
 * @property {string} label        SYMBOL_LABELS[symbol]
 * @property {string} sentence     one plain sentence with at least one number or date; money formatted with money.fmt
 * @property {boolean} [timeTrouble]  on the time factor only
 */

/**
 * @typedef {Object} Assessment
 * @property {Factor} material     30-day change of smoothed net worth against a month of take-home pay:
 *                                 >= +30% winning (only when liquid > 0), >= +15% clear_plus, >= +4% slight_plus,
 *                                 > −4% equal, > −15% slight_minus, else clear_minus; unclear with under 14 days of
 *                                 history; when no pay is detected use absolute thresholds of $1,200 / $600 / $150.
 * @property {Factor} time         shortfall before payday -> losing; runway < 7 days -> clear_minus; < 14 slight_minus;
 *                                 < 30 equal; < 90 slight_plus; < 180 clear_plus; else winning; unclear when burn is
 *                                 unknown. timeTrouble = clock.trouble.
 * @property {Factor} structure    no card debt -> clear_plus. Else from the last two COMPLETE months of all cards:
 *                                 both ended lower -> slight_plus (clear_plus when the two together cut the balance by
 *                                 10% or more); one lower, one higher -> equal when the net is lower, slight_minus when
 *                                 the net is higher; both higher -> clear_minus. Then one step worse when the current
 *                                 month is on pace to end higher by more than 2% of the balance. unclear with no
 *                                 complete month.
 * @property {Factor} initiative   month-to-date retention (kept / earned): >= 20% clear_plus, >= 8% slight_plus,
 *                                 >= 0 equal, >= −10% slight_minus, else clear_minus; unclear when nothing was earned
 *                                 this month or the month is under 3 days old.
 * @property {string} symbol       the overall verdict: weighted mean of the four (winning +3 … losing −3; unclear factors
 *                                 are left out and the weights renormalised; time 35%, structure 25%, material 20%,
 *                                 initiative 20%) mapped back to a symbol; 'unclear' when every factor is unclear.
 * @property {string} label
 * @property {string} sentence     e.g. "Slightly worse — level on material, short on time." Built from the overall label
 *                                 and the two factors furthest from equal (or "level on …" when they are equal).
 */

/**
 * @param {object} state
 * @param {number} nowMs
 * @param {{ ledger?: object }} [opts]  ledger: one made by makeLedger for the same document and time, used instead of building another
 * @returns {Assessment}
 */
export function assess(state, nowMs, opts) {
  const view = openView(state, nowMs, opts);
  const factors = {
    material: materialFactor(view),
    time: timeFactor(view),
    structure: structureFactor(view),
    initiative: initiativeFactor(view),
  };
  const symbol = verdictSymbol(factors);
  return { ...factors, symbol, label: evalName(symbol, view.words), sentence: verdictSentence(symbol, factors, view.words) };
}

/**
 * @typedef {Object} Note
 * @property {string} key       stable identity for de-duplication (e.g. 'relink', 'due:rec_ab12:2026-06-01', 'target:cafe:2026-06')
 * @property {number} priority  higher shows first
 * @property {string} text      under 110 characters; a number or a date in every one; annotates the move, never the player
 * @property {{ label: string, href?: string, action?: string, data?: Object<string, string> }|null} cta
 *           optional call to action: a hash link (href, e.g. '#/settings') or a registered action name with data
 */

/**
 * Candidate coach's notes, highest priority first, at most `limit` (default 3).
 * Repetition rule: meta.notesSeen[key] is the game day a note was FIRST shown in its current run (the
 * CALLER records it once when it displays a note, and drops entries older than 14 days — this function
 * never mutates state). A note stays eligible on the day it was first shown and the two days after it
 * (so it does not vanish while the owner is reading), and is then suppressed until 14 days after that
 * first day. The bank-link and old-data notes are never suppressed. What concerns one account is in accountNotes.
 * Candidates, roughly in priority order:
 *  - the bank link needs attention (sync.status 'relink' or 'error', or sync.problems) — never suppressed
 *  - bank data is old (position freshness 'aging' / 'old') — never suppressed
 *  - a shortfall before payday: "$212.40 on the clock, ≈$640.00 due before Fri Jun 12." (what has not posted carries ≈, ruling T2)
 *  - a Book charge past its day that has not posted (clock.due[].overdue)
 *  - pay that stopped: "No regular deposit from {name} since {date}." (position.lapsedPay; streams counted on arrival too, ruling T4)
 *  - a sweep is open: "Last week you kept $47 against habit. Move it to the card."
 *  - a business purchase's return check is due
 *  - new in the Book / a price change / an entry that seems to have ended
 *  - a renewal within 21 days (quarterly or longer)
 *  - card pace this month; last month's card verdict in the first week of a month
 *  - interest and fees charged last month
 *  - a category target: "Cafes: $38.60 in June against a $150 target. May finished at $212.80."
 *  - stacked stops this month
 *  - a reserve milestone reached
 *  - the scale of the game: "A perfect month in the daily game is worth $410. Cards took $2,300 in new charges last month."
 *  - moves waiting for a purpose (review queue)
 *  - no regular pay detected yet (smoothing is off and the document holds no regular stream at all; when the
 *    owner counts pay on arrival nothing is said: pay is counted when it arrives, by their own setting)
 * @param {object} state
 * @param {number} nowMs
 * @param {{ limit?: number, ledger?: object }} [opts]
 * @returns {Note[]}
 */
export function coachNotes(state, nowMs, opts) {
  const view = openView(state, nowMs, opts);
  const asked = isObject(opts) ? opts.limit : undefined;
  const limit = Number.isFinite(asked) ? Math.max(0, Math.floor(asked)) : DEFAULT_NOTES;
  const seen = isObject(view.doc.meta) && isObject(view.doc.meta.notesSeen) ? view.doc.meta.notesSeen : {};
  const link = linkNote(view);
  const candidates = [
    link,
    link && link.key !== 'bank-problem' ? null : staleNote(view),
    shortfallNote(view),
    overdueNote(view),
    ...lapsedPayNotes(view),
    sweepNote(view),
    paybackNote(view),
    ...bookNotes(view),
    renewalNote(view),
    cardNote(view),
    interestNote(view),
    targetNote(view),
    stackedNote(view),
    reserveNote(view),
    scaleNote(view),
    reviewNote(view),
    noPayNote(view),
  ];
  return candidates
    .filter((candidate) => candidate && !isResting(candidate.key, seen, view.today))
    .sort((a, b) => b.priority - a.priority)
    .slice(0, limit);
}

/**
 * The notes about single bank accounts, gravest first; the Board sets them under net worth, whose figure they are about,
 * apart from the coach's notes. They rest by the same rule, except the two the owner can still act on:
 *  - an everyday account's balance has stopped while the feed as a whole answers (quietNote) — never suppressed
 *  - an account was missing from the last readings and is about to stop counting (leavingNote) — never suppressed
 *  - an account stopped counting because its bank link no longer carries it (goneNote)
 *  - an account came back (backNotes)
 * While the link itself is broken or revoked the first two are not said: linkNote speaks for every account.
 * @param {object} state
 * @param {number} nowMs
 * @param {{ ledger?: object, words?: string }} [opts]
 * @returns {Note[]}
 */
export function accountNotes(state, nowMs, opts) {
  const view = openView(state, nowMs, opts);
  const seen = isObject(view.doc.meta) && isObject(view.doc.meta.notesSeen) ? view.doc.meta.notesSeen : {};
  const link = linkNote(view);
  const answering = !link || link.key === 'bank-problem';
  return [answering ? quietNote(view) : null, answering ? leavingNote(view) : null, goneNote(view), ...backNotes(view)]
    .filter((candidate) => candidate && !isResting(candidate.key, seen, view.today));
}

/**
 * The month-end summary for a completed (or current) month, in this fixed order of importance:
 * card verdict, cash change, score, annotation counts, best move, costliest move.
 * @param {object} state
 * @param {string} ym
 * @param {number} nowMs
 * @param {{ ledger?: object }} [opts]
 * @returns {{ ym: string, complete: boolean,
 *             card: { change: number, start: number, end: number, sentence: string }|null,
 *             cash: { change: number, sentence: string },
 *             netWorth: { change: number, sentence: string },
 *             score: { score: number, played: number, black: { score: number, played: number }, white: { score: number, played: number }, kept: number, perfect: number, estimated: boolean },
 *             // estimated: a counted round of the month is in pencil (provisional) or in progress (live), so `kept` is shown as ≈
 *             review: object,   // annotate.reviewRounds(...)
 *             scale: string }}  // the scale sentence
 */
export function monthReview(state, ym, nowMs, opts) {
  const view = openView(state, nowMs, opts);
  const table = view.ledger.monthTable(ym);
  const known = isYm(ym);
  return {
    ym,
    complete: known && ym < view.month,
    card: known ? cardReview(view, ym) : null,
    cash: known ? cashReview(view, ym) : { change: 0, sentence: '' },
    netWorth: known ? netWorthReview(view, ym) : { change: 0, sentence: '' },
    score: {
      score: table.score, played: table.played,
      black: { ...table.black }, white: { ...table.white },
      kept: table.kept, perfect: table.perfect,
      estimated: listOf(table.rounds).some((round) => isObject(round) && (round.status === 'live'
        || (round.status === 'provisional' && round.result !== null))),
    },
    review: reviewRounds(table.rounds, { sweepTxIds: sweepIdsOf(view.doc), words: view.words }),
    scale: known ? scaleSentences(view, ym, ym, monthSpan(view, ym)).join(' ') : '',
  };
}

/* -------------------------------------------------------------------- view */

/** What one query needs, read once: the document, its ledger, today, and the card figures on first use. */
function openView(state, nowMs, opts) {
  const doc = isObject(state) ? state : {};
  const ledger = isObject(opts) && isObject(opts.ledger) ? opts.ledger : makeLedger(doc, nowMs);
  const shared = { ledger };
  return {
    doc,
    ledger,
    now: Number.isFinite(nowMs) ? nowMs : 0,
    today: ledger.today,
    month: monthOf(ledger.today),
    firstDay: firstTransactionDay(doc),
    words: wordsMode(isObject(opts) ? opts.words : undefined),
    cards: once(() => cardsNow(doc, nowMs, shared)),
    cardMonths: (months) => allCardsMonths(doc, months, nowMs, shared),
    recentCardMonths: once(() => allCardsMonths(doc, 3, nowMs, shared)),
  };
}

/** Days on record: from the first transaction's day through today, both included; 0 when there is none. */
function historyDays(view) {
  return daysOnRecord(view.doc, view.today);
}

/** "≈" when the smoothed net worth holds an estimate (pay or bills counted day by day, or a move not yet at the bank). */
function approxOf(view) {
  const position = view.ledger.position();
  return position.smoothing || position.provisional > 0 ? APPROX : '';
}

function factor(view, key, symbol, sentence) {
  return { key, title: phrase('assess.factor.' + key, view.words), symbol, label: evalName(symbol, view.words), sentence };
}

/* ---------------------------------------------------------------- material */

function materialFactor(view) {
  // The rule needs MIN_HISTORY_DAYS completed days, so it is met from day MIN_HISTORY_DAYS + 1 on record.
  const history = historyDays(view);
  if (history <= MIN_HISTORY_DAYS) {
    return factor(view, 'material', UNCLEAR, countOf(history, 'day') + ' on record so far; the 30-day change in net worth is read from day '
      + (MIN_HISTORY_DAYS + 1) + ' on record.');
  }
  const rows = view.ledger.closes(addDays(view.today, -MATERIAL_DAYS), view.today);
  const change = rows.length ? rows[rows.length - 1].smooth - rows[0].smooth + departedBetween(view, rows[0].day, rows[rows.length - 1].day) : 0;
  const pay = monthlyPay(view);
  const span = history <= MATERIAL_DAYS ? 'in the ' + history + ' days on record' : 'in the last ' + MATERIAL_DAYS + ' days';
  // A difference of two smoothed closes is computed, not reported: it carries the sign when an estimate is in it.
  const moved = 'Net worth moved ' + approxOf(view) + fmtSigned(change) + ' ' + span;
  const position = view.ledger.position();
  const { liquid } = position;
  if (pay > 0) {
    const symbol = materialSymbol(change * 100, MATERIAL_SHARES.map((share) => share * pay), liquid);
    // A share over 999% says nothing about a month of pay: the clause is dropped.
    const share = percentOf(change, pay);
    return factor(view, 'material', symbol, moved + (share === null ? '.' : ', about ' + share + ' of a month of take-home pay.'));
  }
  const onArrival = hasRegularPay(view.doc) && !listOf(position.lapsedPay).length;
  return factor(view, 'material', materialSymbol(change, MATERIAL_AMOUNTS, liquid),
    moved + (onArrival ? phrase('assess.material.onArrival', view.words) : '; no regular pay is detected to measure it against.'));
}

function materialSymbol(value, [high, middle, low], liquid) {
  if (value >= high) return liquid > 0 ? 'winning' : 'clear_plus';
  if (value >= middle) return 'clear_plus';
  if (value >= low) return 'slight_plus';
  if (value > -low) return 'equal';
  return value > -middle ? 'slight_minus' : 'clear_minus';
}

/**
 * A month of take-home pay, in whole cents: what the pay streams bring in (ledger.payStreams():
 * scheduled, not lapsed, and counted day by day or worth $200.00 a month). A stream whose deposits
 * stopped, or 20 cents of monthly interest, is never "a month of take-home pay"; with none this is 0.
 */
function monthlyPay(view) {
  const hidden = hiddenAccountIds(view.doc);
  const streams = typeof view.ledger.payStreams === 'function' ? listOf(view.ledger.payStreams()) : [];
  let perYear = 0;
  for (const stream of streams) {
    if (!isObject(stream) || !stream.active || !hasCadence(stream) || !positive(stream.amount) || hidden.has(stream.accountId)) continue;
    perYear += stream.amount * CADENCES[stream.cadence].perYear;
  }
  return roundCents(perYear / 12);
}

/**
 * True when the document holds a salary-like stream: one that accrues, or one the owner set to count on arrival. A
 * stream that holds no deposit while its payer's are on record is not one (ledger emptiedStreams: it gives no pay).
 */
function hasRegularPay(doc) {
  const emptied = emptiedStreams(doc);
  return listOf(doc.streams).some((stream) => isObject(stream) && stream.active && hasCadence(stream) && !emptied.has(stream.id)
    && (stream.accrue || (Array.isArray(stream.locks) && stream.locks.includes('accrue'))));
}

/* -------------------------------------------------------------------- time */

function timeFactor(view) {
  const clock = view.ledger.clock();
  return { ...factor(view, 'time', timeSymbol(clock), timeSentence(clock, view.words)), timeTrouble: !!clock.trouble };
}

function timeSymbol(clock) {
  if (clock.shortfall > 0) return 'losing';
  if (clock.runwayDays === null) return UNCLEAR;
  const step = RUNWAY_STEPS.find(([days]) => clock.runwayDays < days);
  return step ? step[1] : 'winning';
}

function timeSentence(clock, words) {
  if (clock.shortfall > 0) {
    // With nothing due, a shortfall is cash below zero: say that nothing is due, not an estimated zero.
    if (!(clock.dueTotal > 0)) {
      const tail = isYmd(clock.payAwaited) ? ' ' + payAwaitedSentence(clock)
        : clock.nextPayday !== null && clock.nextPayday === clock.dueUntil ? ' Payday is today.' : '';
      return 'Cash on hand is ' + fmt(clock.cash) + '; nothing is due ' + dueWindow(clock) + '.' + tail;
    }
    return 'Cash on hand is ' + fmt(clock.cash) + '; ' + APPROX + fmt(clock.dueTotal) + ' is due ' + dueWindow(clock) + ', '
      + APPROX + fmt(clock.shortfall) + ' more than the cash.';
  }
  if (clock.runwayDays === null) return say('assess.time.noBurn', words, { cash: fmt(clock.cash) });
  const runway = 'Cash of ' + fmt(clock.cash) + ' covers ' + runwayWords(clock.runwayDays) + ' at ' + fmt(clock.burn) + ' a day';
  // Ruling T1: a paycheck awaited is named in its own sentence, and today is never called the next payday.
  if (isYmd(clock.payAwaited)) return runway + '. ' + payAwaitedSentence(clock);
  if (clock.nextPayday === null) return runway + '.';
  if (clock.nextPayday === clock.dueUntil) return runway + '. Payday is today.';
  return runway + '; the next payday is ' + fmtDate(clock.nextPayday, 'dowshort') + '.';
}

/** "Pay expected Fri, Jun 19 is not on the bank’s record yet." (ruling T1; never "has not arrived"). */
function payAwaitedSentence(clock) {
  return 'Pay expected ' + fmtDate(clock.payAwaited, 'dowshort') + " is not on the bank’s record yet.";
}

/**
 * The due window in words (ruling T1): "today" when the window is today alone (the payday itself and
 * the two grace days), "through {dueUntil}" from the third day of a wait, "before {nextPayday}" otherwise.
 */
function dueWindow(clock) {
  if (isYmd(clock.dueUntil) && (clock.nextPayday === clock.dueUntil || (isYmd(clock.payAwaited) && clock.dueUntil <= clock.nextPayday))) return 'today';
  if (isYmd(clock.payAwaited) && isYmd(clock.dueUntil)) return 'through ' + fmtDate(clock.dueUntil, 'dowshort');
  return clock.nextPayday === null ? 'in the next ' + DUE_WINDOW_DAYS + ' days' : 'before ' + fmtDate(clock.nextPayday, 'dowshort');
}

function runwayWords(days) {
  return days < 1 ? 'under 1 day' : 'about ' + countOf(days, 'day');
}

/* --------------------------------------------------------------- structure */

function structureFactor(view) {
  const { owed } = view.cards();
  if (!(owed > 0)) return factor(view, 'structure', 'clear_plus', 'No card balance is carried as of ' + fmtDate(view.today, 'short') + '.');
  const months = view.recentCardMonths();
  const current = months.find((row) => row.current) || null;
  const complete = months.filter((row) => !row.current && row.complete).slice(-2);
  if (!complete.length) {
    return factor(view, 'structure', UNCLEAR, 'Card balance is ' + fmt(owed) + ' as of ' + fmtDate(view.today, 'short')
      + '; its direction is read after 1 complete month of history.');
  }
  // No pace is read before day 7 of the month (cards.js): the sentence says so and the symbol rests on the complete months.
  const read = current !== null && current.pace !== null;
  const rising = read && current.pace * 100 > PACE_PERCENT * current.start;
  const direction = cardDirection(complete);
  const ended = complete.map((row) => fmtMonth(row.ym, 'name') + ' ' + changeWords(row.change)).join(' and ');
  const pace = current === null ? ''
    : !read ? '; a pace for ' + fmtMonth(current.ym, 'name') + ' is read from day ' + PACE_FROM_DAY + ' of the month'
    : '; ' + fmtMonth(current.ym, 'name') + ' is on pace to end ' + paceWords(current.pace) + afterScheduled(current, view.words);
  return factor(view, 'structure', rising ? oneStepWorse(direction) : direction, 'Card balance ended ' + ended + pace + '.');
}

/** Where one or two complete months, oldest first, say the card balance is heading. */
function cardDirection(complete) {
  const changes = complete.map((row) => row.change);
  const net = changes.reduce((total, change) => total + change, 0);
  if (changes.length === 1) return net < 0 ? 'slight_plus' : net > 0 ? 'slight_minus' : 'equal';
  if (changes.every((change) => change < 0)) {
    return -net * 100 >= DEEP_CUT_PERCENT * complete[0].start ? 'clear_plus' : 'slight_plus';
  }
  if (changes.every((change) => change > 0)) return 'clear_minus';
  return net > 0 ? 'slight_minus' : 'equal';
}

function oneStepWorse(symbol) {
  return SYMBOLS[Math.min(SYMBOLS.indexOf(symbol) + 1, WORST_INDEX)];
}

/** "$45.00 higher" / "$45.00 lower" / "where it began". */
function changeWords(change) {
  if (change === 0) return 'where it began';
  return fmt(Math.abs(change)) + (change > 0 ? ' higher' : ' lower');
}

/** A pace is a projection: "≈$45.00 higher" / "≈$45.00 lower" / "where it began". */
function paceWords(change) {
  return change === 0 ? changeWords(change) : APPROX + changeWords(change);
}

/** The same, against the start of the month: "≈$45.00 higher than it began". */
function paceAgainstStart(change) {
  return change === 0 ? changeWords(change) : paceWords(change) + ' than it began';
}

/** ", after $460.00 in payments the Book still schedules" when the projection takes some off; else "". */
function afterScheduled(row, words) {
  return positive(row.scheduled) ? say('assess.afterScheduled', words, { amount: APPROX + fmt(row.scheduled) }) : '';
}

/** The same, against the start of the month: "$45.00 higher than it began". */
function againstStart(change) {
  return change === 0 ? changeWords(change) : changeWords(change) + ' than it began';
}

/* -------------------------------------------------------------- initiative */

function initiativeFactor(view) {
  const month = view.ledger.retention(view.today);
  const name = fmtMonth(month.ym, 'name');
  if (month.days < MIN_MONTH_DAYS) {
    return factor(view, 'initiative', UNCLEAR, say('assess.initiative.young', view.words, { month: name, age: countOf(month.days, 'day'), day: MIN_MONTH_DAYS }));
  }
  if (!(month.earned > 0)) {
    return factor(view, 'initiative', UNCLEAR, say('assess.initiative.none', view.words, { month: name, date: fmtDate(view.today, 'short') }));
  }
  const step = RETENTION_STEPS.find(([percent]) => month.kept * 100 >= percent * month.earned);
  const share = percentOf(month.kept, month.earned, true);
  // With pay and bills counted day by day both sums are accruals, and a tapped-in move not yet at the
  // bank makes "kept" one too: an estimate is marked as one in prose as well (ARCHITECTURE 10).
  const position = view.ledger.position();
  const accrued = !!position.smoothing;
  const pencil = accrued || position.provisional > 0;
  return factor(view, 'initiative', step ? step[1] : 'clear_minus',
    say('assess.initiative.read', view.words, {
      month: name, earned: (accrued ? '≈' : '') + fmt(month.earned), kept: (pencil ? '≈' : '') + fmtSigned(month.kept),
      share: share === null ? '' : ', ' + share,
    }));
}

/* ----------------------------------------------------------------- verdict */

function scoreOf(symbol) {
  return EQUAL_INDEX - SYMBOLS.indexOf(symbol);
}

function verdictSymbol(factors) {
  let total = 0;
  let weight = 0;
  for (const key of FACTOR_ORDER) {
    if (factors[key].symbol === UNCLEAR) continue;
    total += WEIGHTS[key] * scoreOf(factors[key].symbol);
    weight += WEIGHTS[key];
  }
  if (!weight) return UNCLEAR;
  const mean = total / weight;
  return SYMBOLS[EQUAL_INDEX - Math.sign(mean) * Math.floor(Math.abs(mean) + 0.5)];
}

function verdictSentence(symbol, factors, words) {
  const read = FACTOR_ORDER.filter((key) => factors[key].symbol !== UNCLEAR);
  if (!read.length) return evalName(symbol, words) + ' — no factor can be read yet.';
  const furthest = read
    .slice()
    .sort((a, b) => Math.abs(scoreOf(factors[b].symbol)) - Math.abs(scoreOf(factors[a].symbol)))
    .slice(0, 2);
  const named = FACTOR_ORDER.filter((key) => furthest.includes(key)).map((key) => {
    const score = scoreOf(factors[key].symbol);
    return phrase('assess.standing.' + key + '.' + STANDING[score > 0 ? 0 : score === 0 ? 1 : 2], words);
  });
  return evalName(symbol, words) + ' — ' + named.join(', ') + '.';
}

/* ------------------------------------------------------------ coach's notes */

/**
 * A note from its sentences. Sentences are dropped from the end until the text is under the limit;
 * a first sentence still too long (an unusually large figure) is cut.
 */
function note(key, priority, sentences, cta, limit = NOTE_LIMIT) {
  const kept = sentences.filter(Boolean);
  while (kept.length > 1 && kept.join(' ').length >= limit) kept.pop();
  const text = kept.join(' ');
  return { key, priority, text: text.length < limit ? text : text.slice(0, limit - 2).trimEnd() + '…', cta: cta || null };
}

/** True while a note that has had its run waits out the rest of its 14 days. */
function isResting(key, seen, today) {
  if (PINNED_KEYS.has(key) || !Object.hasOwn(seen, key) || !isYmd(seen[key])) return false;
  const age = diffDays(seen[key], today);
  return age >= NOTE_RUN_DAYS && age < NOTE_REST_DAYS;
}

function go(label, href) {
  return { label, href };
}

function openSheet(label, sheet, id) {
  return { label, action: 'app.sheet', data: id === undefined ? { sheet } : { sheet, id } };
}

/** The bank link: revoked, failing, or a connection the provider reports as broken — the first that applies. */
function linkNote(view) {
  const sync = isObject(view.doc.sync) ? view.doc.sync : {};
  const asOf = Number.isFinite(sync.lastOk) ? fmtDate(dayOfTime(view, sync.lastOk), 'dowshort') : null;
  if (sync.status === 'relink') {
    const first = asOf ? 'The bank link was revoked; figures are as of ' + asOf + '.' : 'The bank link was revoked before a 1st sync completed.';
    return note('relink', 100, [first, 'Link again to resume.'], go('Link again', '#/settings'));
  }
  if (sync.status === 'error') {
    const first = asOf ? 'The last bank sync did not complete; figures are as of ' + asOf + '.' : 'The 1st bank sync did not complete.';
    return note('sync-error', 100, [first, 'The next open tries again.'], go('Bank link', '#/settings'));
  }
  const problems = listOf(sync.problems).filter(isObject).length;
  if (!problems) return null;
  const first = problems === 1 ? '1 bank connection reports a problem at SimpleFIN Bridge.' : problems + ' bank connections report a problem at SimpleFIN Bridge.';
  return note('bank-problem', 100, [first, 'It is fixed there, not here.'], go('Open SimpleFIN Bridge', BRIDGE_URL));
}

function staleNote(view) {
  const position = view.ledger.position();
  if (position.freshness !== 'aging' && position.freshness !== 'old') return null;
  const hours = Math.floor((view.now - position.syncedAt) / HOUR_MS);
  const age = hours < 48 ? hours + ' hours' : Math.round(hours / 24) + ' days';
  return note('stale', 95, [
    'Bank data is as of ' + fmtDate(dayOfTime(view, position.syncedAt), 'dowshort') + ', about ' + age + ' old.',
    'Net worth holds still until the next sync.',
  ], { label: 'Check the bank', action: 'app.refresh' });
}

/* ----------------------------------------------- an account that stops reporting */

/** The bank accounts the owner has not left out. */
function shownBankAccounts(view) {
  return listOf(view.doc.accounts).filter((account) => isObject(account) && account.source === 'bank' && !account.hidden);
}

/** Does a problem the provider reported name this account or its connection? */
function isReported(view, account) {
  const ext = isObject(account.ext) ? account.ext : {};
  const sync = isObject(view.doc.sync) ? view.doc.sync : {};
  return listOf(sync.problems).filter(isObject).some((p) => (p.accountId ? p.accountId === ext.id : !!p.connId && p.connId === ext.conn));
}

/** Is the last good reading of the bank more than QUIET_DAYS later than this account's balance? */
function isQuiet(view, account) {
  const lastOk = isObject(view.doc.sync) ? view.doc.sync.lastOk : null;
  return Number.isFinite(lastOk) && positive(account.asOf) && lastOk - account.asOf > QUIET_DAYS * DAY_MS;
}

function nameOfAccount(view, account) {
  return shortName(accountLabel(account, view.words), view.words);
}

/** "May 21"; with its year once it is long ago. */
function dateOf(view, day) {
  return fmtDate(day, diffDays(day, view.today) > FAR_DAYS ? 'medium' : 'short');
}

/** "A", "A and B", "A, B and 2 more" of the account names. */
function namesOf(items) {
  if (items.length < 3) return items.join(' and ');
  return items[0] + ', ' + items[1] + ' and ' + (items.length - 2) + ' more';
}

/**
 * An everyday account whose balance has stopped while the feed goes on answering: the provider may call its connection
 * sound all the while, so the balance's own date is the evidence. Every day since waits for it (ledger dataStatusOf).
 * Everyday accounts alone: a savings account or a loan can go weeks without a new figure and holds up no day; its age is
 * on Material. None for an account the provider reports a problem with (linkNote speaks), one the last readings did not
 * carry (leavingNote), one left out, or one kept by hand.
 */
function quietNote(view) {
  const quiet = shownBankAccounts(view)
    .filter((account) => account.everyday && !hasLeftFeed(account) && !isObject(account.absent) && isQuiet(view, account) && !isReported(view, account))
    .sort((a, b) => a.asOf - b.asOf);
  if (!quiet.length) return null;
  const since = (account) => nameOfAccount(view, account) + ' since ' + dateOf(view, dayOfTime(view, account.asOf));
  const one = quiet.length === 1;
  return note('quiet', 94, [
    (one ? 'No new balance from ' : quiet.length + ' accounts have sent no new balance: ') + namesOf(quiet.map(since)) + '.',
    'Net worth counts ' + (one ? 'it as it' : 'them as they') + ' stood then.',
    one ? 'Check that bank at SimpleFIN Bridge. If the account is closed, remove it there or choose “Leave it out” here.'
      : 'Check them at SimpleFIN Bridge. If one is closed, remove it there or choose “Leave it out” here.',
  ], openSheet('Open the account', 'account', quiet[0].id), ACCOUNT_NOTE_LIMIT);
}

/**
 * An account the latest readings did not carry, before that is settled (merge.noteAbsence): when its connection is gone
 * too, or its balance had already stopped. Any other absence may be one incomplete answer, and is not spoken of.
 */
function leavingNote(view) {
  const leaving = shownBankAccounts(view)
    .filter((account) => !hasLeftFeed(account) && isObject(account.absent) && Number.isFinite(account.absent.first) && (Number.isFinite(account.absent.cut) || (account.everyday && isQuiet(view, account)))
      && !isReported(view, account));
  if (!leaving.length) return null;
  const day = leaving.map((account) => dayOfTime(view, absentUntil(account.absent))).reduce((a, b) => (a > b ? a : b));
  const one = leaving.length === 1;
  return note('leaving', 94, [
    'The bank link did not carry ' + namesOf(leaving.map((account) => nameOfAccount(view, account))) + ' at the last reading.',
    'If ' + (one ? 'it is' : 'they are') + ' still missing ' + (day > view.today ? 'on ' + fmtDate(day, 'dowshort') : 'at the next one')
      + ', net worth stops counting ' + (one ? 'it.' : 'them.') + ' You need to do nothing.',
  ], openSheet('Open the account', 'account', leaving[0].id), ACCOUNT_NOTE_LIMIT);
}

/**
 * Said once, in the days after it happened: an account stopped counting because its bank link no longer carries it, with
 * the balance that left. What is owed on it may still be owed, and the account's page can count it again; not said when a
 * payment or a transfer of exactly that balance is on the record (ledger departedOf `moved`).
 */
function goneNote(view) {
  const values = new Map(view.ledger.departed().map((one) => [one.id, one]));
  const gone = shownBankAccounts(view).filter((account) => isGone(account) && values.has(account.id)
    && diffDays(dayOfTime(view, account.gone.at), view.today) < NEWS_DAYS);
  if (!gone.length) return null;
  const key = 'gone:' + gone.map((account) => account.id + '@' + dayOfTime(view, account.gone.at)).sort().join(',');
  if (gone.length > 1) {
    return note(key, 93, [
      'The bank link no longer carries ' + gone.length + ' accounts, so net worth stopped counting their last balances: '
        + namesOf(gone.map((account) => nameOfAccount(view, account) + ' ' + fmt(values.get(account.id).value))) + '.',
      'To go on counting one, open its page.',
    ], go(phrase('page.material', view.words), '#/material'), ACCOUNT_NOTE_LIMIT);
  }
  const { value, moved } = values.get(gone[0].id);
  return note(key, 93, [
    'The bank link no longer carries ' + nameOfAccount(view, gone[0]) + ', so net worth stopped counting its last balance, '
      + fmt(value) + ' on ' + dateOf(view, dayOfTime(view, gone[0].asOf)) + '.',
    moved ? '' : value < 0 ? 'If you still owe it, its page can count it again.' : value > 0 ? 'If the money is still there, its page can count it again.' : '',
  ], openSheet('Open the account', 'account', gone[0].id), ACCOUNT_NOTE_LIMIT);
}

/** Said in the days after it happened: an account came back. One the owner had left out stays out, which this says. */
function backNotes(view) {
  return listOf(view.doc.accounts).filter((account) => isObject(account) && account.source === 'bank' && isObject(account.back)
    && Number.isFinite(account.back.at) && !hasLeftFeed(account) && (account.back.out === true) === !!account.hidden
    && diffDays(dayOfTime(view, account.back.at), view.today) < NEWS_DAYS)
    .map((account) => {
      const day = dayOfTime(view, account.back.at);
      const back = nameOfAccount(view, account) + ' came back with the bank reading of ' + dateOf(view, day);
      return note('back:' + account.id + ':' + day, 92, account.hidden
        ? [back + ' and is still left out.', 'To count it, turn off “Leave it out” on its page.']
        : [back + ' and counts again.'], openSheet('Open the account', 'account', account.id), ACCOUNT_NOTE_LIMIT);
    });
}

function shortfallNote(view) {
  const clock = view.ledger.clock();
  if (!(clock.shortfall > 0)) return null;
  return note('shortfall:' + (clock.nextPayday || 'next-' + DUE_WINDOW_DAYS + '-days'), 90, [
    say('assess.shortfall', view.words, {
      cash: fmt(clock.cash), due: clock.dueTotal > 0 ? APPROX + fmt(clock.dueTotal) + ' due' : 'nothing due', window: dueWindow(clock),
    }),
  ], go('What is due', '#/book'));
}

/** Book charges whose day has passed with no charge seen: still owed, and still counted in what is due. */
function overdueNote(view) {
  const late = listOf(view.ledger.clock().due).filter((item) => isObject(item) && item.overdue === true && isYmd(item.day) && positive(item.amount));
  if (!late.length) return null;
  const oldest = late.reduce((first, item) => (item.day < first.day ? item : first), late[0]);
  const cta = go('What is due', '#/book');
  if (late.length === 1) {
    return note('overdue:' + oldest.id + ':' + oldest.day, 88, [
      oldest.name + ': ' + APPROX + fmt(oldest.amount) + ' was due ' + fmtDate(oldest.day, 'dowshort') + ' and has not posted.',
      'It stays in what is due, ' + countOf(Math.max(0, diffDays(oldest.day, view.today)), 'day') + ' on.',
    ], cta);
  }
  const total = late.reduce((sum, item) => sum + Math.round(item.amount), 0);
  return note('overdue:' + oldest.id + ':' + oldest.day, 88, [
    say('assess.overdue.many', view.words, { count: late.length, total: APPROX + fmt(total), date: fmtDate(oldest.day, 'short') }),
  ], cta);
}

/**
 * Pay that stopped: a scheduled stream (counted day by day or on arrival, ruling T4) with no paycheck for more than 1.6 pay
 * periods is no longer counted. The day is its last payday's: a later deposit that is no paycheck does not move it.
 */
function lapsedPayNotes(view) {
  const lapsed = listOf(view.ledger.position().lapsedPay).filter((item) => isObject(item) && isYmd(item.since));
  // A stream counted on arrival has no pay counted day by day: what stops for it is the payday (ruling T4).
  const onArrival = new Set(listOf(view.doc.streams).filter((stream) => isObject(stream) && !stream.accrue).map((stream) => stream.id));
  return lapsed.map((item) => note('pay-lapsed:' + item.id, 85, [
    'No regular deposit from ' + item.name + ' since ' + fmtDate(item.since, 'short') + '.',
    countOf(Math.max(0, diffDays(item.since, view.today)), 'day') + ' on, '
      + (onArrival.has(item.id) ? 'its payday is no longer expected.' : 'its pay is no longer counted.'),
  ], go(phrase('assess.cta.book', view.words), '#/book')));
}

function sweepNote(view) {
  const { sweep } = view.ledger.edge();
  if (!sweep) return null;
  return note('sweep:' + sweep.weekOf, 80, [
    say('assess.sweep.kept', view.words, { amount: fmt(sweep.amount, { decimals: 0 }) }),
    phrase(sweep.target === 'card' ? 'assess.sweep.card' : 'assess.sweep.reserve', view.words),
  ], openSheet(phrase('assess.cta.sweep', view.words), 'sweep'));
}

/** The business purchase whose return check has been due the longest. */
function paybackNote(view) {
  const hidden = hiddenAccountIds(view.doc);
  let due = null;
  for (const tx of listOf(view.doc.txs)) {
    if (!isObject(tx) || tx.kind !== 'spend' || tx.matchId || hidden.has(tx.accountId)) continue;
    if (!isObject(tx.payback) || (tx.payback.outcome != null && tx.payback.outcome !== 'notyet')) continue;
    if (!isYmd(tx.payback.by) || tx.payback.by > view.today || !isYmd(tx.day) || !positive(tx.amount)) continue;
    if (!due || tx.payback.by < due.payback.by) due = tx;
  }
  if (!due) return null;
  return note('payback:' + due.id, 70, [
    'The ' + fmt(due.amount) + ' business purchase of ' + fmtDate(due.day, 'short') + ' was to pay back by ' + fmtDate(due.payback.by, 'short') + '.',
    'Its return check is open.',
  ], openSheet('Answer', 'tx', String(due.id)));
}

/* ---------------------------------------------------------- notes: the Book */

/** At most one note each for an entry that is new, one whose price changed and one that seems to have ended. */
function bookNotes(view) {
  const charges = chargesByEntry(view.doc);
  const entries = listOf(view.doc.recurring).filter((entry) => isObject(entry) && typeof entry.id === 'string' && hasCadence(entry));
  const newest = (found) => found.filter(Boolean).sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0))[0];
  const added = newest(entries.map((entry) => newEntry(view, entry, charges.get(entry.id) || [])));
  const repriced = newest(entries.map((entry) => priceChange(view, entry, charges.get(entry.id) || [])));
  const ended = newest(entries.map((entry) => endedEntry(view, entry)));
  return [added, repriced, ended].filter(Boolean).map((found) => found.note);
}

/** The bank's charges linked to each Book entry, oldest first. */
function chargesByEntry(doc) {
  const byEntry = new Map();
  for (const tx of listOf(doc.txs)) {
    if (!isObject(tx) || tx.recurringId == null || tx.kind === 'decline' || tx.matchId || tx.source === 'manual') continue;
    if (tx.flow === 'in' || !isYmd(tx.day) || !positive(tx.amount)) continue;
    const list = byEntry.get(tx.recurringId);
    if (list) list.push(tx);
    else byEntry.set(tx.recurringId, [tx]);
  }
  for (const list of byEntry.values()) list.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  return byEntry;
}

function isNews(view, day) {
  const age = diffDays(day, view.today);
  return age >= 0 && age < NEWS_DAYS;
}

/** How many charges it takes to detect an entry of this cadence (ARCHITECTURE 6). */
function chargesToDetect(entry, charges) {
  if (CADENCES[entry.cadence].perYear > 12) return 4;
  if (entry.cadence !== 'monthly') return 2;
  return charges.length > 1 && charges[0].amount === charges[1].amount ? 2 : 3;
}

function newEntry(view, entry, charges) {
  const untouched = entry.active && entry.source === 'detected' && entry.verdict == null && !listOf(entry.locks).length;
  if (!untouched || !positive(entry.amount) || view.firstDay === null || charges.length !== chargesToDetect(entry, charges)) return null;
  const first = charges[0].day;
  const latest = charges[charges.length - 1].day;
  const beganInView = diffDays(view.firstDay, first) >= Math.ceil(CADENCES[entry.cadence].days);
  if (!beganInView || !isNews(view, latest)) return null;
  return {
    day: latest,
    note: note('book:new:' + entry.id, 62, [
      say('assess.book.new', view.words, { name: shortName(entry.name, view.words), amount: fmt(entry.amount), cadence: cadenceWords(entry), date: fmtDate(first, 'short') }),
      fmt(annualCost(entry), { decimals: 0 }) + ' a year.',
    ], openSheet('Open', 'recurring', entry.id)),
  };
}

/** A steady price that stepped: the latest charge differs from two equal charges before it. */
function priceChange(view, entry, charges) {
  if (!entry.active || entry.variable || charges.length < 3) return null;
  const [before, last, latest] = charges.slice(-3);
  if (before.amount !== last.amount || latest.amount === last.amount || !isNews(view, latest.day)) return null;
  const perYear = roundCents((latest.amount - last.amount) * CADENCES[entry.cadence].perYear);
  return {
    day: latest.day,
    note: note('book:price:' + entry.id + ':' + latest.day, 60, [
      shortName(entry.name, view.words) + ' went from ' + fmt(last.amount) + ' to ' + fmt(latest.amount) + ' on ' + fmtDate(latest.day, 'short') + '.',
      fmtSigned(perYear, { decimals: 0 }) + ' a year.',
    ], openSheet('Open', 'recurring', entry.id)),
  };
}

function endedEntry(view, entry) {
  if (entry.active || entry.source !== 'detected' || listOf(entry.locks).includes('active') || !isYmd(entry.anchor)) return null;
  const lapsedOn = addDays(entry.anchor, Math.floor(BILL_LAPSE_PERIODS * CADENCES[entry.cadence].days) + 1);
  if (!isNews(view, lapsedOn)) return null;
  return {
    day: lapsedOn,
    note: note('book:ended:' + entry.id, 58, [
      shortName(entry.name, view.words) + ' was last charged ' + fmtDate(entry.anchor, 'short') + ' and seems to have ended.',
      positive(entry.amount) ? say('assess.book.out', view.words, { amount: fmt(entry.amount), cadence: cadenceWords(entry) }) : '',
    ], openSheet('Open', 'recurring', entry.id)),
  };
}

function renewalNote(view) {
  // The window opens today (day 0), so 22 days reach the renewal that is 21 days away.
  const next = renewals(view.doc, view.today, RENEWAL_DAYS + 1)[0];
  if (!next) return null;
  const when = next.inDays === 0 ? 'today' : fmtDate(next.day, 'dowshort') + ', in ' + countOf(next.inDays, 'day') + ',';
  return note('renewal:' + next.id + ':' + next.day, 50, [
    shortName(next.name, view.words) + ' renews ' + when + ' at ' + APPROX + fmt(next.amount) + '.',
    next.setAside > 0 ? 'About ' + fmt(next.setAside) + ' of it has accrued.' : '',
  ], openSheet('Open', 'recurring', String(next.id)));
}

/* ------------------------------------------------------------ notes: cards */

function cardMonthBefore(view) {
  const previous = addMonthsYm(view.month, -1);
  return view.recentCardMonths().find((row) => row.ym === previous) || null;
}

/** Last month's verdict during the first week of a month; this month's pace after it. */
function cardNote(view) {
  const cta = go('Card cycle', '#/material');
  if (parts(view.today).d <= FIRST_WEEK) {
    const last = cardMonthBefore(view);
    if (!last || !last.complete || !(last.start > 0 || last.end > 0)) return null;
    return note('card-month:' + last.ym, 45, [
      'Card balance ended ' + fmtMonth(last.ym, 'name') + ' ' + againstStart(last.change) + ', at ' + fmt(last.end) + '.',
    ], cta);
  }
  const current = view.recentCardMonths().find((row) => row.current) || null;
  if (!current || current.pace === null || !(current.start > 0 || current.end > 0)) return null;
  return note('card-pace:' + current.ym, 45, [
    positive(current.scheduled)
      ? 'Cards are on pace to end ' + fmtMonth(current.ym, 'name') + ' ' + paceWords(current.pace) + ', at ' + APPROX + fmt(current.projected)
        + ', after ' + APPROX + fmt(current.scheduled) + ' still scheduled.'
      : 'Card balance is on pace to end ' + fmtMonth(current.ym, 'name') + ' ' + paceAgainstStart(current.pace) + ', at ' + APPROX + fmt(current.projected) + '.',
  ], cta);
}

function interestNote(view) {
  const last = cardMonthBefore(view);
  if (!last || !(last.interest > 0)) return null;
  const { interestPerDay } = view.cards();
  return note('interest:' + last.ym, 40, [
    'Cards charged ' + fmt(last.interest) + ' in interest and fees in ' + fmtMonth(last.ym, 'name') + '.',
    positive(interestPerDay) ? 'About ' + fmt(interestPerDay) + ' a day at the balance now.' : '',
  ], go('Card cycle', '#/material'));
}

/* --------------------------------------------------------- notes: the game */

/** The category target furthest along this month. */
function targetNote(view) {
  const settings = isObject(view.doc.settings) ? view.doc.settings : {};
  const targets = Object.entries(isObject(settings.targets) ? settings.targets : {}).filter(([, target]) => positive(target));
  if (!targets.length) return null;
  const spentIn = (from, to) => new Map(view.ledger.spendingByCategory(from, to).map((row) => [row.category, row.amount]));
  const lastMonth = addMonthsYm(view.month, -1);
  const now = spentIn(startOfMonth(view.month), view.today);
  let best = null;
  for (const [category, target] of targets) {
    const spent = now.get(category) || 0;
    if (spent > 0 && (!best || spent * best.target > best.spent * target)) best = { category, target, spent };
  }
  if (!best) return null;
  const before = spentIn(startOfMonth(lastMonth), endOfMonth(lastMonth)).get(best.category) || 0;
  return note('target:' + best.category + ':' + view.month, 35, [
    categoryLabel(best.category) + ': ' + fmt(best.spent) + ' in ' + fmtMonth(view.month, 'name') + ' against a '
      + fmt(best.target, { decimals: best.target % 100 === 0 ? 0 : 2 }) + ' target.',
    before > 0 ? fmtMonth(lastMonth, 'name') + ' finished at ' + fmt(before) + '.' : '',
  ], go(phrase('assess.cta.scoresheet', view.words), '#/scoresheet'));
}

function stackedNote(view) {
  const { stackedDays, stackedCost } = reviewRounds(view.ledger.monthTable(view.month).rounds);
  if (!stackedDays) return null;
  return note('stacked:' + view.month, 30, [
    'Stops stacked on ' + countOf(stackedDays, 'day') + ' in ' + fmtMonth(view.month, 'name') + ': the 2nd and later stops came to ' + fmt(stackedCost) + '.',
  ], go(phrase('assess.cta.scoresheet', view.words), '#/scoresheet'));
}

/** The furthest reserve milestone reached, when the reserve was still short of it 14 days ago. */
function reserveNote(view) {
  const clock = view.ledger.clock();
  const reached = clock.milestones.filter((milestone) => milestone.reached);
  const top = reached[reached.length - 1];
  if (!top || reserveOn(view, addDays(view.today, -NEWS_DAYS)) >= top.amount) return null;
  const next = clock.milestones.find((milestone) => !milestone.reached && milestone.amount > top.amount) || null;
  const first = top.label === 'Goal'
    ? say('assess.reserve.goal', view.words, { goal: fmt(top.amount), reserve: fmt(clock.reserve), date: fmtDate(view.today, 'short') })
    : say('assess.reserve.covers', view.words, { reserve: fmt(clock.reserve), span: top.label, burn: fmt(clock.burn) });
  return note('reserve:' + top.label, 25, [
    first,
    next ? 'Next: ' + (next.label === 'Goal' ? 'the goal' : next.label) + ', ' + fmt(next.amount) + '.' : '',
  ], go('Analysis', '#/analysis'));
}

/** The reserve at the end of a day: cash accounts flagged as reserve, or all cash when none is; of the accounts that count now. */
function reserveOn(view, day) {
  const cash = cashAccounts(view.doc).filter((account) => !isGone(account));
  const flagged = cash.filter((account) => account.reserve);
  return sumOf(flagged.length ? flagged : cash, (account) => view.ledger.accountValueOn(account.id, day));
}

/**
 * The scale of the daily game against the cards: what a perfect month of `gameYm` is worth, and what
 * the cards took in new charges in `chargesYm` (`when` names that month). Without card charges the
 * Book stands in.
 */
function scaleSentences(view, gameYm, chargesYm, when) {
  const { perfect } = view.ledger.monthTable(gameYm);
  if (!(perfect > 0)) return [];
  const first = say('assess.scale.perfect', view.words, { amount: fmt(perfect, { decimals: 0 }) });
  const row = cardRow(view, chargesYm);
  if (row && row.charges > 0) return [first, 'Cards took ' + fmt(row.charges, { decimals: 0 }) + ' in new charges ' + when + '.'];
  const { perMonth } = bookTotals(view.doc);
  return perMonth > 0 ? [first, say('assess.scale.book', view.words, { amount: fmt(perMonth, { decimals: 0 }) })] : [first];
}

function scaleNote(view) {
  const sentences = scaleSentences(view, view.month, addMonthsYm(view.month, -1), 'last month');
  if (sentences.length < 2) return null;
  return note('scale:' + view.month, 20, sentences, go('Analysis', '#/analysis'));
}

function reviewNote(view) {
  const since = addDays(view.today, -REVIEW_DAYS);
  let count = 0;
  let oldest = null;
  for (const tx of listOf(view.doc.txs)) {
    if (!isObject(tx) || !tx.review || tx.matchId || tx.kind === 'decline' || !isYmd(tx.day) || tx.day < since || tx.day > view.today) continue;
    count += 1;
    if (oldest === null || tx.day < oldest) oldest = tx.day;
  }
  if (!count) return null;
  return note('review', 15, [
    say(count === 1 ? 'assess.review.one' : 'assess.review.many', view.words, { count, date: fmtDate(oldest, 'short') }),
  ], go('Review', '#/scoresheet?filter=review'));
}

/**
 * Smoothing is wanted and nothing accrues: no stream has been found that pays on a schedule. A stream
 * the owner set to count on arrival, or one whose deposits stopped, is regular pay that was found:
 * neither is reported as missing (pay is counted when it arrives; a stopped stream has its own note). Once detection has
 * made the stopped stream inactive that note is gone: this one then names it, with the day of its last payday (ledger
 * stoppedPay), and says "no regular pay is detected" only of a record that never had one.
 */
function noPayNote(view) {
  const settings = isObject(view.doc.settings) ? view.doc.settings : {};
  const wanted = settings.smoothing === undefined || !!settings.smoothing;
  const position = view.ledger.position();
  if (!wanted || view.firstDay === null || position.smoothing) return null;
  if (hasRegularPay(view.doc) || listOf(position.lapsedPay).length) return null;
  const stopped = view.ledger.stoppedPay();
  if (stopped && stopped.replaced) return null;   // other pay arrives since: nothing stopped, and nothing is missing
  if (stopped) {
    return note('no-pay', 10, [
      'No regular deposit from ' + shortName(stopped.name, view.words) + ' since ' + fmtDate(stopped.since, diffDays(stopped.since, view.today) > FAR_DAYS ? 'medium' : 'short') + '.',
      'Net worth now moves only when money posts.',
    ], go('Income', '#/settings'));
  }
  return note('no-pay', 10, [
    'No regular pay is detected in ' + countOf(historyDays(view), 'day') + ' on record.',
    'Until one is, net worth steps up on each payday.',
  ], go('Income', '#/settings'));
}

/* ------------------------------------------------------------ month review */

/** The all-cards row of a month, or null when it is ahead of today or behind the transaction history. */
function cardRow(view, ym) {
  if (ym > view.month) return null;
  const back = monthsApart(ym, view.month);
  return (back < 3 ? view.recentCardMonths() : view.cardMonths(back + 1)).find((row) => row.ym === ym) || null;
}

function cardReview(view, ym) {
  const row = cardRow(view, ym);
  if (!row || !(row.start > 0 || row.end > 0 || row.charges > 0)) return null;
  const name = fmtMonth(ym, 'name');
  const early = row.current && row.pace === null;
  // Ruling T5: before day 7 no pace is read (projected is null) and a card in credit is still said to be in credit.
  const inCredit = row.current && positive(row.credit) && row.end === 0 && (row.projected === 0 || row.projected == null);
  const sentence = inCredit && early
    ? 'Cards are ' + fmt(row.credit) + ' in credit as of ' + fmtDate(view.today, 'short') + ': nothing is owed. A pace is read from day ' + PACE_FROM_DAY + ' of the month.'
    : inCredit
    ? 'Cards are ' + fmt(row.credit) + ' in credit as of ' + fmtDate(view.today, 'short') + ': nothing is owed, and ' + name + ' is on pace to end that way.'
    : early
    ? 'Card balance is ' + fmt(row.end) + ' as of ' + fmtDate(view.today, 'short') + '. A pace is read from day ' + PACE_FROM_DAY + ' of the month.'
    : row.current
    ? 'Card balance is on pace to end ' + name + ' ' + paceAgainstStart(row.pace) + ', at ' + APPROX + fmt(row.projected) + afterScheduled(row, view.words) + '.'
    : 'Card balance ended ' + name + ' ' + againstStart(row.change) + ': ' + fmt(row.start) + ' to ' + fmt(row.end) + '.';
  return { change: row.change, start: row.start, end: row.end, sentence };
}

function cashReview(view, ym) {
  const cash = cashAccounts(view.doc);
  const left = new Map(view.ledger.departed().map((one) => [one.id, one.last]));
  const cashOn = (day) => sumOf(cash, (account) => (left.has(account.id) && day > left.get(account.id) ? 0 : view.ledger.accountValueOn(account.id, day)));
  const [eve, last] = [endOfMonth(addMonthsYm(ym, -1)), endOfMonth(ym)];
  const end = cashOn(last);
  const change = end - cashOn(eve) + departedBetween(view, eve, last, new Set(cash.map((account) => account.id)));
  return { change, sentence: 'Cash moved ' + fmtSigned(change) + ' ' + monthSpan(view, ym) + ', to ' + fmt(end) + '.' };
}

function netWorthReview(view, ym) {
  const eve = endOfMonth(addMonthsYm(ym, -1));
  const rows = view.ledger.closes(minYmd(eve, view.today), endOfMonth(ym));
  const end = rows.length ? rows[rows.length - 1].smooth : 0;
  const change = rows.length ? end - rows[0].smooth + departedBetween(view, rows[0].day, rows[rows.length - 1].day) : 0;
  return { change, sentence: 'Net worth moved ' + fmtSigned(change) + ' ' + monthSpan(view, ym) + ', to ' + fmt(end) + '.' };
}

/**
 * What the accounts that stopped counting between the closes of two days held when they did (signed cents), of `ids`
 * alone when given. Taking a balance out of the count is no movement of net worth: it is added back to a difference of
 * two closes. A balance that moved to an account that counts is in that difference already.
 */
function departedBetween(view, from, to, ids) {
  return sumOf(view.ledger.departed().filter((one) => !one.moved && one.last >= from && one.last < to && (!ids || ids.has(one.id))), (one) => one.value);
}

function monthSpan(view, ym) {
  return (ym === view.month ? 'so far in ' : 'in ') + fmtMonth(ym, 'name');
}

/* ------------------------------------------------------------ small helpers */

function isObject(x) {
  return x !== null && typeof x === 'object';
}

function listOf(x) {
  return Array.isArray(x) ? x : [];
}

function positive(x) {
  return Number.isFinite(x) && x > 0;
}

function isYm(ym) {
  return typeof ym === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(ym);
}

function hasCadence(item) {
  return typeof item.cadence === 'string' && Object.hasOwn(CADENCES, item.cadence);
}

function sumOf(list, pick) {
  let total = 0;
  for (const item of list) total += pick(item);
  return total;
}

function countOf(n, noun) {
  return n + ' ' + noun + (n === 1 ? '' : 's');
}

/**
 * "14%" — a share of a whole, rounded; signed with the true minus when `signed`. Null when the
 * magnitude is over MAX_PERCENT: such a share is never printed, the caller drops its clause.
 */
function percentOf(part, whole, signed) {
  const percent = Math.round(Math.abs(part) / whole * 100);
  if (!(percent <= MAX_PERCENT)) return null;
  return (signed && part < 0 && percent > 0 ? MINUS : '') + percent + '%';
}

/** Whole calendar months from one 'YYYY-MM' to a later one. */
function monthsApart(from, to) {
  return (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));
}

/** The game day of a timestamp, under the document's rollover hour. */
function dayOfTime(view, ms) {
  const settings = isObject(view.doc.settings) ? view.doc.settings : {};
  const hour = settings.rolloverHour;
  return gameDay(ms, Number.isFinite(hour) && hour >= 0 && hour < 24 ? hour : 0);
}

function hiddenAccountIds(doc) {
  return new Set(listOf(doc.accounts).filter((account) => isObject(account) && account.hidden).map((account) => account.id));
}

/** The visible cash accounts, each id once. */
function cashAccounts(doc) {
  const seen = new Set();
  return listOf(doc.accounts).filter((account) => {
    if (!isObject(account) || typeof account.id !== 'string' || seen.has(account.id) || account.hidden) return false;
    seen.add(account.id);
    return Object.hasOwn(ACCOUNT_TYPES, account.type) && ACCOUNT_TYPES[account.type].group === 'cash';
  });
}

function sweepIdsOf(doc) {
  return new Set(listOf(doc.sweeps).filter(isObject).map((sweep) => sweep.txId).filter((id) => id != null));
}

/** "monthly", "every 2 weeks", "yearly" — a cadence as it reads after an amount. */
function cadenceWords(entry) {
  return CADENCES[entry.cadence].label.toLowerCase();
}

/** A name fit for a note: one line, at most 24 characters. Bank text stays text; the view escapes it. */
function shortName(name, words) {
  const clean = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim() : '';
  if (!clean) return phrase('assess.unnamedEntry', words);
  return clean.length > MAX_NAME ? clean.slice(0, MAX_NAME - 1).trimEnd() + '…' : clean;
}

/** Run `build` on first use and remember what it made. */
function once(build) {
  let built = false;
  let value;
  return () => {
    if (!built) {
      value = build();
      built = true;
    }
    return value;
  };
}
