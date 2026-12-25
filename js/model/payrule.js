/**
 * The payday rule: which of a pay stream's linked bank deposits are its paydays (ARCHITECTURE 3.11; PAYDAYS-3B
 * section 2). One payday a pay period, and no deposit stands in for a paycheck. Detection, the ledger's pay clock, In
 * and out and the Steady pay rows read this one implementation.
 *
 * A pay stream is detection's stream: one payer key and one account. It is read from its bank deposits on or after the
 * shared floor (flowsection.floorOf) up to the game day, and from nothing else: no filing, no cell, no device depth, and
 * no transaction id, which every device makes its own.
 *  - Young: with fewer than 3 days of deposits there is no rhythm, and every deposit is a payday.
 *  - The rhythm: the cadence the deposit days fit (fitCadence). When they fit none, or its reading leaves a deposit as
 *    money or has a payday outside every slot, each other pay cadence is read too: it stands against that first fit when
 *    its own paydays fit it (ownFit) and it accounts for the payer (accountsFor). The one its newest 13 paydays keep best
 *    is the rhythm: one steady in amount before any other (isSteadyRead), then the most points (1 for a payday on a landing
 *    day, 2 for one like a paycheck), then the most regular, then the first fit. When there is none, there is no rhythm and
 *    every deposit is a payday.
 *  - The usual day of each period. Weekly, every 14 days, or every N days where a fixed step fits a twice-a-month or
 *    monthly stream better: the place in the step most of the newest 13 deposit days fell on, read from the deposits
 *    before that period; three days of deposits in a row off that place, the last two a period apart, move it at once
 *    (stepSchedule). By the calendar: days of the month (the month's last day as 31), a Saturday or a Sunday paid the
 *    Friday before, the Monday after or on the day itself: the days of the month and the weekend rule that gather the
 *    most of the newest 26 deposit days on one day of their slots or the day beside it (calendarOf).
 *  - A slot is a usual day and the 3 days either side. Its landing days are the usual day and every day of the period
 *    that at least 2 of the stream's last 13 paydays landed on. The usual paycheck is the median of the last 6 paydays
 *    (of every deposit before there is a payday); a deposit is like a paycheck at half to twice that, and the usual one
 *    within 15% of it. Steady in amount: 3 in 4 of the last 13 paydays within 15% of their median.
 *  - A deposit in a slot may be its paycheck: (1) on a landing day, at once, whatever its amount; (2) the usual paycheck
 *    of a stream steady in amount, at once wherever it lands in the slot (a salary paid early for a holiday); (3) any
 *    other like a paycheck once the landing days have passed, and until then it is money; (4) anything else, once the
 *    slot is over, when nothing else in it may be.
 *  - The slot's payday is the first of those by rank: the usual paycheck of a steady stream on a landing day, then
 *    anywhere in the slot; then any deposit on a landing day; then one like a paycheck. On the landing days the nearest
 *    the usual amount, then the earlier; off them the earlier, then the nearest. The other deposits of the payday's day
 *    are part of the payday when the stream pays in parts (3 of its last 6 paydays held two or more deposits on their day;
 *    for its first 6 paydays, 3 of those 6), else money.
 *  - The first 13 paydays read have fewer than 13 before them: the floor, or the stream's first payday, cuts their
 *    memory short. A slot there that holds two or more deposits is read again with its memory made up from the paydays
 *    after it among those 13 (a device that joins with three months of bank history moves the floor for all of them).
 *  - Outside every slot a deposit like a paycheck may be a payday too: the late one of a slot that ended empty, or the
 *    first of two a period apart when the pay's days have moved or it came back after a break (readLoose). A paycheck so
 *    late that it lands in the next slot, before that period's own, is the empty slot's too.
 *  - A paycheck paid more than 3 days early, up to half a period before its usual day (a week when that is longer), is
 *    its slot's while the slot holds no deposit of half a paycheck or more (earlyOf): the usual paycheck of a stream
 *    steady in amount at once, any other once the slot is over; one of another size than a steady stream's, like a
 *    paycheck, once the slot is over and held nothing. A weekly one 4 or 5 days early lands in the slot before, beside
 *    that period's own, and is its slot's then too. When the period's paycheck posts in its slot after all, the early one
 *    is money. It says nothing of the rhythm: the readings are compared without it, unless the rest of a short record are
 *    too few to fit the cadence its deposit days have.
 *  - A pay that stopped: 1.6 periods after the last payday, only a deposit of the usual size (to 15%) is pay again at
 *    once. Another is a last lump, and money, until a second one like it (half to twice) follows a period later: then
 *    both are paydays. A pay that went from every week to every 14 days looks stopped at each new paycheck, so after 6
 *    paydays the second one may also follow a longer pay period later, and the last payday's size is the pay's as well.
 *  - Another rhythm before: going back from the newest, three periods in a row that each hold a deposit like a paycheck
 *    between the slots, a period apart, with the slots between them held as well, mark where an older rhythm ended
 *    (weekly before every 14 days). The deposits before it are every one a payday.
 *  - Every other deposit is money: it counts in money in, never as a payday.
 * A reading depends on the day it is made only through the game day: a deposit waiting under (3) or (4), or for the second
 * one after a break, turns from money to payday when its wait ends, and a deposit that held a slot under (1) or (2) turns
 * back to money when the period's paycheck posts and outranks it, as an early one does. A later payday changes an older
 * slot only among the first 13 paydays read: the payday of a slot that holds two or more deposits can pass from one of
 * them to another when a later payday shows the slot's landing days, the usual paycheck or the steadiness.
 *
 * Pure: nothing is stored and no document is changed. Imports: dates and schema's CADENCES only, so detection, the
 * ledger, flows and inlets may all import it.
 */

import { CADENCES } from './schema.js';
import { addDays, diffDays, isYmd, parts } from './dates.js';

/* --------------------------------------------------------------- constants */

/** The interval windows of ARCHITECTURE 6 in days, shortest cadence first. */
const CADENCE_WINDOWS = [
  ['weekly', 6, 8],
  ['biweekly', 12, 16],
  ['semimonthly', 13, 17],
  ['monthly', 27, 33],
  ['quarterly', 85, 97],
  ['semiannual', 175, 190],
  ['annual', 350, 380],
];

/** A pattern is read from the newest occurrences only (a year of monthly charges), so an old habit ages out. */
export const FIT_OCCURRENCES = 13;
/**
 * The share that makes a pattern: of intervals inside a cadence's window, of a variable bill's amounts
 * near the one before, of deposits near the usual amount.
 */
export const FIT_SHARE = 0.75;
/** An interval longer than this many usual intervals is a break in the pattern, not part of its rhythm. */
const BREAK_FACTOR = 1.5;

