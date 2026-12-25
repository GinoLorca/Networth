/**
 * The plan (The plan / Plan on the page, ARCHITECTURE 9): what the owner's cuts, the daily game's win line and the
 * category targets would free a month, a goal per source with its progress, and what the plan is worth in money in.
 *
 *   flowPlan(state, nowMs, days)          every figure of the section but the income ladder (forecast.incomeLadder)
 *   categoryPaces(state, rows, marked, covered)   what each category costs a month
 *   PLAN_PACE_DAYS                        no pace is read from fewer days on record than this
 *
 * How it counts:
 * - A pace is the page's period, over the days of it on record, as a month (flows.perMonth), so the daily game's is
 *   Hanging pieces' own figure. Under 14 days on record no pace is read.
 * - What a part would free is its pace less what the owner holds it to, never below 0. Each part is rounded to a whole
 *   dollar before it is added, so the column adds up as shown, and a year is 12 times the month shown.
 * - No saving counts twice: a line marked to cut leaves its category's pace, a move of the daily game counts in the
 *   daily game alone, and a target on a daily-game category counts nowhere (the win line is that budget).
 * - Nor does one already made: a line not charged for a period and a half has stopped, whatever keeps it in the Book, and
 *   one that pays a card or a loan on record is no cost (book.idleLines). Neither is counted, as a cut or in a pace.
 * - A goal's rate is what was filed to its source over the last 365 days, or since the shared floor, scaled from the
 *   days on record; a One-off is never scaled. Windfalls and money not yet filed are in no rate.
 *
 * Everything here is a measurement of the past or a scenario, never a prediction; the page labels each. It writes nothing.
 * Pure: no clock (`nowMs` is given), no DOM, no storage.
 */

import { CADENCES, CATEGORIES, klassOf } from './schema.js';
import { addDays, diffDays, isYmd } from './dates.js';
import { ratio } from './money.js';
import { makeLedger } from './ledger.js';
import { annualCost, bookTotals } from './book.js';
import { UNFILED, cutLines, leaks, perMonth, windowsOf } from './flows.js';
import { IN_DAYS, attribute, queueFrom } from './inlets.js';
import { floorOf, lookOf } from './flowsection.js';
import { MIN_ANNUALISED_DAYS } from './forecast.js';

/** A pace is read from this many days on record in the period (the match needs as many before its win line). */
export const PLAN_PACE_DAYS = 14;

/** Whole dollars, in cents: what the section shows, and so what it adds. */
const dollars = (cents) => Math.round(cents / 100) * 100;

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/* ------------------------------------------------------------------ the paces */

/**
 * What every category costs a month, read once: the period's purchases net of refunds as a month, and each running line
 * of the Book at its own cost a month in place of its charges, whether the period holds one or not (a yearly bill is a
 * twelfth a month, never a month's whole). A payment the owner sends is no such line, nor one that stopped or is no
 * spending (book.idleLines): the rows it has count as they are. Left out: the daily game's moves, and, of `pace`, every
 * line marked to cut (`cutOut` says that one was) but a loan's payment, which a cut would not free. `whole` keeps those
 * lines as if none were marked: what the category costs, whatever verdict its lines carry.
 * @param {object} state
 * @param {object[]} rows      the period's purchases and refunds (ledger.spendRows)
 * @param {{ cutIds: Set<string>, idle: (rec: object) => string|null }} marked  the lines marked (flows.cutLines)
 * @param {number} covered     the days of the period on record
 * @returns {(category: string) => { pace: number, whole: number, cutOut: boolean }}  the paces in whole dollars
 */
