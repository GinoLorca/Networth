/**
 * The brief's newer parts (ARCHITECTURE.md section 3.13, format brief/2): the figures of the screens the first brief did
 * not hold. Each one is read from the module its screen reads, so the brief and the screen never disagree:
 *
 *   expensesOf  Expenses by calendar month, by category and by day, and the bills still to come   (model/expenses.js)
 *   earnsOf     what the owner marked as earning, and not, by kind of thing                       (model/earning.js)
 *   nowOf       net worth in the "Right now" view                                                (model/worthview.js)
 *   healthOf    the four factors of the overall reading, and the reading                         (model/assess.js)
 *   budgetOf    the daily budget: the baseline, the month's score, the running total             (model/ledger.js)
 *   planOf      the targets by category and what the plan would free                             (model/flowplan.js)
 *   sourcesOf   money in by the kind of its source, never by its name                            (model/inlets.js)
 *
 * As in brief.js: whole cents, dates and codes, no name, no id, no single transaction. A day is told as its total alone:
 * one category of one day is often one purchase, so that split stays on the device.
 *
 * Pure: the record in, plain values out.
 */

import { addDays } from './dates.js';
import { monthExpenses, dayExpenses } from './expenses.js';
import { earningSplit } from './earning.js';
import { worthView } from './worthview.js';
import { assess } from './assess.js';
import { flowPlan } from './flowplan.js';
import { moneyInBySource } from './inlets.js';

export const BRIEF_MONTHS = 13;
const PLAN_DAYS = 30;
const SOURCE_WINDOWS = [30, 90, 365];

const whole = (n) => (Number.isFinite(n) ? Math.round(n) || 0 : 0);
const orNull = (n) => (Number.isFinite(n) ? Math.round(n) || 0 : null);
const sumOf = (rows, pick) => rows.reduce((n, row) => n + pick(row), 0);

/**
 * The months on record, the one under way first, each as Expenses shows it; every day of the newest two; the bills the
 * month still holds. `codeOf(id)` is what a bill is, in the brief's own codes.
 */
export function expensesOf(state, nowMs, ledger, codeOf) {
  const months = [];
  let m = monthExpenses(state, nowMs, { ledger });
  const now = m;
  const days = [];
  const gaps = [];
  for (;;) {
    if (months.length < 2) gaps.push(...m.gaps.filter((one) => !(m.current && one.kind === 'none')).map((one) => ({ ...one, ym: m.ym })));
    if (months.length < 2) days.push(...m.days.map((one) => ({ day: one.day, cents: whole(one.cents), bills: whole(one.bills), est: !!one.est, status: one.status })));
    months.push({
      ym: m.ym, from: m.from, to: m.to, current: m.current, partial: m.partial, days: m.daysIn,
      cents: whole(m.total), est: !!m.est, perDay: orNull(m.perDay), back: whole(m.back), cash: whole(m.cash),
      // how much of the month another device's count adds to, or takes off, the purchases read here (months.js)
      elsewhere: whole(m.away),
      groups: m.groups.map((group) => ({
        key: group.key, cents: whole(group.cents),
        rows: group.rows.filter((row) => row.cents !== 0 || row.parts.some((part) => part.cents !== 0))
          .map((row) => ({ key: row.key, cents: whole(row.cents), parts: row.parts.filter((part) => part.cents !== 0).map((part) => ({ category: part.category, cents: whole(part.cents) })) })),
      })),
    });
    if (m.prev === null || months.length >= BRIEF_MONTHS) break;
    m = monthExpenses(state, nowMs, { ledger, day: m.prev });
  }
  const day = (one) => ({ day: one.day, cents: whole(one.cents), est: !!one.est, status: one.status });
  return {
    months, days,
    today: day(dayExpenses(ledger, ledger.today)), yesterday: day(dayExpenses(ledger, addDays(ledger.today, -1))),
    late: now.late, unposted: whole(now.unposted.cents),
    due: now.due.slice(0, 200).map((one) => ({ day: one.day, what: codeOf(one.id), cents: Math.max(0, whole(one.amount)), overdue: !!one.overdue })),
    dueCents: whole(now.dueCents), full: whole(now.full),
    // the payments the owner ticks: how much of the month only the tick shows, how many of them the bank may show too, and
    // what the newest two months may lack
    ticked: { count: now.hand.count, cents: whole(now.hand.cents), asks: now.asks.length },
    gaps: gaps.map((one) => ({ ym: one.ym, what: codeOf(one.id), kind: one.kind, cents: Math.max(0, whole(one.cents)), day: one.day })).slice(0, 60),
    plans: now.groups.flatMap((group) => group.rows).filter((row) => row.plan && row.plan.from !== 'bills').map((row) => ({
      key: row.key, from: row.plan.from, cents: whole(row.plan.cents), spent: whole(row.plan.spent), left: whole(row.plan.left),
      parts: row.plan.parts.map((part) => ({ category: part.category, cents: whole(part.cents), amount: whole(part.amount), every: part.every, times: part.times })),
    })),
  };
}