/** The cadences pay comes at, shortest first (detection's MONTHLY_OR_SHORTER), and their periods in days. */
const PAY_CADENCES = ['weekly', 'biweekly', 'semimonthly', 'monthly'];
const PAY_PERIODS = PAY_CADENCES.map((cadence) => CADENCES[cadence].days);
/** No rhythm is read from fewer days of deposits (detection's PAY_MIN_OCCURRENCES). */
const PAY_MIN_DAYS = 3;
/** A paycheck lands at most this many days off its usual day (book's USUAL_MAX_SHIFT): a slot reaches this far either side. */
const SLOT_DAYS = 3;
const SLOT_WIDTH = 2 * SLOT_DAYS + 1;
/** The paydays whose landing days make the stream's own, and how many of them a day needs to be one. */
const LANDING_MEMORY = 13;
const LANDING_MIN = 2;
/** The usual day of a fixed step moves only to a place at least this many of the newest 13 deposit days fell on. */
const PHASE_MIN = 3;
/** The paydays whose median is the usual paycheck. */
const TYPICAL_MEMORY = 6;
/** Like a paycheck: between half and twice the usual one. */
const LIKE = 2;
/** The usual paycheck itself: within this share of it (detection's PAY_SHARE). */
const USUAL_SHARE = 0.15;
/** The paydays read for a habit of paying in parts, and how many of them must hold two or more deposits on their day. */
const PARTS_MEMORY = 6;
const PARTS_MIN = 3;
/** The cadence contest: what a payday like a paycheck counts, where one on a landing day counts 1 more. */
const LIKE_POINTS = 2;
/** A payday gap of more than this many periods ends the pay (detection's and the ledger's lapse). */
const LAPSE = 1.6;
/** A deposit day this near its usual day keeps it. */
const STEP_NEAR = 1;
/** A paycheck is looked for on its day of the month and up to this many days before it. */
const DOM_EARLY = 2;
const LAST_DOM = 31;
/** A weekend moves a usual day this many days at most (a Sunday to the Friday before). */
const WEEKEND_MOVE = 2;
/** A twice-a-month schedule's two days are this many days apart (the cadence's window). */
const PAIR_MIN = 13;
const PAIR_MAX = 17;
/** The newest days of deposits a calendar schedule is chosen from: a year of twice-a-month pay. */
const CALENDAR_MEMORY = 26;
/** With fewer paydays than this a schedule is easily met by chance, and an amount steady by chance (accountsFor, isSteadyRead). */
const FEW_PAYDAYS = 6;
/** The calendar's usual days are laid out from this many days before the first deposit. */
const CALENDAR_LEAD = 20;
/** The words that say a payer is pay (ARCHITECTURE 6), and the longest stretch of bank text searched for them. */
export const PAYROLL_WORDS = /payroll|payrll|direct dep|\bdir dep\b|dirdep|salary|net pay|paycheck/i;
export const MAX_TEXT = 300;
/** The streams whose readings are kept (streamPaydays): past it the memo starts again. */
const MEMO_STREAMS = 64;
/**
 * The readings kept a stream, the latest used first: today's, and those of the earlier game days one refresh reads (the
 * sweep detector makes a ledger for each of up to 13 past weeks, every time it runs).
 */
const MEMO_READINGS = 16;

const DAY_MS = 86400000;
const EPOCH = '1970-01-01';
const NO_PARTS = Object.freeze([]);

/* ------------------------------------------------------------- the cadence */

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** The usual interval: the mean of those that are not breaks in the pattern. */
export function usualInterval(intervals) {
  const limit = BREAK_FACTOR * median(intervals);
  const usual = intervals.filter((gap) => gap <= limit);
  return usual.reduce((total, gap) => total + gap, 0) / usual.length;
}

/**
 * The cadence the newest occurrences fit, with the share of their intervals inside its window.
 * @param {string[]} days  ascending
 * @param {(cadence: string) => number|null} minimumFor  occurrences a cadence needs; null rules it out
 * @returns {{ cadence: string, regularity: number, minimum: number }|null}
 */
export function fitCadence(days, minimumFor) {
  const recent = days.slice(-FIT_OCCURRENCES);
  return fitIntervals(recent.slice(1).map((day, i) => diffDays(recent[i], day)), days.length, minimumFor);
}

/** fitCadence on the intervals between the newest occurrences, of `count` in all; `usual` tells two cadences they both fit apart. */
function fitIntervals(intervals, count, minimumFor, usual = usualInterval(intervals)) {
  if (!intervals.length) return null;
  let best = null;
  for (const [cadence, shortest, longest] of CADENCE_WINDOWS) {
    const minimum = minimumFor(cadence);
    if (minimum === null || count < minimum) continue;
    const regularity = intervals.filter((gap) => gap >= shortest && gap <= longest).length / intervals.length;
    if (regularity < FIT_SHARE) continue;
    const distance = Math.abs(usual - CADENCES[cadence].days);
    if (!best || distance < best.distance) best = { cadence, regularity, minimum, distance };
  }
  return best && { cadence: best.cadence, regularity: best.regularity, minimum: best.minimum };
}

function payMinimum(cadence) {
  return PAY_CADENCES.includes(cadence) ? PAY_MIN_DAYS : null;
}

/** The pay cadence the newest of these days fit (day numbers, ascending), as detection fits it. */
function fitDays(nums) {
  return fitIntervals(gapsOf(nums, Math.max(0, nums.length - FIT_OCCURRENCES)), nums.length, payMinimum);
}

function gapsOf(nums, from) {
  const gaps = [];
  for (let i = from + 1; i < nums.length; i++) gaps.push(nums[i] - nums[i - 1]);
  return gaps;
}

/* -------------------------------------------------------------------- days */

/** A day as a whole number of days, so that slots and steps are plain sums; and back. */
function numOf(day) {
  const { y, m, d } = parts(day);
  return Date.UTC(y, m - 1, d) / DAY_MS;
}

function dayOf(n) {
  return addDays(EPOCH, n);
}

/** 0 = Sunday ... 6 = Saturday. */
function weekdayOf(n) {
  return mod(n + 4, 7);
}

function mod(n, k) {
  return ((n % k) + k) % k;
}

/** The month `shift` months from the one that holds day `n`: its first day and its length. */
function monthAt(n, shift) {
  const date = new Date(n * DAY_MS);
  const first = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + shift, 1) / DAY_MS;
  return { first, len: Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + shift + 1, 1) / DAY_MS - first };
}

/** Whether a list of scores is more than another: the first that differs decides. */
function isMore(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

/** The index of the first of these ascending days after `n` (their count when none is). */
function firstAfter(sorted, n) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] > n) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/* ------------------------------------------------- a schedule on a fixed step */

/** The day on a place of the step nearest `near` (of two as near, the earlier). */
function onPhase(step, phase, near) {
  const below = near - mod(near - phase, step);
  return near - below <= below + step - near ? below : below + step;
}

/** How many of the places in the step from places[from] to places[to - 1] are each of its days. */
function countPlaces(step, places, from, to) {
  const counts = new Array(step).fill(0);
  for (let i = from; i < to; i++) counts[places[i]] += 1;
  return counts;
}

/** The place counted most (ties: the later place, as book.usualSchedule takes the later day). */
function commonPlace(counts) {
  let best = 0;
  for (let place = 1; place < counts.length; place++) if (counts[place] >= counts[best]) best = place;
  return best;
}

/** How far apart two places of a step are, the short way round. */
function placesApart(step, a, b) {
  const apart = mod(a - b, step);
  return Math.min(apart, step - apart);
}

/**
 * The usual days of a pay every `step` days, oldest first, to a period past `toN`. They begin on the place in the step
 * most of the first 13 days of deposits fell on. After that each is read from the deposits the stream had before its
 * period began, so the usual day of an old period stays when new deposits arrive. The place moves to one that holds at
 * least 3 of the newest 13 days of deposits and more than the current one; or, when the last three days of deposits are
 * all more than 3 days off it and the last two a period apart (to 3 days), to those two's: the pay's days moved, for no
 * extras between two paychecks make such a run.
 * @param {number} step  whole days
 * @param {number[]} days  the days of deposits, ascending
 */