export function categoryPaces(state, rows, marked, covered) {
  const { cutIds, idle } = marked;
  const spent = new Map();
  const cost = new Map();
  // the same two of the lines marked to cut
  const cutSpent = new Map();
  const cutCost = new Map();
  const cutOut = new Set();
  const add = (map, category, cents) => map.set(category, (map.get(category) || 0) + cents);
  const running = new Set();
  for (const rec of Array.isArray(state.recurring) ? state.recurring : []) {
    const why = rec && rec.active ? idle(rec) : null;
    if (!rec || !rec.active || (why && why !== 'debt')) continue;
    const month = Math.round(annualCost(rec) / 12);
    const marked = cutIds.has(rec.id) && !why;
    if (marked) cutOut.add(rec.category);
    if (rec.byHand === true || !(month > 0)) continue;
    running.add(rec.id);
    add(marked ? cutCost : cost, rec.category, month);
  }
  for (const tx of rows) {
    if (tx.klass === 'game' || (tx.recurringId != null && running.has(tx.recurringId))) continue;
    const category = tx.category || UNFILED;
    const marked = tx.recurringId != null && cutIds.has(tx.recurringId);
    if (marked) cutOut.add(category);
    add(marked ? cutSpent : spent, category, (tx.flow === 'in' ? -1 : 1) * Math.round(tx.amount));
  }
  const of = (map, category) => map.get(category) || 0;
  const month = (cents, bills) => dollars(perMonth(Math.max(0, cents), covered) + bills);
  return (category) => ({
    pace: month(of(spent, category), of(cost, category)),
    whole: month(of(spent, category) + of(cutSpent, category), of(cost, category) + of(cutCost, category)),
    cutOut: cutOut.has(category),
  });
}

/* ------------------------------------------------------------------ the parts */

/**
 * What the period's moves of the daily game hold of the running lines marked to cut, which their cut frees already: a
 * charge of such a line the owner filed to the daily game by hand. It is still linked to the line, or free, at the line's
 * merchant and account and within 10% of its price, with no other charge of the line within half a period of it.
 */
function cutInGame(state, rows, running) {
  const game = rows.filter((tx) => tx.klass === 'game' && tx.flow !== 'in');
  const taken = new Set();
  for (const { id } of game.length ? running : []) {
    const rec = state.recurring.find((one) => one && one.id === id);
    const off = (tx) => Math.abs(tx.amount - rec.amount);
    const own = rows.filter((tx) => tx.recurringId === id);
    const like = game.filter((tx) => tx.recurringId == null && !taken.has(tx) && rec.mkey && tx.mkey === rec.mkey
      && (rec.accountId == null || tx.accountId === rec.accountId) && off(tx) <= rec.amount / 10);
    for (const tx of own) if (tx.klass === 'game') taken.add(tx);
    for (const tx of like.sort((a, b) => off(a) - off(b))) {
      if (own.some((one) => Math.abs(diffDays(one.day, tx.day)) < CADENCES[rec.cadence].days / 2)) continue;
      own.push(tx);
      taken.add(tx);
    }
  }
  return [...taken].reduce((cents, tx) => cents + Math.round(tx.amount), 0);
}

/**
 * The daily game against its win line: every covered day held to the line of its own kind, in force today; null with none.
 * `out`: the cents of its moves that a line marked to cut frees (cutInGame), left out of the pace as a target's are.
 */
function gamePart(state, nowMs, days, ledger, w, read, given, out) {
  const { segment } = ledger.habitFor(ledger.today);
  if (!segment) return null;
  const line = (cents) => (Number.isFinite(cents) && cents > 0 ? Math.round(cents) : 0);
  const [work, off] = [line(segment.winWork), line(segment.winOff)];
  if (!read) return { work, off, pace: null, save: 0, under: 0, cutOut: false };
  // the period's money as Hanging pieces shows it (null there when nothing was spent, net of refunds)
  const { game } = given || leaks(state, nowMs, days, { ledger });
  const spent = Math.max(0, (game ? game.cents : 0) - out);
  let allowed = 0;
  for (let day = w.from; day <= w.to; day = addDays(day, 1)) allowed += ledger.dayType(day) === 'work' ? work : off;
  return {
    work, off, pace: Math.round(spent / w.covered),
    save: dollars(perMonth(Math.max(0, spent - allowed), w.covered)),
    under: dollars(perMonth(Math.max(0, allowed - spent), w.covered)),
    cutOut: out > 0,
  };
}