/** The assets that can be marked, by the owner's mark, and each kind of thing within it. */
export function earnsOf(state, accounts, valueOf) {
  const split = earningSplit(state, accounts, valueOf);
  const one = (mark) => {
    const { rows, cents } = split[mark];
    const kinds = new Map();
    for (const row of rows) {
      const held = kinds.get(row.account.type) || { kind: row.account.type, count: 0, cents: 0 };
      held.count += 1;
      held.cents += row.cents;
      kinds.set(row.account.type, held);
    }
    return { count: rows.length, cents, kinds: [...kinds.values()].sort((a, b) => b.cents - a.cents || (a.kind < b.kind ? -1 : 1)) };
  };
  return { cents: split.total, yes: one('yes'), no: one('no'), none: one('none') };
}

/** Net worth as "Right now" shows it: cash and investments minus cards, and what is on its way to the bank. */
export function nowOf(ledger, accounts) {
  return whole(worthView({ worthView: { mode: 'now' } }, ledger, accounts).position.live);
}

/** The reading of financial health: a step for each factor, and the one they make together. */
export function healthOf(state, nowMs, ledger) {
  const all = assess(state, nowMs, { ledger });
  return { overall: all.symbol, networth: all.material.symbol, liquidity: all.time.symbol, debt: all.structure.symbol, savings: all.initiative.symbol };
}

/** The daily budget: the baseline in force today, this month's score and the total under baseline; null before it begins. */
export function budgetOf(state, ledger) {
  const segments = (Array.isArray(state.habits) ? state.habits : []).filter((one) => one && one.from <= ledger.today).sort((a, b) => (a.from < b.from ? -1 : 1));
  const segment = segments[segments.length - 1];
  if (!segment) return null;
  const table = ledger.monthTable(ledger.today.slice(0, 7));
  return {
    since: segments[0].from, work: whole(segment.work), off: whole(segment.off), winWork: whole(segment.winWork), winOff: whole(segment.winOff),
    halves: Math.round(table.score * 2), played: table.played, clean: table.cleanSheets,
    // the convenience spending of the month's scored days: the baseline less what came in under it
    spent: whole(sumOf(table.rounds.filter((round) => round.result !== null && round.status !== 'prematch'), (round) => round.conv)),
    kept: whole(table.kept), total: whole(ledger.edge().kept),
  };
}

/** The owner's targets by category with the month's pace, and what the plan would free a month. */
export function planOf(state, nowMs, ledger) {
  const plan = flowPlan(state, nowMs, PLAN_DAYS, { ledger });
  return {
    targets: [...plan.targets.map((one) => ({ category: one.category, cents: whole(one.cents), pace: orNull(one.pace) })),
      ...plan.gameTargets.map((one) => ({ category: one.category, cents: whole(one.cents), pace: null }))].slice(0, 60),
    cut: Math.max(0, whole(plan.cut.perMonth)), review: Math.max(0, whole(plan.review.perMonth)), frees: Math.max(0, whole(plan.total.perMonth)),
  };
}

/** Money in by the kind of its source over 30, 90 and 365 days. The names of the sources stay on the device. */
export function sourcesOf(state, nowMs, ledger) {
  return SOURCE_WINDOWS.map((days) => {
    const read = moneyInBySource(state, nowMs, days, { ledger });
    const kinds = new Map();
    for (const row of read.rows) {
      const held = kinds.get(row.kind) || { kind: row.kind, count: 0, cents: 0 };
      held.count += 1;
      held.cents += whole(row.cents);
      kinds.set(row.kind, held);
    }
    return {
      days, covered: read.window.covered, kinds: [...kinds.values()].sort((a, b) => b.cents - a.cents || (a.kind < b.kind ? -1 : 1)),
      unfiled: whole(read.unfiled.cents), apart: whole(read.windfalls.cents),
    };
  });
}