function stepSchedule(step, days, toN) {
  const grid = [];
  const places = days.map((n) => mod(n, step));
  let phase = commonPlace(countPlaces(step, places, 0, Math.min(places.length, FIT_OCCURRENCES)));
  const isPeriod = (i) => Math.abs(days[i] - days[i - 1] - step) <= SLOT_DAYS;
  // the days read for the place: the newest 13 up to a period's slot, none from before the pay's days last moved
  let from = 0;
  let to = 0;
  for (let e = onPhase(step, phase, days[0]); e <= toN + step; e = onPhase(step, phase, e + step)) {
    grid.push(e);
    while (to < days.length && days[to] <= e + SLOT_DAYS) to += 1;
    if (to >= 3 && isPeriod(to - 1) && places.slice(to - 3, to).every((place) => placesApart(step, place, phase) > SLOT_DAYS)) {
      phase = places[to - 2];
      from = to - 3;
    }
    const counts = countPlaces(step, places, Math.max(from, to - FIT_OCCURRENCES), to);
    const moved = commonPlace(counts);
    if (counts[moved] >= PHASE_MIN && counts[moved] > counts[phase]) phase = moved;
  }
  return { step, grid, own: null };
}

/** How many of these days fall within a day of a pay every `step` days set on the place most of them share. */
function stepHits(step, days) {
  const phase = commonPlace(countPlaces(step, days.map((n) => mod(n, step)), 0, days.length));
  let hits = 0;
  for (const n of days) if (Math.abs(n - onPhase(step, phase, n)) <= STEP_NEAR) hits += 1;
  return hits;
}

/* ------------------------------------------------ a schedule by the calendar */

/** A weekend day is paid the Friday before, the Monday after, or on the day itself. */
const WEEKEND_RULES = ['before', 'after', 'none'];

/** A day of the month in the month that begins on `first` and has `len` days (31: its last day). */
function calendarDay(first, len, dom) {
  return first + Math.min(dom, len) - 1;
}

/** A Saturday or a Sunday moved by the weekend rule. */
function offWeekend(n, rule) {
  if (rule === 'none') return n;
  const weekday = weekdayOf(n);
  if (weekday === 6) return n + (rule === 'before' ? -1 : 2);
  if (weekday === 0) return n + (rule === 'before' ? -2 : 1);
  return n;
}

/**
 * How these days sit on every calendar schedule at once: for each weekend rule and each day of the month, the days by
 * their offset from that schedule's usual day (7 counts, from 3 days before to 3 days after; a day further than that
 * from every usual day is in no slot and is not counted). One pass over the days: a weekend moves a usual day by 2 at
 * most, so only the 11 calendar days around a deposit day can be the day of the month it is within 3 days of.
 * @returns {Uint16Array}  read with tallyOf
 */
function calendarTallies(days) {
  const tallies = new Uint16Array(WEEKEND_RULES.length * (LAST_DOM + 1) * SLOT_WIDTH);
  for (const n of days) {
    const before = monthAt(n, -1);
    const here = monthAt(n, 0);
    const after = monthAt(n, 1);
    for (let own = n - SLOT_DAYS - WEEKEND_MOVE; own <= n + SLOT_DAYS + WEEKEND_MOVE; own++) {
      const month = own < here.first ? before : own < after.first ? here : after;
      const dom = own - month.first + 1;
      // a month's last day is the day of every later day of the month too (the 31st in a month of 30)
      const last = dom === month.len ? LAST_DOM : dom;
      for (let rule = 0; rule < WEEKEND_RULES.length; rule++) {
        const offset = n - offWeekend(own, WEEKEND_RULES[rule]);
        if (Math.abs(offset) > SLOT_DAYS) continue;
        for (let d = dom; d <= last; d++) tallies[(rule * (LAST_DOM + 1) + d) * SLOT_WIDTH + offset + SLOT_DAYS] += 1;
      }
    }
  }
  return tallies;
}

/**
 * The counts by offset of one schedule: a weekend rule and its days of the month. Two days of the month 13 or more days
 * apart never hold the same deposit day in their slots, so a pair's counts are the sum of each day's.
 */
function tallyOf(tallies, rule, doms) {
  const tally = [0, 0, 0, 0, 0, 0, 0];
  for (const dom of doms) {
    const at = (WEEKEND_RULES.indexOf(rule) * (LAST_DOM + 1) + dom) * SLOT_WIDTH;
    for (let k = 0; k < SLOT_WIDTH; k++) tally[k] += tallies[at + k];
  }
  return tally;
}

/**
 * The calendar schedule the newest deposit days keep: its days of the month (one for monthly pay, two 13 to 17 days
 * apart for twice a month; 31 is the month's last day) and its weekend rule. The days of the month tried are the ones
 * the deposits land on or up to 2 days before (a paycheck comes on its day or a day or two early). Each schedule is
 * scored on the deposit days alone, never on an amount: first the most days it gathers on one day of their slots or
 * the day beside it (pairOf), then the days that land where its pay habitually lands (habitOf), then the days on the
 * usual day itself; of equals, the Friday before, then the Monday after, then the earlier days of the month.
 * @param {string} cadence  'semimonthly' | 'monthly'
 * @param {number[]} days  the newest days of deposits, ascending
 * @returns {{ doms: number[], rule: string }}
 */
function calendarOf(cadence, days) {
  const seen = new Set();
  for (const n of days) {
    for (let early = 0; early <= DOM_EARLY; early++) {
      seen.add(n + early - monthAt(n + early, 0).first + 1);
    }
  }
  const tried = [...seen].sort((a, b) => a - b);
  const pairs = [];
  if (cadence === 'semimonthly') {
    for (const a of tried) for (const b of tried) if (b - a >= PAIR_MIN && b - a <= PAIR_MAX) pairs.push([a, b]);
  }
  // twice a month with no two days that far apart yet: read on one day of the month
  const sets = pairs.length ? pairs : tried.map((dom) => [dom]);
  const tallies = calendarTallies(days);
  let best = null;
  for (const rule of WEEKEND_RULES) {
    for (const doms of sets) {
      const tally = tallyOf(tallies, rule, doms);
      const score = [pairOf(tally), habitOf(tally), tally[SLOT_DAYS]];
      if (best && !isMore(score, best.score)) continue;
      best = { doms, rule, score };
    }
  }
  return { doms: best.doms, rule: best.rule };
}

/**
 * The most of the tallied days that land on one day of their slots or the day beside it: a paycheck comes on its day
 * and now and then the day before or after, so the payer's own schedule gathers its days on two days side by side,
 * where a schedule a day or two off spreads them as weekends and month ends move them.
 */
function pairOf(tally) {
  let most = 0;
  for (let k = 0; k + 1 < SLOT_WIDTH; k++) most = Math.max(most, tally[k] + tally[k + 1]);
  return most;
}

/** The offset from the usual day most of the tallied days share (of equals, the nearest the usual day, then the earlier). */
function commonOffset(tally) {
  let top = 0;
  for (const o of [-1, 1, -2, 2, -3, 3]) if (tally[o + SLOT_DAYS] > tally[top + SLOT_DAYS]) top = o;
  return top;
}

/**
 * How well the tallied days keep one habit: a day at the schedule's commonest offset from its usual day counts twice,
 * a day at an offset beside it (and so on outward) that at least 2 of them share counts once. A habit is a day, or a
 * few days side by side with one of them the rule: a paycheck that comes on its day and now and then the day before.
 * So a schedule a day or two off the payer's own, which meets the deposits here and there as weekends and month ends
 * move them, counts less than the schedule that puts them on one day.
 */
function habitOf(tally) {
  const top = commonOffset(tally);
  let count = 2 * tally[top + SLOT_DAYS];
  for (let o = top - 1; o >= -SLOT_DAYS && tally[o + SLOT_DAYS] >= LANDING_MIN; o--) count += tally[o + SLOT_DAYS];
  for (let o = top + 1; o <= SLOT_DAYS && tally[o + SLOT_DAYS] >= LANDING_MIN; o++) count += tally[o + SLOT_DAYS];
  return count;
}

/**
 * How many of these days fall within a day of where a calendar schedule's pay mostly lands (its commonest offset from
 * the usual days; of equals, the nearest the usual day): what stepHits counts for a fixed step.
 */