/** The targets the owner set, by what each would free; those on the daily game's categories apart, counted nowhere. */
function targetParts(state, read, paceOf) {
  const held = state.settings && state.settings.targets && typeof state.settings.targets === 'object' ? state.settings.targets : {};
  const targets = [];
  const gameTargets = [];
  let widest = null;
  for (const category of Object.keys(CATEGORIES)) {
    if (category === UNFILED) continue;
    const klass = klassOf(category);
    const cents = held[category];
    if (Number.isInteger(cents) && cents > 0) {
      if (klass === 'game') { gameTargets.push({ category, cents }); continue; }
      const { pace, whole, cutOut } = paceOf(category);
      targets.push({
        category, cents, cutOut, pace: read ? pace : null, whole: read ? whole : null,
        save: read ? Math.max(0, dollars(pace - cents)) : 0, under: read ? Math.max(0, dollars(cents - pace)) : 0,
      });
    } else if (read && klass === 'want') {
      // the extra the invitation names: the one that costs the most a month, with no target yet
      const { pace } = paceOf(category);
      if (pace > 0 && (!widest || pace > widest.pace)) widest = { category, pace };
    }
  }
  targets.sort((a, b) => b.save - a.save || (b.pace || 0) - (a.pace || 0) || byText(a.category, b.category));
  return { targets, gameTargets, widest };
}

/* ------------------------------------------------------------------ the goals */

/** Days without money before which no source has gone quiet: a month and a half, as a monthly bill ends. */
const QUIET_DAYS = 45;

/**
 * The day of a source's last money once it has gone quiet, else '': none for one and a half times the longest it has gone
 * between two paydays, so one paid each quarter is not quiet in between.
 */
function quietSince(rows, today) {
  const days = [...new Set(rows.map(({ tx }) => tx.day))].sort();
  if (!days.length) return '';
  const last = days[days.length - 1];
  const longest = days.reduce((most, day, i) => (i ? Math.max(most, diffDays(days[i - 1], day)) : most), 0);
  return diffDays(last, today) > Math.max(QUIET_DAYS, longest * 1.5) ? last : '';
}

/**
 * A goal against its source's rate. `state`: 'none', no money of it on record; 'early', under 60 days on record, so no
 * rate is read (a One-off, never scaled, says what it brought); 'short' or 'met'. `short` is the gap a month and
 * `shortYear` a year (a yearly goal's month is its year ÷ 12), `over` what is past a goal met, in the goal's own period.
 * `last` is the day it was last paid once it has gone quiet, else '': a rate over a year holds for months after a job has
 * ended. `before` is its money from before the year, looked up only when it had none in it.
 */
function goalOf(inlet, got, days, before, today) {
  const { per, cents: goal } = inlet.goal;
  const received = got ? got.cents : 0;
  const full = days >= IN_DAYS;
  const base = {
    id: inlet.id, name: inlet.name, kind: inlet.kind, focus: inlet.focus, per, goal, received, est: !!got && got.est, days, full,
    rate: 0, fraction: 0, short: 0, shortYear: 0, over: 0, last: quietSince((got || before || { rows: [] }).rows, today),
  };
  const gapOf = (gap) => (per === 'month'
    ? { short: gap, shortYear: gap * 12 }
    // a gap of a few dollars a year is cents a month, never a $0
    : { short: dollars(gap / 12) || Math.round(gap / 12), shortYear: gap });
  // no money of it on record at all; one paid only before these 12 months reads a rate of nothing over them instead
  if (!got && !before) return { ...base, state: 'none', ...gapOf(goal) };
  const once = inlet.kind === 'oneoff';
  if (days < MIN_ANNUALISED_DAYS && !once) return { ...base, state: 'early', rate: null };
  const year = full || once ? received : Math.round(received * IN_DAYS / days);
  const rate = per === 'month' ? dollars(year / 12) : full || once ? year : dollars(year);
  const gap = dollars(goal - rate);
  return { ...base, rate, fraction: ratio(rate, goal), state: gap > 0 ? 'short' : 'met', ...(gap > 0 ? gapOf(gap) : { over: Math.abs(gap) }) };
}

/** The live sources, those with a goal and those without, each by the money it brought in the year, most first. */
function goalParts(ledger, look, floor) {
  const today = ledger.today;
  const from = queueFrom(today, floor);
  const days = isYmd(floor) && floor <= today ? diffDays(from, today) + 1 : 0;
  const live = [...look.inlets.values()].filter((inlet) => !inlet.removed && !inlet.gone);
  const got = days && live.length ? attribute(look, ledger.moneyIn(from, today).rows).sources : new Map();
  const goals = live.filter((inlet) => inlet.goal);
  // a source with no money in the year may have some before it: read only when one needs it
  const silent = days && floor < from && goals.some((inlet) => !got.has(inlet.id));
  const earlier = silent ? attribute(look, ledger.moneyIn(floor, addDays(from, -1)).rows).sources : new Map();
  const cents = (inlet) => (got.has(inlet.id) ? got.get(inlet.id).cents : 0);
  const order = (a, b) => b.cents - a.cents || byText(a.name, b.name) || byText(a.id, b.id);
  return {
    live,
    goals: goals.map((inlet) => goalOf(inlet, got.get(inlet.id), days, earlier.get(inlet.id), today))
      .sort((a, b) => b.received - a.received || byText(a.name, b.name) || byText(a.id, b.id)),
    without: live.filter((inlet) => !inlet.goal).map((inlet) => ({ id: inlet.id, name: inlet.name, cents: cents(inlet) })).sort(order),
  };
}