function calendarHits(calendar, days) {
  const tally = tallyOf(calendarTallies(days), calendar.rule, calendar.doms);
  const top = commonOffset(tally);
  let hits = 0;
  for (let o = Math.max(-SLOT_DAYS, top - STEP_NEAR); o <= Math.min(SLOT_DAYS, top + STEP_NEAR); o++) hits += tally[o + SLOT_DAYS];
  return hits;
}

/**
 * The usual days of a calendar schedule from `fromN` to `toN`, oldest first, and for each the calendar's own day (the
 * day of the month before any weekend move), which a countdown keeps. `apart`: the days from one slot to the next, half
 * a month for two days of the month and a month for one, whatever the cadence it is read for.
 */
function calendarSchedule(calendar, fromN, toN) {
  const found = [];
  for (let month = monthAt(fromN - SLOT_DAYS, 0); month.first <= toN + SLOT_DAYS; month = monthAt(month.first, 1)) {
    for (const dom of calendar.doms) {
      const own = calendarDay(month.first, month.len, dom);
      const usual = offWeekend(own, calendar.rule);
      if (usual >= fromN && usual <= toN) found.push([usual, own]);
    }
  }
  found.sort((a, b) => a[0] - b[0]);
  const grid = [];
  const own = [];
  for (const [usual, day] of found) {
    if (grid.length && grid[grid.length - 1] === usual) continue;
    grid.push(usual);
    own.push(day);
  }
  return { step: null, grid, own, apart: CADENCES.monthly.days / calendar.doms.length };
}

/**
 * The usual days of a cadence over a stream's deposit days. Weekly and every 14 days step in days. Twice a month and
 * monthly go by the calendar, unless a fixed step in days (a pay every 15 days) puts more of the newest 13 deposit
 * days within a day of where its pay mostly lands.
 * @returns {{ step: number|null, grid: number[], own: number[]|null, apart?: number }}  `step`: the fixed step, null
 *   by the calendar (then `apart`: the days from one slot to the next)
 */
function scheduleOf(cadence, days, todayN) {
  // a paycheck half a period early is on record before its usual day, and the next usual day is a period after that
  const toN = todayN + SLOT_DAYS + Math.ceil(CADENCES[cadence].days / 2);
  if (cadence === 'weekly' || cadence === 'biweekly') return stepSchedule(CADENCES[cadence].days, days, toN);
  const recent = days.slice(-FIT_OCCURRENCES);
  const calendar = calendarOf(cadence, days.slice(-CALENDAR_MEMORY));
  const step = Math.round(median(gapsOf(recent, 0)));
  if (stepHits(step, recent) > calendarHits(calendar, recent)) return stepSchedule(step, days, toN);
  return calendarSchedule(calendar, days[0] - CALENDAR_LEAD, toN + Math.ceil(CADENCES[cadence].days));
}

/* ----------------------------------------------------------------- the slots */

function isLike(cents, reference) {
  return cents * LIKE >= reference && cents <= LIKE * reference;
}

function isUsual(cents, reference) {
  return Math.abs(cents - reference) <= USUAL_SHARE * reference;
}

/** Steady in amount (detection's steadiness): 3 in 4 of these paychecks within 15% of their median. */
function isSteady(amounts) {
  if (amounts.length < PAY_MIN_DAYS) return false;
  const mid = median(amounts);
  return amounts.filter((cents) => isUsual(cents, mid)).length / amounts.length >= FIT_SHARE;
}

/** The amounts of the newest `count` paydays' paychecks. */
function newestCents(paydays, count) {
  const cents = [];
  for (let i = Math.max(0, paydays.length - count); i < paydays.length; i++) cents.push(paydays[i].d.cents);
  return cents;
}

/** The usual paycheck: the median of the last 6 paydays', or of every deposit before there is a payday. */
function typicalOf(stream, paydays) {
  return paydays.length ? median(newestCents(paydays, TYPICAL_MEMORY)) : stream.mid;
}

/**
 * The landing days of the slot on usual day `e`, as counts by offset from it (index 0 is 3 days before): how many of
 * the stream's last 13 paydays landed on that day of the period. A fixed step reads them as places in the step, so a
 * usual day that moves between two habitual days never turns the other into an off day; a calendar schedule as offsets
 * from each payday's own usual day.
 */
function landingTally(sched, e, paydays) {
  const tally = [0, 0, 0, 0, 0, 0, 0];
  for (let i = Math.max(0, paydays.length - LANDING_MEMORY); i < paydays.length; i++) {
    const p = paydays[i];
    if (p.e === null) continue;
    if (sched.step === null) {
      tally[p.d.n - p.e + SLOT_DAYS] += 1;
    } else {
      const place = mod(p.d.n - e, sched.step);
      if (place <= SLOT_DAYS) tally[place + SLOT_DAYS] += 1;
      if (place >= sched.step - SLOT_DAYS) tally[place - sched.step + SLOT_DAYS] += 1;
    }
  }
  return tally;
}

/** Whether candidate `a` is the slot's paycheck before `b`: the rank, then the day and the amount, then isFirstOfDay. */
function outranks(a, b) {
  if (a.rank !== b.rank) return a.rank < b.rank;
  if (a.on && b.on) {
    if (a.far !== b.far) return a.far < b.far;
    if (a.d.n !== b.d.n) return a.d.n < b.d.n;
  } else {
    if (a.d.n !== b.d.n) return a.d.n < b.d.n;
    if (a.far !== b.far) return a.far < b.far;
  }
  return isFirstOfDay(a.d, b.d);
}

/**
 * Of two deposits of one day, whether `a` is read before `b`: the larger, then by the bank's own words for the row (its
 * fingerprint; the account's id it begins with is the same in all of a stream's). Both sort alike on every device; a
 * transaction's id is made at random on each, so it decides only between two rows nothing else tells apart.
 */
function isFirstOfDay(a, b) {
  if (a.cents !== b.cents) return a.cents > b.cents;
  if (a.print !== b.print) return a.print < b.print;
  return a.id < b.id;
}

/**
 * The paycheck of the slot on usual day `e` among its deposits (list[start] to list[end - 1]), as of the game day, or
 * null while none of them may be it yet.
 * @param {number[]} landing  landingTally: the slot's landing days are `e` and every offset at least 2 paydays share
 * @returns {{ d: object, on: boolean }|null}  the deposit, and whether it is on a landing day
 */
function paycheckOf(stream, start, end, e, landing, paydays, todayN) {
  const { list } = stream;
  const isLanding = (offset) => offset === 0 || landing[offset + SLOT_DAYS] >= LANDING_MIN;
  // alone in its slot on a landing day it is the paycheck whatever its amount: most slots, so no amount is read for them
  if (end - start === 1 && isLanding(list[start].n - e)) return { d: list[start], on: true };
  let lastLanding = 0;
  for (let offset = SLOT_DAYS; offset > 0; offset--) if (isLanding(offset)) { lastLanding = offset; break; }
  const passed = todayN > e + lastLanding; // the slot's landing days are over
  const over = todayN > e + SLOT_DAYS; // the slot is over
  const typical = typicalOf(stream, paydays);
  let chosen = null;
  let fallback = null;
  for (let k = start; k < end; k++) {
    const d = list[k];
    const on = isLanding(d.n - e);
    const like = isLike(d.cents, typical);
    // a stream steady in amount (detection's steadiness on its last 13 paydays) tells its paycheck by its size, to
    // the 15%; another (hourly pay, sessions) only by half to twice
    const usual = isUsual(d.cents, typical) && isSteady(newestCents(paydays, FIT_OCCURRENCES));
    const one = {
      d,
      on,
      usual,
      rank: usual ? (on ? 0 : 1) : on ? 2 : 3,
      far: Math.abs(Math.log(d.cents / typical)),
    };
    // (1) on a landing day; (2) the usual paycheck of a steady stream; (3) like a paycheck, once the landing days have
    // passed; (4) the first of the others, once the slot is over with nothing else in it
    if (on || usual || (like && passed)) {
      if (chosen === null || outranks(one, chosen)) chosen = one;
    } else if (fallback === null) {
      fallback = one;
    }
  }
  return chosen === null && over ? fallback : chosen;
}

/**
 * The slots of one cadence over a stream's deposits and the payday of each, oldest first, read as of the game day
 * `todayN`: the rule of this file's header.
 * @param {{ list: object[], days: number[], onDay: Map<number, number>, mid: number }} stream
 * @returns {{ cadence: string, sched: object, from: number, before: number, isLoose: boolean,
 *   paydays: { e: number|null, slot?: number, d: object, count: number, parts: object[], on: boolean }[], lumps: object[] }}
 *   `from`: where the rhythm begins (-Infinity: the whole record); `before`: the paydays before it; `e`: the usual day of
 *   a payday's slot (null: outside every slot); `isLoose`: whether the rhythm has a payday outside every slot; `lumps`:
 *   the slots' deposits left as money because the pay had stopped
 */
function readSlots(stream, cadence, todayN) {
  const { list, onDay } = stream;
  const period = CADENCES[cadence].days;
  /** How long before its usual day a paycheck paid early is looked for: half a period, and a week at least. */
  const reach = Math.max(period / 2, SLOT_WIDTH);
  const sched = scheduleOf(cadence, stream.days, todayN);
  const { grid } = sched;

  // each deposit's slot: the usual day nearest it within reach (of two as near, the earlier), by a binary search
  const slotOf = new Array(list.length);
  const held = new Array(grid.length).fill(false);
  // per gap between two usual days, the day of its newest deposit like a paycheck that is in no slot
  const between = new Array(grid.length);
  for (let i = 0; i < list.length; i++) {
    const { n, cents } = list[i];
    const after = firstAfter(grid, n);
    let slot = -1;
    if (after > 0 && n - grid[after - 1] <= SLOT_DAYS) slot = after - 1;
    if (after < grid.length && grid[after] - n <= SLOT_DAYS && (slot === -1 || grid[after] - n < n - grid[slot])) slot = after;
    slotOf[i] = slot;
    if (slot !== -1) held[slot] = true;
    else if (after > 0 && after < grid.length && isLike(cents, stream.mid)) between[after - 1] = n;
  }

  // where the rhythm begins: going back from the newest, three gaps in a row that each hold a deposit like a paycheck
  // between the slots, a period apart (to 3 days), with the slots between them held too, are another rhythm: twice the
  // paychecks (a weekly pay before an every-14-days one). With those slots empty the pay's own days are moving
  const isApart = (i) => Math.abs(between[i] - between[i - 1] - period) <= SLOT_DAYS;
  let from = -Infinity;
  for (let i = grid.length - 1; i > 1; i--) {
    if (!isApart(i) || !isApart(i - 1) || !held[i] || !held[i - 1]) continue;
    from = grid[i + 1] - SLOT_DAYS;
    break;
  }
  let first = 0;
  while (first < list.length && list[first].n < from) first += 1;

  // the usual day of the last slot, when it ended empty: it lets a late paycheck in
  let missed = null;
  /** A payday outside every slot; `due`: the usual day of the empty slot it is the late one of, or the early one. */
  const loose = (d) => ({ e: null, due: missed, d, count: onDay.get(d.n), parts: NO_PARTS, on: false });
  // the deposits before the rhythm are every one a payday
  const paydays = list.slice(0, first).map(loose);
  const lastN = () => (paydays.length ? paydays[paydays.length - 1].d.n : -Infinity);
  /** Whether the pay had stopped by a deposit's day: 1.6 periods without a payday. */
  const hasStopped = (d) => paydays.length > 0 && d.n - lastN() > LAPSE * period;
  // the deposits that are paydays only if another like them follows a period later, and those of them that are the lumps
  // of a slot
  const waiting = [];
  let lumps = [];

  /**
   * The deposit that waited for this one: like it in amount, half a period or more after the last payday, and a period
   * before this one, or a longer pay period once the pay has 6 paydays.
   */
  const waitedFor = ({ d }) => waiting.find((w) => w.d.n - lastN() >= period / 2 && isLike(d.cents, w.d.cents)
    && PAY_PERIODS.some((days) => (days === period || (days > period && paydays.length >= FEW_PAYDAYS))
      && Math.abs(d.n - w.d.n - days) <= SLOT_DAYS));

  /** The next payday, after the one that waited for it: the pay's days moved, or it came back after a break. */
  const add = (p) => {
    const w = waitedFor(p);
    if (w) {
      paydays.push(w);
      lumps = lumps.filter((lump) => lump !== w);
    }
    paydays.push(p);
    missed = null;
  };

  // the usual paycheck so far (typicalOf), kept until a payday is added
  let usual = 0;
  let usualOf = -1;
  const typical = () => {
    if (usualOf !== paydays.length) usual = typicalOf(stream, paydays);
    usualOf = paydays.length;
    return usual;
  };
  /** Whether an amount is the usual paycheck's, to 15%, or after 6 paydays the last one's: its amount may have changed. */
  const isPaySize = (cents) => isUsual(cents, typical())
    || (paydays.length >= FEW_PAYDAYS && isUsual(cents, paydays[paydays.length - 1].d.cents));
  /** Whether an amount may be a paycheck's: the usual one, or like one when the amounts vary. */
  const isPaycheck = (cents) => isPaySize(cents)
    || (isLike(cents, typical()) && !isSteady(newestCents(paydays, FIT_OCCURRENCES)));

  /**
   * A deposit outside every slot: like a paycheck or of the last one's size, or of any size once the pay has stopped. After
   * a slot that ended empty it is that slot's payday: at once while the pay goes on, since a new schedule's first paycheck
   * is often of another size (three weeks' pay, a raise); once it has stopped only at the usual size (isPaySize), since a
   * last lump looks the same. Any other waits: a second one like it a period later makes both of them paydays (a pay back
   * out of step at another amount, or one whose days moved in its first weeks on record).
   */
  const readLoose = (d) => {
    if (!hasStopped(d) && !isLike(d.cents, typical()) && !isPaySize(d.cents)) return;
    const p = loose(d);
    // two in a row a period apart are the pay's days moved: the first was not early
    const isMoved = followsLoose(p);
    if (isMoved && isEarly(paydays[paydays.length - 1])) paydays[paydays.length - 1].due = null;
    if ((missed !== null && (!hasStopped(d) || isPaySize(d.cents))) || isMoved || waitedFor(p)) add(p);
    else waiting.push(p);
  };

  /** Whether a deposit follows a payday outside every slot, like it in amount and a period later: the pay's days moved. */
  const followsLoose = ({ d }) => {
    const last = paydays[paydays.length - 1];
    return last !== undefined && last.e === null && isLike(d.cents, last.d.cents) && Math.abs(d.n - last.d.n - period) <= SLOT_DAYS;
  };

  /**
   * The paycheck of the slot on usual day `e`, whose deposits are list[start] to list[end - 1], paid more than 3 days
   * early: the first deposit since the last payday within `reach` of `e`, while the slot holds none of half a paycheck or
   * more. Outside every slot the usual paycheck of a steady stream is it at once, as it is in its slot, and any other
   * paycheck (isPaycheck) once the slot is over. Once it is over and held nothing, so is any deposit like a paycheck, as a
   * late one is (readLoose), and one in the slot before.
   * @returns {number}  its place in the list, or -1
   */
  const earlyOf = (e, start, end) => {
    if (start === first || list[start - 1].n <= lastN()) return -1;
    const isOver = todayN > e + SLOT_DAYS;
    for (let k = start; k < end; k++) if (list[k].cents * LIKE >= typical()) return -1;
    let found = -1;
    for (let k = start - 1; k >= first && list[k].n > lastN() && e - list[k].n <= reach; k--) {
      const { cents } = list[k];
      if (hasStopped(list[k]) || (slotOf[k] !== -1 && !(isOver && start === end))) continue;
      const isIt = isOver
        ? isPaycheck(cents) || (start === end && isLike(cents, typical()))
        : isUsual(cents, typical()) && isSteady(newestCents(paydays, FIT_OCCURRENCES));
      if (isIt) found = k;
    }
    return found;
  };

  /** The payday of a slot whose deposits are list[start] to list[end - 1], given its paycheck (paycheckOf). */
  const paydayOf = (slot, start, end, { d, on }) => {
    const same = [];
    for (let k = start; k < end; k++) if (list[k] !== d && list[k].n === d.n) same.push(list[k]);
    return { e: grid[slot], slot, start, end, d, on, same, count: 1 + same.length, parts: NO_PARTS };
  };

  // every usual day from the rhythm's start to the next one an early paycheck may be for, held or not, with the deposits
  // outside the slots in their place
  const firstN = first < list.length ? list[first].n - SLOT_DAYS : Infinity;
  let i = first;
  for (let slot = firstAfter(grid, firstN - 1); slot < grid.length && grid[slot] - reach <= todayN; slot++) {
    const e = grid[slot];
    for (; i < list.length && (slotOf[i] === -1 ? list[i].n < e : slotOf[i] < slot); i++) if (slotOf[i] === -1) readLoose(list[i]);
    let start = i;
    while (i < list.length && slotOf[i] === slot) i += 1;
    const early = earlyOf(e, start, i);
    if (early !== -1) {
      // one from the slot before is no longer among that slot's deposits
      const last = paydays[paydays.length - 1];
      if (last !== undefined && last.e !== null) last.end = Math.min(last.end, early);
      add({ ...loose(list[early]), due: e });
      continue;
    }
    if (i === start) {
      missed = e;
      continue;
    }
    // a paycheck so late that it lands in the next slot, before that period's own: the payday of the slot that ended
    // empty. Between weekly slots, which leave no day free, any amount like a paycheck is; else a refund or a bonus a few
    // days before the paycheck would be
    if (missed !== null) {
      const isLate = (d) => isPaycheck(d.cents) || (cadence === 'weekly' && isLike(d.cents, typical()));
      const late = list.slice(start, i).find(isLate);
      if (late && list.slice(start, i).some((d) => d.n > late.n && isPaycheck(d.cents))) {
        add(loose(late));
        while (list[start].n <= late.n) start += 1;
      }
    }
    const stopped = hasStopped(list[start]);
    // the second paycheck of a pay that came back is the slot's at once, not when its landing days have passed
    const isBack = stopped && list.slice(start, i).some((d) => waitedFor({ d }));
    const chosen = paycheckOf(stream, start, i, e, landingTally(sched, e, paydays), paydays, isBack ? Infinity : todayN);
    if (chosen === null) continue;
    const p = paydayOf(slot, start, i, chosen);
    // once the pay has stopped, a deposit that is not of its size is a last lump, unless a second one like it follows a
    // period later
    if (stopped && !isPaySize(p.d.cents) && !waitedFor(p)) {
      waiting.push(p);
      lumps.push(p);
    } else {
      add(p);
    }
  }
  for (; i < list.length; i++) if (slotOf[i] === -1) readLoose(list[i]);

  // the first 13 paydays read have fewer than 13 before them, so a slot there that holds two or more deposits is read
  // again with its memory made up from the paydays after it: those lie before the earlier ones in the list, the nearest
  // last, so the usual paycheck is read from the 6 before the slot and only what is missing of them from the ones after.
  // A slot with one deposit needs no second reading: once the slot is over its deposit is the payday whatever the memory
  const head = paydays.slice(first, first + LANDING_MEMORY);
  for (let k = 0; k < head.length; k++) {
    const p = head[k];
    if (p.e === null || p.end - p.start < 2) continue;
    const memory = [...head.slice(k + 1).reverse(), ...head.slice(0, k)];
    const chosen = paycheckOf(stream, p.start, p.end, p.e, landingTally(sched, p.e, memory), memory, todayN);
    if (chosen !== null) head[k] = paydays[first + k] = paydayOf(p.slot, p.start, p.end, chosen);
  }

  // the other deposits of a payday's day are part of the payday when the stream pays in parts, else money: 3 of its
  // last 6 paydays held two or more deposits on their day. The first 6 paydays read have no 6 before them: there it is
  // 3 of those 6 themselves, so a payroll that pays in two deposits every payday counts both from its first payday
  for (let k = 0; k < paydays.length; k++) {
    const p = paydays[k];
    if (p.count < 2 || p.e === null) continue;
    const to = Math.max(k, PARTS_MEMORY);
    if (paydays.slice(to - PARTS_MEMORY, to).filter((q) => q.count >= 2).length < PARTS_MIN) continue;
    p.parts = p.same;
  }

  return { cadence, sched, from, before: first, paydays, lumps, isLoose: paydays.some((p, k) => k >= first && p.e === null) };
}