/**
 * The source the bridge names: the live one tagged last (then the smaller id), else the one furthest from its goal a month,
 * else none. A One-off is paid once, and a source gone quiet pays no more: there is nothing of either to grow, so it is
 * named only when the owner tagged it.
 */
function bridgeSource(look, live, goals) {
  const inlets = look.copy.inlets || {};
  const stamp = (one) => (inlets[one.id] && inlets[one.id].focus ? inlets[one.id].focus.at : 0);
  const tagged = live.filter((one) => one.focus).sort((a, b) => stamp(b) - stamp(a) || byText(a.id, b.id));
  const short = goals.filter((one) => one.short > 0 && one.kind !== 'oneoff' && !one.last).sort((a, b) => b.short - a.short || byText(a.id, b.id));
  return tagged[0] || short[0] || null;
}

/* ------------------------------------------------------------------ the plan */

/**
 * Every figure of the plan but the income ladder.
 * @param {object} state
 * @param {number} nowMs
 * @param {number} days  the page's period: 30, 90 or 365
 * @param {{ ledger?: object, look?: object, leaks?: object }} [opts]  the page's own ledger, lookOf and leaks, when it has them
 * @returns {{
 *   window: object, read: boolean, empty: boolean,
 *   cut: { perMonth: number, lines: object[], stopped: object[], apart: object[] }, review: { perMonth: number, names: string[] },
 *   game: { work: number, off: number, pace: number|null, save: number, under: number, cutOut: boolean }|null,
 *   targets: { category: string, cents: number, pace: number|null, whole: number|null, cutOut: boolean, save: number, under: number }[],
 *   gameTargets: { category: string, cents: number }[], widest: { category: string, pace: number }|null,
 *   total: { perMonth: number, perYear: number }, goals: object[], without: { id: string, name: string, cents: number }[],
 *   bridge: { cents: number, id: string|null, name: string }|null }}
 *   `read`: the period holds enough days for a pace; `empty`: the owner has set nothing (a target on a daily-game
 *   category, which counts nowhere, aside), so the section reads as an invitation; `bridge` is null while no pace is read.
 */
export function flowPlan(state, nowMs, days, opts) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const ledger = o.ledger || makeLedger(state, nowMs);
  const floor = floorOf(state);
  const w = windowsOf(ledger.today, days, floor);
  const read = w.covered >= PLAN_PACE_DAYS;

  const book = bookTotals(state, ledger.today);
  const marked = cutLines(state, ledger.today);
  const cut = { perMonth: dollars(book.cut), lines: marked.running, stopped: marked.stopped, apart: marked.apart };
  const review = { perMonth: dollars(book.review), names: marked.review };
  const rows = read ? ledger.spendRows(w.from, w.to) : [];
  const game = gamePart(state, nowMs, days, ledger, w, read, o.leaks, cutInGame(state, rows, marked.running));
  const { targets, gameTargets, widest } = targetParts(state, read, categoryPaces(state, rows, marked, w.covered));
  const month = cut.perMonth + (game ? game.save : 0) + targets.reduce((n, one) => n + one.save, 0);

  const look = o.look || lookOf(state);
  const { live, goals, without } = goalParts(ledger, look, floor);
  const to = read && month > 0 ? bridgeSource(look, live, goals) : null;
  return {
    window: w, read, cut, review, game, targets, gameTargets, widest, goals, without,
    total: { perMonth: month, perYear: month * 12 },
    bridge: read && month > 0 ? { cents: month, id: to ? to.id : null, name: to ? to.name : '' } : null,
    empty: !cut.lines.length && !cut.stopped.length && !cut.apart.length && !review.names.length && !targets.length && !goals.length,
  };
}