/** Where a reading's newest 13 paydays begin in its paydays, none of them from before its rhythm. */
function newestFrom(read) {
  return Math.max(read.before, read.paydays.length - FIT_OCCURRENCES);
}

/** Whether a payday is a paycheck paid more than 3 days before the usual day of its period. */
function isEarly(p) {
  return p.e === null && p.due !== null && p.due > p.d.n;
}

/**
 * Whether payday `k` of a reading keeps the rhythm's days: it is on a landing day or within a day of its slot's usual
 * day or, outside every slot, a period after the payday before it (to a day): the first paychecks of a schedule that moved.
 */
function keepsDays(read, k) {
  const p = read.paydays[k];
  if (p.e !== null) return p.on || Math.abs(p.d.n - p.e) <= STEP_NEAR;
  return k > 0 && Math.abs(p.d.n - read.paydays[k - 1].d.n - (read.sched.step || CADENCES[read.cadence].days)) <= STEP_NEAR;
}

/**
 * How well a reading's newest 13 paydays keep its rhythm, for the cadence contest: 1 for each on a landing day, and 2
 * for each like a paycheck (half to twice their median). A landing day has to be learned (2 paydays), so with few
 * paydays since the floor a rhythm that is not the payer's can have more of them while it leaves whole paychecks
 * unread: a payday like a paycheck counts more.
 */
function pointsOf(read) {
  const from = newestFrom(read);
  if (from >= read.paydays.length) return 0;
  const usual = median(read.paydays.slice(from).map((p) => p.d.cents));
  let points = 0;
  for (let k = from; k < read.paydays.length; k++) {
    const p = read.paydays[k];
    if (p.on) points += 1;
    if (isLike(p.d.cents, usual)) points += LIKE_POINTS;
  }
  return points;
}

/**
 * Whether a reading's newest 13 paydays, those since an older rhythm ended, are steady in amount, 6 of them or more. The
 * payer's own rhythm is, when its paychecks are; a shorter one that takes the refunds and corrections between them for
 * paydays is not, however many of those fall on its days. It says so only of a reading that accounts for the payer
 * (accountsFor): one that leaves a raise's paychecks as money looks steady too.
 */
function isSteadyRead(read) {
  const newest = read.paydays.slice(newestFrom(read));
  return newest.length >= FEW_PAYDAYS && isSteady(newest.map((p) => p.d.cents));
}

/**
 * The cadence a reading's own paydays fit, from where its rhythm begins: detection's fit on their days, when it gives the
 * reading's cadence. Else each payday is counted on the usual day of its slot, for a paycheck the rule placed in its
 * period's slot (paid early for a holiday, or late) is on time for the rhythm as it is for the slot: a weekly gap is 6 to
 * 8 days and a slot reaches 3 days either side, so two paychecks 2 days or more off their day among the newest 13 would
 * end a weekly pay's rhythm; a late one outside every slot counts on the usual day of the empty slot it fills. It holds
 * only for a reading that keeps its days, 3 in 4 of the paydays in slots within a day of their usual day (every day of a
 * week is in some weekly slot, so deposits on any days would fill them), and with 6 paydays or more when the days fit
 * another cadence (the gaps of a twice-a-month pay fit every 14 days too when weekends and early paychecks shorten
 * them). By the calendar the paydays are counted on their slots, half a month apart when the slots are next to each other
 * on two days of the month: such a schedule's usual days are 13 to 18 days apart and a weekend moves them, so their own
 * distances fit the twice-a-month window or not by the days of the month the schedule keeps (the 1st and the 14th: 7 gaps
 * in 11). A schedule with one day of the month has its slots a month apart, for whichever cadence it is read
 * (sched.apart): a monthly pay read for twice a month, where no two of its days are 13 to 17 days apart, never fits it.
 * @returns {{ fit: object, isOwn: boolean }|null}  `isOwn`: the fit gives the reading's own cadence; else it is the one
 *   their days fit
 */
function ownFit(read) {
  // a stopped pay's last lumps count as the paydays of their slots: a rhythm that takes the payer's new one for lumps
  // (weekly, once the pay went to every 14 days) does not fit it
  const own = [...read.paydays.slice(read.before), ...read.lumps].sort((a, b) => a.d.n - b.d.n);
  const count = own.length;
  const newest = own.slice(-FIT_OCCURRENCES);
  const gaps = gapsOf(newest.map((p) => p.d.n), 0);
  const fit = fitIntervals(gaps, count, payMinimum);
  if (fit && fit.cadence === read.cadence) return { fit, isOwn: true };
  const usualDay = (p) => (p.e !== null ? p.e : p.due !== null ? p.due : p.d.n);
  const byCalendar = read.sched.step === null;
  const bySlot = [];
  let near = 0;
  for (let i = 0; i < newest.length; i++) {
    const p = newest[i];
    if (p.e !== null && Math.abs(p.d.n - p.e) <= STEP_NEAR) near += 1;
    if (i === 0) continue;
    const q = newest[i - 1];
    bySlot.push(byCalendar && p.e !== null && q.e !== null ? (p.slot - q.slot) * read.sched.apart : usualDay(p) - usualDay(q));
  }
  const isKept = near >= FIT_SHARE * newest.filter((p) => p.e !== null).length && (!fit || count >= FEW_PAYDAYS);
  const slotFit = isKept ? fitIntervals(bySlot, count, payMinimum, median(bySlot)) : null;
  if (slotFit && slotFit.cadence === read.cadence) return { fit: slotFit, isOwn: true };
  // one long gap, where a pay every 14 days moved by a week, brings the mean of the gaps nearer twice a month: the middle
  // one still tells whose rhythm it is
  const middle = fitIntervals(gaps, count, payMinimum, median(gaps));
  return middle && middle.cadence === read.cadence ? { fit: middle, isOwn: true } : fit && { fit, isOwn: false };
}

/**
 * Whether a cadence the search found is its payer's own, or a schedule that a payer of no rhythm meets by chance. The
 * search looks for a pay among whatever deposits it is given, over four cadences and every day each can fall on, and the
 * few deposits of a payer's first months (cheques, cash-outs, a person who pays by transfer now and then) meet one of
 * them easily. From where the rhythm begins, all of these have to hold:
 *  - Its paydays are more than the payer's other days of deposits: a pay is the rule and its extras the exception. A pay
 *    steady in amount (3 in 4 of the newest 13 within 15% of the one before, which a raise leaves so) tells its paycheck
 *    by its size, so against it only the days of another deposit like a paycheck count: small refunds paid through a
 *    payroll say nothing against its rhythm.
 *  - A weekly pay, whose slots hold every day of the week, has at least twice as many paydays as other days of a deposit
 *    like a paycheck.
 *  - They keep their days (keepsDays), 3 in 4 of the newest 13. A pay not steady in amount has only its days to tell it
 *    by: 3 in 4 of them are on a landing day, where one that only keeps its day counts half; while there are fewer than 6,
 *    every one is, and twice a month takes 4 (any 3 deposits half a month apart have a pair of days of the month).
 *  - A payer whose words say nothing of pay (wordedAsPay) needs 6 paydays: with fewer, people, cheques and cash-outs meet a
 *    schedule too often, steady in amount or not.
 * @param {object} read  readSlots' reading
 * @param {{ n: number, cents: number }[]} list  the stream's deposits, by day
 * @param {boolean} worded  the bank's words say this payer is pay (or there are no words to read)
 */
function accountsFor(read, list, worded) {
  const newest = read.paydays.slice(newestFrom(read));
  const count = newest.length;
  if (!worded && count < FEW_PAYDAYS) return false;
  const cents = newest.map((p) => p.d.cents);
  const steady = cents.filter((c, i) => i > 0 && isUsual(c, cents[i - 1])).length >= FIT_SHARE * (count - 1);

  const typical = median(cents);
  const mine = new Set(read.paydays.slice(read.before).map((p) => p.d.n));
  const others = new Set();
  const likeMine = new Set();
  for (const d of list) {
    if (d.n < read.from || mine.has(d.n)) continue;
    others.add(d.n);
    if (isLike(d.cents, typical)) likeMine.add(d.n);
  }
  if (mine.size <= (steady ? likeMine : others).size) return false;
  if (read.cadence === 'weekly' && mine.size < 2 * likeMine.size) return false;

  const on = newest.filter((p) => p.on).length;
  const kept = newest.filter((p, i) => keepsDays(read, newestFrom(read) + i)).length;
  if (kept < FIT_SHARE * count) return false;
  if (steady) return true;
  if (count >= FEW_PAYDAYS) return on + kept >= 2 * FIT_SHARE * count;
  return on === count && (read.cadence !== 'semimonthly' || count > PAY_MIN_DAYS);
}

/* ------------------------------------------------------------------ public */

/**
 * Read one pay stream's paydays (this file's header).
 * @param {object[]} rows  the stream's linked bank deposits (`id`, `day`, `amount` in cents), in any order
 * @param {{ floor: string|null, today: string }} opts  the shared floor (flowsection.floorOf) and the game day: rows
 *   before the floor or after the game day are not read
 * @returns {{ paydays: Set<string>, cadence: string|null, fit: { cadence: string, regularity: number, minimum: number }|null,
 *   lastPayday: string|null, firstPayday: string|null, rhythm: object|null }}
 *   `paydays`: the ids of the deposits that are a payday or part of one; every other deposit read is money.
 *   `fit` and `cadence`: the cadence the paydays fit from where the rhythm begins, by their days or the usual days of
 *   their slots (ownFit); null without a rhythm.
 *   `lastPayday`, `firstPayday`: the days of the newest and the oldest payday read.
 *   `rhythm`: the rule's working, which no figure reads (null without a rhythm, when every deposit is a payday):
 *   `cadence` the cadence whose slots were read, `step` its fixed step in days (null by the calendar), `from` the day
 *   the rhythm begins (null: the whole record), `next` the usual day after the last payday's slot (a calendar
 *   schedule's own day of the month) and `usual` the median of the newest 13 paychecks.
 */
export function readStream(rows, opts) {
  const today = isObject(opts) && isYmd(opts.today) ? opts.today : null;
  const floor = isObject(opts) && isYmd(opts.floor) ? opts.floor : null;
  const list = today === null ? [] : depositsOf(rows, floor, today);
  const days = [];
  const onDay = new Map();
  for (const d of list) {
    if (!days.length || days[days.length - 1] !== d.n) days.push(d.n);
    onDay.set(d.n, (onDay.get(d.n) || 0) + 1);
  }
  if (days.length < PAY_MIN_DAYS) return everyDeposit(list);
  const stream = { list, days, onDay, mid: median(list.map((d) => d.cents)) };
  const todayN = numOf(today);
  const worded = wordedAsPay(list);

  // the rhythm: the cadence the deposit days fit keeps the record while its reading leaves no money and no payday outside
  // its slots (a twice-a-month pay read on a 14-day step drifts out of them), so a record with nothing odd keeps the
  // cadence its days have. Else every other pay cadence that accounts for the payer stands against it, and the one whose
  // newest 13 paydays keep it best wins: a steady one first (the first fit counts as steady only when it accounts for the
  // payer too)
  const plain = fitDays(days);
  const readAs = (cadence) => {
    const read = readSlots(stream, cadence, todayN);
    // a paycheck paid more than 3 days early is its slot's payday, and says nothing of the rhythm: a rhythm that is not the
    // payer's finds its paychecks there, so each reading is judged by its other paydays. On a short record those may be
    // too few to fit (three monthly ones, with the early one's month missing between them): the cadence the deposit days
    // fit is then judged by all of them
    const told = { ...read, paydays: read.paydays.filter((p) => !isEarly(p)) };
    const own = ownFit(told) || (plain && cadence === plain.cadence ? ownFit(read) : null);
    if (!own) return null;
    const isPayer = accountsFor(told, list, worded);
    return { read, ...own, isPayer, score: [isPayer && isSteadyRead(told) ? 1 : 0, pointsOf(told), own.fit.regularity] };
  };
  const first = plain && readAs(plain.cadence);
  let best = first;
  if (!first || first.read.paydays.length < list.length || first.read.isLoose) {
    for (const cadence of PAY_CADENCES) {
      if (plain && cadence === plain.cadence) continue;
      const one = readAs(cadence);
      if (one && one.isOwn && one.isPayer && (!best || isMore(one.score, best.score))) best = one;
    }
  }
  if (!best) return everyDeposit(list);
  const { read, fit } = best;

  const paydays = new Set();
  for (const p of read.paydays) {
    paydays.add(p.d.id);
    for (const part of p.parts) paydays.add(part.id);
  }
  const last = read.paydays[read.paydays.length - 1];
  const { grid, own: ownDays } = read.sched;
  const next = firstAfter(grid, last.e === null ? Math.max(last.d.n, last.due) : last.e);
  return {
    paydays,
    cadence: fit.cadence,
    fit,
    lastPayday: dayOf(last.d.n),
    firstPayday: dayOf(read.paydays[0].d.n),
    rhythm: {
      cadence: read.cadence,
      step: read.sched.step,
      from: read.from === -Infinity ? null : dayOf(read.from),
      next: next < grid.length ? dayOf(ownDays ? ownDays[next] : grid[next]) : null,
      usual: median(newestCents(read.paydays, FIT_OCCURRENCES)),
    },
  };
}

/**
 * Whether the bank's words for a payer's deposits say it is pay (detection's pay wording), or there are none to read.
 * They are the bank's own, the same on every device: no name the owner gave and no filing.
 */
function wordedAsPay(list) {
  return list.some((d) => PAYROLL_WORDS.test(d.raw.slice(0, MAX_TEXT))) || list.every((d) => !d.raw);
}

/** The reading with no rhythm: every deposit a payday, as before the rule. */
function everyDeposit(list) {
  return {
    paydays: new Set(list.map((d) => d.id)),
    cadence: null,
    fit: null,
    lastPayday: list.length ? dayOf(list[list.length - 1].n) : null,
    firstPayday: list.length ? dayOf(list[0].n) : null,
    rhythm: null,
  };
}

/**
 * The deposits the rule reads, by day and then as isFirstOfDay tells two of one day apart: whole positive cents on a day
 * from the floor to the game day.
 */
function depositsOf(rows, floor, today) {
  const list = [];
  for (const tx of Array.isArray(rows) ? rows : []) {
    if (!isObject(tx) || typeof tx.id !== 'string' || typeof tx.day !== 'string') continue;
    if (tx.day > today || (floor !== null && tx.day < floor)) continue;
    const cents = Math.round(tx.amount);
    const n = numOf(tx.day);
    if (!(cents > 0) || !Number.isInteger(n)) continue;
    const print = typeof tx.fp === 'string' ? tx.fp : '';
    list.push({ id: tx.id, n, cents, print, raw: typeof tx.raw === 'string' ? tx.raw : '' });
  }
  return list.sort((a, b) => a.n - b.n || (isFirstOfDay(a, b) ? -1 : 1));
}

/** streamPaydays' memo: stream id -> [{ key, read }], the latest used first. A reading is a pure function of what its key holds. */
const MEMO = new Map();

/**
 * The paydays of every stream with linked bank deposits: stream id -> its reading (readStream). The deposits are the
 * rows detection linked (`streamId`): bank deposits that count as income, pending ones included, as detection reads
 * them. Each stream's reading is kept and made again only when its floor, the game day or its deposits change (any id, day,
 * amount or bank's words), so the ledgers of one day read it once; the readings of a few game days are kept side by side,
 * so the ledgers of earlier days that every refresh makes read theirs once too.
 * @param {object} state
 * @param {string} today  the game day (ledger.todayOf)
 * @param {string|null} floor  the shared floor, flowsection.floorOf(state): this file imports neither the ledger nor
 *   the section, so the caller reads it. Null: no floor is known, and every linked deposit is read
 * @returns {Map<string, object>}  the readings are shared: read them, never change them
 */
export function streamPaydays(state, today, floor) {
  const out = new Map();
  if (!isObject(state) || !isYmd(today)) return out;
  const from = isYmd(floor) ? floor : null;
  const groups = new Map();
  for (const tx of Array.isArray(state.txs) ? state.txs : []) {
    if (!isObject(tx) || tx.streamId == null || !isLinkedDeposit(tx)) continue;
    if (tx.day > today || (from !== null && tx.day < from)) continue;
    const group = groups.get(tx.streamId);
    if (group) group.push(tx);
    else groups.set(tx.streamId, [tx]);
  }
  for (const [id, rows] of groups) {
    let key = from + ' ' + today;
    for (const tx of rows) key += '\n' + tx.id + ' ' + tx.day + ' ' + tx.amount + ' ' + tx.fp + ' ' + tx.raw;
    let kept = MEMO.get(id);
    if (!kept) {
      if (MEMO.size >= MEMO_STREAMS) MEMO.clear();
      MEMO.set(id, (kept = []));
    }
    const at = kept.findIndex((one) => one.key === key);
    const found = at < 0 ? { key, read: readStream(rows, { floor: from, today }) } : kept[at];
    // the latest used first; past the last place the reading longest unused goes
    if (at !== 0) {
      if (at > 0) kept.splice(at, 1);
      kept.unshift(found);
      if (kept.length > MEMO_READINGS) kept.pop();
    }
    out.set(id, found.read);
  }
  return out;
}

/** A bank deposit detection links to a stream (detect.isBankRow and isDeposit): income the bank reported, not superseded. */
function isLinkedDeposit(tx) {
  return typeof tx.id === 'string' && typeof tx.day === 'string' && tx.source !== 'manual' && tx.kind === 'income' && tx.flow === 'in'
    && !tx.matchId && Number.isFinite(tx.amount) && tx.amount > 0;
}

function isObject(x) {
  return x !== null && typeof x === 'object';
}
