/**
 * Money in and out, pass 4: the figures of the plan (model/flowplan.js) and the lines marked to cut (flows.cutLines):
 * the goals with their rates, the bridge, the daily game held to its win line, the targets' paces, the total, and the
 * same plan on two devices. Every payer, merchant and figure here is invented.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CADENCES, CATEGORIES, defaultState, klassOf, makeAccount, makeRecurring } from '../js/model/schema.js';
import { addDays, diffDays } from '../js/model/dates.js';
import { makeLedger } from '../js/model/ledger.js';
import { annualCost, bookTotals, heardDays } from '../js/model/book.js';
import { UNFILED, cutLines, leaks, perMonth, stillCharging } from '../js/model/flows.js';
import { addByHand, tickByHand } from '../js/model/byhand.js';
import { merchantKeyOf } from '../js/model/corrections.js';
import { incomeLadder } from '../js/model/forecast.js';
import { decideLine, exportFlows, noteInto, noteTarget, readFlows, seedFlows, storedFlows } from '../js/model/flowsection.js';
import { fileText, readSharedFile } from '../js/model/share.js';
import { WINDFALL, editInlet, fileDeposit, inletsOf, makeInlet } from '../js/model/inlets.js';
import { PLAN_PACE_DAYS, categoryPaces, flowPlan } from '../js/model/flowplan.js';
import {
  CHEQUE, MIN, NOW, PAYROLL, TODAY, ZELLE_A, ZELLE_B, bankRecord, deviceOf, every, item, memory, refresh, reportIn, row, settle,
} from './helpers/inlets-fixture.mjs';

const SHOP = 'TIDEWATER TOYS 11';
const ARCADE = 'PIXEL PARLOR ARCADE';
const CAFE = 'FERNLEAF CAFE 0042';
const VIDEO = 'COPPERLEAF VIDEO 800-555';
const RADIO = 'LANTERN RADIO 800-444';
const CLOUD = 'KITEFIELD CLOUD 800-777';

const DAY = 86400000;
const id = (n) => 'n' + String(n).padStart(13, '0');
const clone = (x) => JSON.parse(JSON.stringify(x));

/** A record whose first day is `first`: one grocery run that day, then what `fill` adds; read by detection and seeded. */
function record(first, fill = () => {}) {
  const s = bankRecord();
  row(s, first, -3000, 'QUARRY MARKET 118');
  fill(s);
  refresh(s, NOW);
  seedFlows(s, NOW);
  return s;
}

/** A purchase the owner filed: its category (and its class) held, so no later reading moves it. */
function buy(s, day, cents, category, opts = {}) {
  const tx = row(s, day, -cents, opts.raw || SHOP, opts);
  Object.assign(tx, { category, klass: opts.klass || klassOf(category), locks: ['category', 'klass'] });
  return tx;
}

/** A source with the payers whose deposits are filed to it. */
function source(s, n, name, kind, raws = [], fields = {}) {
  makeInlet(s, { name, kind }, NOW, id(n));
  for (const raw of raws) {
    const tx = s.txs.find((one) => one.raw === raw);
    noteInto(s, merchantKeyOf(tx.mkey), id(n), NOW);
  }
  if (Object.keys(fields).length) editInlet(s, id(n), fields, NOW);
  return id(n);
}

/** The lines in force: `work` on a workday, `off` on a day off. */
function lines(s, work, off, from = '2026-10-01') {
  s.habits = [{ from, work: work + 500, off: off + 500, winWork: work, winOff: off, basis: 'computed', window: null, backtest: null }];
  s.meta.matchStart = from;
}

/** A Book line as detection writes one, and the charges linked to it. */
function book(s, fields, charges = []) {
  const rec = makeRecurring({ source: 'detected', cadence: 'monthly', active: true, category: 'subscriptions', mkey: fields.name.toLowerCase(), ...fields });
  s.recurring.push(rec);
  for (const day of charges) Object.assign(buy(s, day, rec.amount, rec.category, { raw: rec.name.toUpperCase(), klass: 'book' }), { recurringId: rec.id });
  return rec;
}

const lineOf = (s, re) => s.recurring.find((rec) => re.test(rec.name));
const goalOf = (plan, n) => plan.goals.find((one) => one.id === id(n));
const targetOf = (plan, category) => plan.targets.find((one) => one.category === category);
const plan = (s, days = 30, now = NOW) => flowPlan(s, now, days);

/* ------------------------------------------------------------------ goals */

test('T1: a goal with a year on record, a month and a year: short, over and met to the dollar, from the last 365 days', () => {
  // $500.00 on the 10th of every month; the one of Nov 10, 2025 is 371 days back and does not count: 12 of them do
  const paid = (goal) => {
    const s = record('2025-10-01', (one) => {
      for (const ym of ['2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']) row(one, ym + '-10', 50000, ZELLE_A);
    });
    source(s, 1, 'Photo shoots', 'job', [ZELLE_A], { goal });
    return goalOf(plan(s), 1);
  };
  const short = paid({ per: 'month', cents: 60000 });
  assert.deepEqual([short.state, short.rate, short.short, short.shortYear], ['short', 50000, 10000, 120000], 'growing it by $100 a month adds 12 times that a year');
  assert.deepEqual([short.days, short.full, short.received, short.est], [365, true, 600000, false]);
  assert.equal(short.fraction.toFixed(4), (5 / 6).toFixed(4));
  const over = paid({ per: 'month', cents: 45000 });
  assert.deepEqual([over.state, over.rate, over.over, over.short, over.shortYear], ['met', 50000, 5000, 0, 0]);
  assert.equal(over.fraction, 1, 'the bar never runs past its end');
  const met = paid({ per: 'month', cents: 50000 });
  assert.deepEqual([met.state, met.over, met.short], ['met', 0, 0]);
  // a goal a year is read whole, against what was received
  const yearShort = paid({ per: 'year', cents: 720000 });
  assert.deepEqual([yearShort.state, yearShort.rate, yearShort.short, yearShort.shortYear], ['short', 600000, 10000, 120000], 'a yearly goal\'s month is its year ÷ 12');
  const yearOver = paid({ per: 'year', cents: 550000 });
  assert.deepEqual([yearOver.state, yearOver.over], ['met', 50000]);
  // within half a dollar it is met; a dollar short is short, and a gap under a dollar a month is no $0 a month
  assert.equal(paid({ per: 'year', cents: 600040 }).state, 'met');
  const near = paid({ per: 'year', cents: 600300 });
  assert.deepEqual([near.state, near.shortYear, near.short], ['short', 300, 25]);
});

test('T2: a goal on a record shorter than a year is scaled from the days on record: a monthly payer at its goal reads within one payment of it', () => {
  // 130 days (Jul 10 to Nov 16): five payments of $1,000.00, for a goal of $1,000.00 a month
  const s = record('2026-07-10', (one) => { for (const day of ['2026-07-12', '2026-08-12', '2026-09-12', '2026-10-12', '2026-11-12']) row(one, day, 100000, ZELLE_A); });
  source(s, 1, 'Print sales', 'job', [ZELLE_A], { goal: { per: 'month', cents: 100000 } });
  const one = goalOf(plan(s), 1);
  assert.deepEqual([one.days, one.full, one.received], [130, false, 500000]);
  // 5,000.00 × 365 ÷ 130 = 14,038.46 a year, 1,169.87 a month
  assert.equal(one.rate, 117000);
  assert.ok(Math.abs(one.received - 1200000 * 130 / 365) <= 100000, 'no more than one payment from the goal');
  // a goal a year on the same record: the year in whole dollars
  editInlet(s, id(1), { goal: { per: 'year', cents: 1500000 } }, NOW);
  const year = goalOf(plan(s), 1);
  assert.deepEqual([year.rate, year.state, year.shortYear, year.short], [1403800, 'short', 96200, 8000]);
});

test('T3: the bridge names the source tagged to grow, else the one furthest from its goal, else none; none when the plan frees nothing', () => {
  const build = (spend) => {
    const s = record('2025-10-01', (one) => {
      for (const day of every('2025-12-10', '2026-11-10', 30)) { row(one, day, 40000, ZELLE_A); row(one, day, 60000, ZELLE_B); }
      for (const day of every('2026-10-18', TODAY, 1)) row(one, day, -spend, CAFE, { n: day });
    });
    lines(s, 700, 700);
    source(s, 1, 'Photo shoots', 'job', [ZELLE_A]);
    source(s, 2, 'Print sales', 'job', [ZELLE_B]);
    return s;
  };
  const s = build(900);
  assert.deepEqual(plan(s).bridge, { cents: 6100, id: null, name: '' }, 'no goal and no tag');
  // Photo shoots is $200 a month from its goal, Print sales $700
  editInlet(s, id(1), { goal: { per: 'month', cents: 60000 } }, NOW);
  editInlet(s, id(2), { goal: { per: 'year', cents: 1600000 } }, NOW);
  assert.equal(plan(s).bridge.name, 'Print sales', 'the widest gap a month, a yearly goal read by the month');
  editInlet(s, id(2), { goal: { per: 'month', cents: 60000 } }, NOW);
  assert.equal(plan(s).bridge.name, 'Photo shoots', 'a goal met is no gap');
  editInlet(s, id(2), { focus: true }, NOW);
  assert.deepEqual(plan(s).bridge, { cents: 6100, id: id(2), name: 'Print sales' }, 'the tagged source, met or not');
  // the tag of an archived source names nothing
  editInlet(s, id(2), { gone: true }, NOW);
  assert.equal(plan(s).bridge.name, 'Photo shoots');
  const held = build(500);
  editInlet(held, id(1), { goal: { per: 'month', cents: 60000 }, focus: true }, NOW);
  assert.equal(plan(held).bridge, null, 'nothing to free');
});

test('T3: a One-off short of its goal is named only when it is tagged: paid once, there is nothing of it to grow', () => {
  const s = record('2026-01-01', (one) => { row(one, '2026-11-02', 20000, ZELLE_A); row(one, '2026-11-03', 5000, CHEQUE); });
  book(s, { id: 'rec_a', name: 'Copperleaf Video', amount: 6100, anchor: '2026-11-08', verdict: 'cut' }, ['2026-10-08', '2026-11-08']);
  source(s, 1, 'Prize money', 'oneoff', [CHEQUE], { goal: { per: 'month', cents: 500000 } });
  assert.deepEqual(plan(s).bridge, { cents: 6100, id: null, name: '' }, 'the widest gap is the One-off\'s, and it is no source to grow');
  source(s, 2, 'Photo shoots', 'job', [ZELLE_A], { goal: { per: 'month', cents: 30000 } });
  assert.equal(plan(s).bridge.name, 'Photo shoots', 'the other source, though its gap is smaller');
  editInlet(s, id(1), { focus: true }, NOW + 1);
  assert.equal(plan(s).bridge.name, 'Prize money', 'the owner\'s own word stands');
});

test('a goal of a source that has stopped says when it was last paid, by the source\'s own rhythm, and the bridge no longer names it', () => {
  const build = (days, goal = { per: 'month', cents: 900000 }) => {
    const s = record('2025-10-01', (one) => { for (const day of days) row(one, day, 40000, ZELLE_A); for (const day of every('2025-12-10', '2026-11-10', 30)) row(one, day, 40000, ZELLE_B); });
    book(s, { id: 'rec_a', name: 'Copperleaf Video', amount: 6100, anchor: '2026-11-08', verdict: 'cut' }, ['2026-10-08', '2026-11-08']);
    source(s, 1, 'Day job', 'job', [ZELLE_A], { goal });
    source(s, 2, 'Photo shoots', 'job', [ZELLE_B], { goal: { per: 'month', cents: 50000 } });
    return s;
  };
  // paid every two weeks to the end of July, read in the middle of November: its rate over the year still holds
  const ended = build(every('2025-12-04', '2026-07-30', 14), { per: 'month', cents: 40000 });
  const job = goalOf(plan(ended), 1);
  assert.deepEqual([job.state, job.last], ['met', '2026-07-30']);
  assert.equal(goalOf(plan(ended), 2).last, '', 'the one still paid');
  // short of its goal by far more than the other, it is nothing to grow, unless the owner tagged it
  const short = build(every('2025-12-04', '2026-07-30', 14));
  assert.equal(plan(short).bridge.name, 'Photo shoots');
  editInlet(short, id(1), { focus: true }, NOW);
  assert.equal(plan(short).bridge.name, 'Day job');
  // a month and a half at the least, then one and a half times the longest between two paydays: 90 days here, so 135
  const upTo = (first, ago, step) => every(first, addDays(TODAY, -ago), step).map((day, i, all) => addDays(day, diffDays(all[all.length - 1], addDays(TODAY, -ago))));
  assert.equal(goalOf(plan(build(upTo('2026-03-01', 45, 14))), 1).last, '');
  assert.equal(goalOf(plan(build(upTo('2026-03-01', 46, 14))), 1).last, addDays(TODAY, -46));
  assert.equal(goalOf(plan(build(upTo('2025-12-01', 135, 90))), 1).last, '', 'paid each quarter');
  assert.equal(plan(build(upTo('2025-12-01', 135, 90))).bridge.name, 'Day job');
  assert.equal(goalOf(plan(build(upTo('2025-12-01', 136, 90))), 1).last, addDays(TODAY, -136));
});

test('T3: two sources tagged on two devices: the one tagged last, then the smaller id', () => {
  const s = record('2026-01-01', (one) => { for (const day of every('2026-10-18', TODAY, 1)) row(one, day, -900, CAFE, { n: day }); });
  lines(s, 700, 700);
  source(s, 1, 'Photo shoots', 'job');
  source(s, 2, 'Print sales', 'job');
  // editInlet clears the tag of the others, so the second tag is written into the copy as another device's round leaves it
  const tag = (n, stamp) => { const cells = s.share.flows.inlets[id(n)]; cells.focus = { v: true, at: stamp }; };
  tag(1, NOW + 5); tag(2, NOW + 9);
  assert.equal(plan(s).bridge.name, 'Print sales');
  tag(1, NOW + 12);
  assert.equal(plan(s).bridge.name, 'Photo shoots');
  tag(2, NOW + 12);
  assert.equal(plan(s).bridge.name, 'Photo shoots', 'one stamp: the smaller id');
});

/* ------------------------------------------------------------------ the daily game */

test('T4: the daily game is held to its win line, workdays and days off apart; a pace inside the line is worth nothing more', () => {
  const build = (cents, days = {}) => {
    const s = record('2026-06-01', (one) => { for (const day of every('2026-10-18', TODAY, 1)) row(one, day, -cents, CAFE, { n: day }); });
    s.days = days;
    lines(s, 700, 1000);
    return s;
  };
  // Oct 18 to Nov 16: 21 workdays and 9 days off, so 21 × 7.00 + 9 × 10.00 = 237.00 allowed
  const over = plan(build(900)).game;
  assert.deepEqual([over.work, over.off, over.pace], [700, 1000, 900]);
  assert.equal(over.save, Math.round(perMonth(27000 - 23700, 30) / 100) * 100);
  assert.deepEqual([over.save, over.under], [3300, 0]);
  // a workday the owner played as a day off is held to the day off's line: 3.00 more allowed on each
  const off = Object.fromEntries(['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'].map((day) => [day, { type: 'off' }]));
  assert.equal(plan(build(900, off)).game.save, 1800);
  const inside = plan(build(500));
  assert.deepEqual([inside.game.save, inside.game.under, inside.game.pace], [0, 8800, 500]);
  assert.deepEqual([inside.total.perMonth, inside.total.perYear], [0, 0], 'never a negative worth');
  // no win line until the match begins
  const young = build(900);
  young.habits = [];
  assert.equal(plan(young).game, null);
});

test('T4: the pace a day is the daily game\'s figure of Hanging pieces over the days on record in the period', () => {
  const s = record('2026-10-28', (one) => { for (const day of every('2026-10-28', TODAY, 1)) row(one, day, -900, CAFE, { n: day }); });
  lines(s, 700, 700, '2026-11-13');
  const read = plan(s);
  assert.equal(read.window.covered, 20);
  assert.equal(read.game.pace, 900, '18,000 cents over 20 days, not over 30');
  assert.equal(read.game.save, 6100);
  // a refund larger than the purchases of the period: a pace of nothing, and no saving
  const back = record('2026-06-01', (one) => { row(one, '2026-11-02', -900, CAFE); });
  Object.assign(back.txs.find((tx) => tx.raw === CAFE), { amount: 900, flow: 'in', kind: 'refund' });
  lines(back, 700, 700);
  assert.deepEqual([plan(back).game.pace, plan(back).game.save], [0, 0]);
});

/* ------------------------------------------------------------------ the cuts and the review */

test('T5: Cut counts a line once, at the Book\'s own figure a month; Review is shown and never counted', () => {
  const s = record('2026-01-01');
  book(s, { id: 'rec_a', name: 'Copperleaf Video', amount: 1549, anchor: '2026-11-08', verdict: 'cut' }, ['2026-09-08', '2026-10-08', '2026-11-08']);
  book(s, { id: 'rec_b', name: 'Tern Weather', amount: 11900, cadence: 'annual', anchor: '2026-03-02', category: 'software', verdict: 'cut' }, ['2026-03-02']);
  book(s, { id: 'rec_c', name: 'Harbor Rent', amount: 90000, anchor: '2026-11-01', category: 'housing', verdict: 'review' }, ['2026-10-01', '2026-11-01']);
  book(s, { id: 'rec_d', name: 'Lantern Radio', amount: 999, anchor: '2026-11-04', verdict: 'keep' }, ['2026-10-04', '2026-11-04']);
  const read = plan(s);
  // 15.49 + 119.00 ÷ 12 = 25.41
  assert.equal(bookTotals(s).cut, 1549 + 992);
  assert.equal(read.cut.perMonth, 2500);
  assert.deepEqual(read.cut.lines.map((one) => one.name), ['Copperleaf Video', 'Tern Weather']);
  assert.deepEqual([read.review.perMonth, read.review.names], [90000, ['Harbor Rent']]);
  assert.deepEqual([read.total.perMonth, read.total.perYear], [2500, 30000], 'the review is in no total');
  assert.equal(read.empty, false);
});

test('T6: a cut line still charging, next due, past its day, never charged, and stopped: named, and only a running one is counted', () => {
  const monthly = (raw, from, to, day) => (s) => { for (let ym = from; ym <= to; ym = addDays(ym + '-28', 7).slice(0, 7)) row(s, ym + '-' + day, raw === VIDEO ? -1549 : raw === RADIO ? -1199 : -1500, raw, { account: 'acc_card' }); };
  const s = record('2026-01-01', (one) => {
    monthly(VIDEO, '2026-05', '2026-11', '08')(one); // charged Nov 8
    monthly(RADIO, '2026-05', '2026-10', '09')(one); // charged Oct 9: due Nov 9, and not on record
    monthly(CLOUD, '2026-05', '2026-09', '11')(one); // the last one Sep 11: ended by detection
  });
  assert.equal(s.recurring.length, 3, 'three lines the bank\'s charges made');
  const own = makeRecurring({ id: 'rec_own', name: 'Larkspur Yoga', mkey: 'larkspur yoga', amount: 4500, cadence: 'monthly', anchor: '2026-11-28', category: 'subscriptions', source: 'manual', since: '2026-11-10', locks: ['name', 'category'] });
  s.recurring.push(own);
  s.share = { tombs: {} };
  seedFlows(s, NOW);
  for (const [re, at] of [[/copperleaf/i, NOW - 60 * DAY], [/lantern/i, NOW], [/kitefield/i, NOW - 60 * DAY], [/larkspur/i, NOW]]) assert.ok(decideLine(s, lineOf(s, re), 'verdict', 'cut', at), String(re));
  const read = cutLines(s, TODAY);
  const of = (re) => read.running.find((one) => re.test(one.name));
  assert.deepEqual([read.running[0].name, read.running[0].state], [lineOf(s, /copperleaf/i).name, 'still'], 'still charging first, though another costs more');
  assert.deepEqual([of(/copperleaf/i).day, of(/copperleaf/i).cents, of(/copperleaf/i).est], ['2026-11-08', 1549, false], 'the charge the bank reported');
  assert.deepEqual([of(/larkspur/i).state, of(/lantern/i).state], ['new', 'missed']);
  assert.equal(of(/lantern/i).day, '2026-10-09', 'no charge since the last one');
  assert.deepEqual(read.running.map((one) => /larkspur|lantern|copperleaf/i.exec(one.name)[0].toLowerCase()), ['copperleaf', 'larkspur', 'lantern'], 'then by cost');
  assert.deepEqual(read.stopped.map((one) => [one.name, one.day]), [[lineOf(s, /kitefield/i).name, '2026-09-11']]);
  assert.equal(read.cutIds.size, 4, 'every line marked to cut, the stopped one too');
  // the money: the three running lines, and not the stopped one
  assert.equal(plan(s).cut.perMonth, Math.round((1549 + 1199 + 4500) / 100) * 100);

  // cut today: the line charged on Nov 8 is only due again
  decideLine(s, lineOf(s, /copperleaf/i), 'verdict', null, NOW + 1);
  decideLine(s, lineOf(s, /copperleaf/i), 'verdict', 'cut', NOW + 2);
  assert.deepEqual([cutLines(s, TODAY).running.find((one) => /copperleaf/i.test(one.name)).state, cutLines(s, TODAY).running.find((one) => /copperleaf/i.test(one.name)).day], ['due', '2026-12-08']);
  // a line the owner took out of the Book is neither running nor stopped
  decideLine(s, lineOf(s, /lantern/i), 'active', false, NOW + 3);
  const after = cutLines(s, TODAY);
  assert.ok(![...after.running, ...after.stopped].some((one) => /lantern/i.test(one.name)));
});

test('T6: a charge posted a few days before the day of a line the owner set is that day\'s charge: the next day is a period on', () => {
  const s = record('2026-01-01');
  // billed on the 18th, and the bank showed it on the 14th
  book(s, { id: 'rec_a', name: 'Harbor Gym', amount: 6000, anchor: '2026-10-18', category: 'health', verdict: 'cut', locks: ['anchor'] }, ['2026-10-18', '2026-11-14']);
  assert.deepEqual(cutLines(s, TODAY).running.map((one) => [one.state, one.day]), [['due', '2026-12-18']]);
  assert.deepEqual(cutLines(s, '2026-11-20').running.map((one) => [one.state, one.day]), [['due', '2026-12-18']], 'nor past its day two days after the 18th');
  // a line last charged over a year ago is not told as stopped
  const old = record('2025-01-01');
  book(old, { id: 'rec_b', name: 'Lantern Radio', amount: 999, anchor: '2025-10-04', active: false, verdict: 'cut' }, ['2025-10-04']);
  assert.deepEqual(cutLines(old, TODAY).stopped, []);
  book(old, { id: 'rec_c', name: 'Copperleaf Video', amount: 999, anchor: '2026-08-04', active: false, verdict: 'cut' }, ['2026-08-04']);
  assert.deepEqual(cutLines(old, TODAY).stopped.map((one) => one.name), ['Copperleaf Video']);
});

/**
 * A service the bank charged on the 8th of each month from May to `last`: its line as detection made it two days after the
 * last charge, what the owner did to it then, its verdict (given on `day`), and the record as it stands on Nov 16.
 */
function quietLine(last, touch, verdict = 'cut', day = last + '-10') {
  const on = (ymd) => NOW - diffDays(ymd, TODAY) * DAY;
  const s = bankRecord();
  row(s, '2026-01-01', -3000, 'QUARRY MARKET 118');
  for (const ym of ['2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']) if (ym <= last) row(s, ym + '-08', -1549, VIDEO, { account: 'acc_card' });
  refresh(s, on(last + '-10'));
  seedFlows(s, on(last + '-10'));
  const line = lineOf(s, /copperleaf/i);
  touch(line, s, on(last + '-10'));
  assert.ok(decideLine(s, line, 'verdict', verdict, on(day)));
  refresh(s, NOW);
  return { s, line: s.recurring.find((rec) => rec.id === line.id) };
}
const HELD = {
  renamed: (rec) => { rec.name = 'Evening films'; rec.locks.push('name'); },
  repriced: (rec) => { rec.amount = 1700; rec.locks.push('amount'); },
  'its day set': (rec) => { rec.locks.push('anchor'); },
  'put back in the Book': (rec, s, at) => { assert.ok(decideLine(s, rec, 'active', false, at + 1)); assert.ok(decideLine(s, rec, 'active', true, at + 2)); },
  'made for a subscription the owner confirmed': (rec, s, at) => { rec.madeFor = decideLine(s, rec, 'sub', true, at + 1); assert.ok(rec.madeFor); },
};

test('T6: a cut line the owner has touched stops counting a period and a half after its last charge, as an untouched one does, in the plan and in the Book', () => {
  for (const [what, touch] of Object.entries(HELD)) {
    // charged on Nov 8, eight days ago: it runs, and is counted once
    const now = quietLine('2026-11', touch);
    assert.deepEqual([cutLines(now.s, TODAY).running.length, cutLines(now.s, TODAY).stopped.length], [1, 0], what + ', charged this month');
    assert.equal(bookTotals(now.s, TODAY).cut, now.line.amount, what);
    // last charged on Aug 8: detection leaves it in the Book, and the plan reads it as stopped
    const { s, line } = quietLine('2026-08', touch);
    assert.equal(line.active, true, what + ': still in the Book');
    const read = cutLines(s, TODAY);
    assert.deepEqual([read.running, read.stopped.map((one) => [one.id, one.day])], [[], [[line.id, '2026-08-08']]], what + ': named as stopped');
    assert.deepEqual([bookTotals(s, TODAY).cut, plan(s).cut.perMonth, plan(s).total.perMonth, plan(s).empty], [0, 0, 0, false], what + ': its saving is in what is spent already');
    // the day it stops: a month and a half after Aug 8, to the day (45 days still run, 46 have stopped)
    assert.deepEqual([cutLines(s, '2026-09-22').running.length, bookTotals(s, '2026-09-22').cut], [1, line.amount], what + ', Sep 22');
    assert.deepEqual([cutLines(s, '2026-09-23').running.length, bookTotals(s, '2026-09-23').cut], [0, 0], what + ', Sep 23');
    // under review it is no more to free than marked to cut
    const looked = quietLine('2026-08', touch, 'review');
    assert.deepEqual([cutLines(looked.s, TODAY).review, bookTotals(looked.s, TODAY).review, plan(looked.s).review.perMonth], [[], 0, 0], what + ', under review');
    // the Book's cost is as it was: what the line is stays the owner's
    assert.equal(bookTotals(s, TODAY).perMonth, line.amount, what + ': still in what the Book costs');
  }
});

test('T6: a line added by hand and never charged stops a period and a half after it was added, and is named without a day; a weekly and a yearly line stop at theirs', () => {
  const own = (cadence, anchor, since) => {
    const s = record('2024-01-01');
    s.recurring.push(makeRecurring({ id: 'rec_own', name: 'Larkspur Yoga', mkey: 'larkspur yoga', amount: 4500, cadence, anchor, category: 'subscriptions', source: 'manual', since, locks: ['name', 'category'], verdict: 'cut' }));
    return s;
  };
  const read = (s, day) => [cutLines(s, day).running.map((one) => one.state), cutLines(s, day).stopped.map((one) => one.day), bookTotals(s, day).cut > 0];
  // added on Sep 20 with a day of long ago: nothing is known of it before it was added
  const monthly = own('monthly', '2026-03-05', '2026-09-20');
  assert.deepEqual(read(monthly, '2026-11-04'), [['new'], [], true]);
  assert.deepEqual(read(monthly, '2026-11-05'), [[], [null], false], 'stopped, with no charge to name');
  // a week and a half, a year and a half
  assert.deepEqual([read(own('weekly', '2026-11-02', '2026-11-02'), '2026-11-12'), read(own('weekly', '2026-11-02', '2026-11-02'), '2026-11-13')], [[['new'], [], true], [[], [null], false]]);
  const yearly = record('2024-01-01');
  book(yearly, { id: 'rec_y', name: 'Tern Weather', amount: 12000, cadence: 'annual', anchor: '2025-05-10', category: 'software', verdict: 'cut', locks: ['name'] }, ['2024-05-10', '2025-05-10']);
  assert.deepEqual(read(yearly, '2026-11-08'), [['missed'], [], true], 'past its day of May 10, 2026');
  // a yearly line has been silent for a year and a half by the day it stops: it is told for a season, then no more
  assert.deepEqual(read(yearly, '2026-11-09'), [[], ['2025-05-10'], false]);
  assert.deepEqual(read(yearly, '2027-02-05'), [[], ['2025-05-10'], false]);
  assert.deepEqual(read(yearly, '2027-02-06'), [[], [], false]);
});

test('T6: "still charging" ends a period and a half after the last charge, in the plan and in Hanging pieces, whatever keeps the line in the Book', () => {
  // named by the owner, cut on Jul 1, charged on Jul 8 and Aug 8 all the same, and never since
  const { s, line } = quietLine('2026-08', HELD.renamed, 'cut', '2026-07-01');
  assert.deepEqual(stillCharging(s, null, '2026-09-22').map((one) => [one.id, one.day]), [[line.id, '2026-08-08']], 'charged after the cut');
  assert.equal(cutLines(s, '2026-09-22').running[0].state, 'still');
  assert.deepEqual(stillCharging(s, null, '2026-09-23'), [], 'it has stopped');
  assert.deepEqual([cutLines(s, '2026-09-23').running, cutLines(s, '2026-09-23').stopped.map((one) => one.day)], [[], ['2026-08-08']]);
  assert.deepEqual(leaks(s, NOW, 30).still, [], 'and Hanging pieces says no more of it');
});

test('a charge of a line marked to cut that the owner filed to the daily game is freed once: with the line, and out of the game\'s pace', () => {
  const s = record('2026-01-01');
  const box = book(s, { id: 'rec_box', name: 'Brindle Club Box', amount: 6000, anchor: '2026-11-04', accountId: 'acc_chk', category: 'shopping' }, ['2026-09-04', '2026-10-04', '2026-11-04']);
  for (const day of every('2026-10-18', TODAY, 1)) buy(s, day, 420, 'cafe', { raw: CAFE });
  lines(s, 300, 300);
  const own = plan(s).game; // the cafe alone: $4.20 a day against $3
  assert.deepEqual([own.pace, own.save, own.cutOut], [420, 3700, false]);
  const read = () => { const { cut, game, total } = plan(s); return [cut.perMonth, game.pace, game.save, game.cutOut, total.perMonth]; };
  box.verdict = 'cut';
  assert.deepEqual(read(), [6000, 420, 3700, false, 9700]);
  // its November charge filed to the daily game, only this one: off the line, or on it still, as a payment the owner sends keeps its row
  const charge = s.txs.find((tx) => tx.recurringId === 'rec_box' && tx.day === '2026-11-04');
  for (const link of [null, 'rec_box']) {
    Object.assign(charge, { klass: 'game', recurringId: link, mkey: box.mkey });
    assert.deepEqual(read(), [6000, 420, 3700, true, 9700], 'the store took $60 in the 30 days, and no more is freed of it');
  }
  // the line kept: the charge is a move of the daily game like any other
  box.verdict = null;
  assert.deepEqual([plan(s).game.save, plan(s).game.cutOut], [9700, false], 'it is freed once then too, by the game alone');
  box.verdict = 'cut';
  // one a period at most, at the line's own price: what else the store sold stays in the game's pace
  Object.assign(charge, { recurringId: null });
  buy(s, '2026-11-10', 6100, 'cafe', { raw: 'BRINDLE CLUB BOX' }).mkey = box.mkey;
  buy(s, '2026-11-12', 2000, 'cafe', { raw: 'BRINDLE CLUB BOX' }).mkey = box.mkey;
  assert.equal(plan(s).game.pace, 420 + (6100 + 2000) / 30);
});

test('days no bank data came for are not days without a charge: a line stops a period and a half after its last charge, up to the day its bank was heard', () => {
  // charged to Oct 5 and marked cut on Sep 20; read on Nov 25, 51 days after the last charge
  const at = '2026-11-25';
  const make = (heardOn, fields = {}) => {
    const s = record('2026-01-01');
    book(s, { id: 'rec_gym', name: 'Harbor Gym', amount: 4000, anchor: '2026-10-05', accountId: 'acc_chk', locks: ['name'], ...fields }, ['2026-07-05', '2026-08-05', '2026-09-05', '2026-10-05']);
    seedFlows(s, NOW);
    decideLine(s, s.recurring[0], 'verdict', 'cut', new Date('2026-09-20T12:00:00').getTime());
    for (const one of s.accounts) one.asOf = new Date(heardOn + 'T09:00:00').getTime();
    return s;
  };
  const read = (s) => {
    const { running, stopped, apart } = cutLines(s, at);
    return { cut: running.map((one) => one.state), stopped: stopped.map((one) => one.day), apart: apart.map((one) => one.why), book: bookTotals(s, at).cut, still: stillCharging(s, null, at).map((one) => one.day) };
  };
  const counted = { cut: ['still'], stopped: [], apart: [], book: 4000, still: ['2026-10-05'] };
  const over = { cut: [], stopped: ['2026-10-05'], apart: [], book: 0, still: [] };
  // 45 days are a period and a half: heard up to Nov 19 it has not stopped, whatever the day it is read on; on Nov 20 it has
  for (const [heardOn, want] of [['2026-11-01', counted], ['2026-11-19', counted], ['2026-11-20', over], [at, over]]) assert.deepEqual(read(make(heardOn)), want, 'heard on ' + heardOn);
  // the accounts of one connection are read together: a card whose own date stays behind has been heard with the others
  const behind = make(at);
  behind.accounts.find((one) => one.id === 'acc_chk').asOf = new Date('2026-10-06T09:00:00').getTime();
  assert.deepEqual(read(behind), over);
  // at another bank, that account's own date counts, whatever the rest say; hidden, as a closed one is, the newest of all does
  const other = behind.accounts.find((one) => one.id === 'acc_chk');
  other.ext = { ...other.ext, conn: 'c2' };
  assert.deepEqual(read(behind), counted);
  other.hidden = true;
  assert.deepEqual([cutLines(behind, at).running, cutLines(behind, at).stopped.length, bookTotals(behind, at).cut], [[], 1, 0]);
  // no account: the newest bank data there is; no bank on record: the day it is read on; a date ahead of the day: that day
  assert.deepEqual(read(make('2026-11-01', { accountId: null })), counted);
  assert.deepEqual(read(make(at, { accountId: null })), over);
  const cash = make('2026-11-01');
  for (const one of cash.accounts) one.source = 'manual';
  assert.deepEqual(read(cash), over);
  assert.equal(heardDays(make('2026-12-24'), at)({ accountId: 'acc_chk' }), at);
  // a line detection took out of the Book on those days: nobody knows that it stopped, and the plan does not say so
  const ended = make('2026-11-01', { locks: [] });
  ended.recurring[0].active = false;
  assert.deepEqual(read(ended), { cut: [], stopped: [], apart: ['silent'], book: 0, still: ['2026-10-05'] });
  for (const one of ended.accounts) one.asOf = new Date(at + 'T09:00:00').getTime();
  assert.deepEqual(read(ended), over);
});

test('a payment the owner sends, marked Cut, counts until it is switched off, and says the next day it is owed, not "no charge yet"', () => {
  const s = record('2026-01-01');
  const sent = addByHand(s, { name: 'Window cleaner', amount: 9000, dueDay: 20 }, TODAY, NOW);
  assert.ok(decideLine(s, sent, 'verdict', 'cut', NOW + 1));
  const read = (day) => cutLines(s, day).running.map((one) => [one.name, one.state, one.day]);
  assert.deepEqual(read(TODAY), [['Window cleaner', 'due', '2026-11-20']]);
  assert.deepEqual(read('2026-11-20'), [['Window cleaner', 'due', '2026-11-20']], 'on its day');
  // marked as paid for this month: the next one is a month on, as the Book says
  tickByHand(s, sent.id, '2026-11-20', true, NOW + 2);
  assert.deepEqual(read(TODAY), [['Window cleaner', 'due', '2026-12-20']]);
  // no row of it for half a year: it is owed until the owner says it is not
  assert.deepEqual([read('2027-06-01'), bookTotals(s, '2027-06-01').cut, cutLines(s, '2027-06-01').stopped], [[['Window cleaner', 'due', '2027-06-20']], 9000, []]);
  sent.active = false;
  assert.deepEqual([read(TODAY), bookTotals(s, TODAY).cut], [[], 0]);
});

test('a cut line of a store filed to the daily game is counted in the daily game alone; one that pays a card, a transfer or a loan on record is in no cut and no total', () => {
  const s = record('2026-01-01', (one) => {
    for (const ym of ['2026-08', '2026-09', '2026-10', '2026-11']) row(one, ym + '-06', -2400, ARCADE, { account: 'acc_card' });
    for (const day of every('2026-10-18', TODAY, 1)) row(one, day, -900, CAFE, { n: day });
  });
  lines(s, 700, 700);
  // the owner added the arcade's pass by hand, and its charges are moves of the daily game: no line holds one of them
  const arcade = s.txs.filter((tx) => tx.raw === ARCADE);
  for (const tx of arcade) Object.assign(tx, { klass: 'game', recurringId: null });
  const pass = makeRecurring({ id: 'rec_pass', name: 'Arcade pass', mkey: arcade[0].mkey, amount: 2400, cadence: 'monthly', anchor: '2026-11-06', category: 'entertainment', source: 'manual', since: '2026-08-01', locks: ['name', 'category'], verdict: 'cut' });
  s.recurring.push(pass);
  const game = plan(s).game.save;
  assert.ok(game > 0);
  assert.deepEqual([plan(s).cut.perMonth, plan(s).cut.lines, plan(s).total.perMonth, bookTotals(s, TODAY).cut], [0, [], game, 0], 'the arcade\'s charges are in the daily game\'s pace');
  assert.deepEqual(plan(s).cut.apart, [{ id: 'rec_pass', name: 'Arcade pass', why: 'game' }]);
  // the same line holding a charge of its own is a bill, and counts
  Object.assign(arcade[3], { klass: 'book', recurringId: pass.id });
  assert.equal(plan(s).cut.perMonth, 2400);

  // a card's payment, a transfer, a loan on record, and a loan this app holds no balance of
  const debts = record('2026-01-01');
  debts.accounts.push(makeAccount({ id: 'acc_loan', source: 'manual', type: 'loan', name: 'Car loan', balance: -900000, asOf: NOW, basis: 'manual' }));
  const one = (id, name, fields) => book(debts, { id, name, anchor: '2026-11-03', verdict: 'cut', ...fields }, ['2026-10-03', '2026-11-03']);
  one('rec_card', 'Card autopay', { amount: 20000, category: 'card_payment' });
  one('rec_card2', 'Second card', { amount: 11000, category: 'fees', toAccountId: 'acc_card' });
  one('rec_save', 'To savings', { amount: 30000, category: 'transfer' });
  one('rec_loan', 'Car loan', { amount: 25000, category: 'debt_service', toAccountId: 'acc_loan' });
  assert.deepEqual([cutLines(debts, TODAY).running, bookTotals(debts, TODAY).cut, plan(debts).total.perMonth], [[], 0, 0], 'cutting one of these frees nothing');
  assert.deepEqual(cutLines(debts, TODAY).apart, [
    { id: 'rec_loan', name: 'Car loan', why: 'debt' }, { id: 'rec_card', name: 'Card autopay', why: 'payment' },
    { id: 'rec_card2', name: 'Second card', why: 'payment' }, { id: 'rec_save', name: 'To savings', why: 'transfer' },
  ], 'each is named with why, so the owner who marked it has an answer');
  assert.equal(plan(debts).empty, false, 'and the plan invites no cut it would not count');
  assert.deepEqual(cutLines(debts, TODAY).stopped, [], 'and none of them has stopped');
  one('rec_old', 'Old study loan', { amount: 8000, category: 'debt_service' });
  assert.deepEqual([cutLines(debts, TODAY).running.map((line) => line.name), plan(debts).cut.perMonth], [['Old study loan'], 8000], 'a loan payment that is spent as any bill counts');
  // a target on that category still holds the loan's payment: it is part of what the category costs
  debts.recurring.forEach((rec) => { rec.verdict = null; });
  noteTarget(debts, 'debt_service', 10000, NOW);
  assert.equal(targetOf(plan(debts), 'debt_service').pace, 33000);
});

/* ------------------------------------------------------------------ the targets */

test('T7: a target\'s pace is the period\'s purchases as a month: over 30, 90 and 365 days, and over the days on record of a shorter record', () => {
  const s = record('2025-06-01', (one) => {
    buy(one, '2026-11-10', 9000, 'shopping');
    buy(one, '2026-09-20', 30000, 'shopping'); // in 90 days, not in 30
    buy(one, '2026-02-10', 60000, 'shopping'); // in 365 days alone
    buy(one, '2025-08-10', 70000, 'shopping'); // before them all
    Object.assign(buy(one, '2026-11-12', 1500, 'shopping'), { flow: 'in', kind: 'refund' });
  });
  noteTarget(s, 'shopping', 5000, NOW);
  const whole = (cents) => Math.round(cents / 100) * 100;
  for (const [days, spent] of [[30, 7500], [90, 37500], [365, 97500]]) {
    const one = targetOf(plan(s, days), 'shopping');
    assert.equal(one.pace, whole(spent * (365.25 / 12) / days), days + ' days');
    assert.equal(one.save, Math.max(0, one.pace - 5000), days + ' days');
    assert.equal(one.under, 0);
  }
  // 20 days on record: the pace is over 20 days, whatever the period
  const short = record('2026-10-28', (one) => { for (const day of every('2026-10-31', TODAY, 8)) buy(one, day, 4000, 'shopping'); });
  noteTarget(short, 'shopping', 30000, NOW);
  for (const days of [30, 90, 365]) {
    const one = targetOf(plan(short, days), 'shopping');
    assert.equal(one.pace, whole(12000 * (365.25 / 12) / 20));
    assert.deepEqual([one.save, one.under], [0, 30000 - one.pace], 'held, and by how much');
  }
});

test('T8: a line marked to cut leaves its category\'s pace, so no saving counts twice', () => {
  const s = record('2026-01-01');
  book(s, { id: 'rec_a', name: 'Copperleaf Video', amount: 1549, anchor: '2026-11-08' }, ['2026-09-08', '2026-10-08', '2026-11-08']);
  book(s, { id: 'rec_b', name: 'Lantern Radio', amount: 1199, anchor: '2026-11-04' }, ['2026-09-04', '2026-10-04', '2026-11-04']);
  noteTarget(s, 'subscriptions', 2000, NOW);
  const before = plan(s);
  assert.deepEqual([targetOf(before, 'subscriptions').pace, targetOf(before, 'subscriptions').save, targetOf(before, 'subscriptions').cutOut], [2700, 700, false]);
  s.recurring[0].verdict = 'cut';
  const after = plan(s);
  const one = targetOf(after, 'subscriptions');
  assert.deepEqual([one.pace, one.save, one.under, one.cutOut], [1200, 0, 800, true], 'held once the cut line is gone');
  assert.equal(after.total.perMonth, 1500, 'the cut alone');
  // what the category costs whatever is marked: the share under Where it went (its lines kept) is the same before and after
  assert.deepEqual([targetOf(before, 'subscriptions').whole, one.whole], [2700, 2700]);
  // a stopped line marked to cut leaves its charges of the period out too: what it saved is saved already
  s.recurring[0].active = false;
  assert.deepEqual([targetOf(plan(s, 90), 'subscriptions').pace, targetOf(plan(s, 90), 'subscriptions').cutOut], [1200, true]);
  const whole = targetOf(plan(s, 90), 'subscriptions').whole;
  s.recurring[0].verdict = null;
  assert.deepEqual([whole, targetOf(plan(s, 90), 'subscriptions').pace], [2800, 2800], 'its three charges over 90 days are in the money spent, marked or not');
  // a yearly line marked to cut and not charged in the period is left out as well, and said to be
  const yearly = record('2026-01-01');
  book(yearly, { id: 'rec_y', name: 'Tern Weather', amount: 12000, cadence: 'annual', anchor: '2026-03-02', category: 'software', verdict: 'cut' }, ['2026-03-02']);
  buy(yearly, '2026-11-03', 4000, 'software');
  assert.deepEqual(categoryPaces(yearly, makeLedger(yearly, NOW).spendRows('2026-10-18', TODAY), cutLines(yearly, TODAY), 30)('software'), { pace: 4100, whole: 5100, cutOut: true });
});

test('T9: a yearly bill is a twelfth a month in its category, charged in the period or not', () => {
  const build = (last) => {
    const s = record('2025-01-01');
    book(s, { id: 'rec_a', name: 'Tern Weather', amount: 13900, cadence: 'annual', anchor: last }, [last]);
    book(s, { id: 'rec_b', name: 'Lantern Radio', amount: 1199, anchor: '2026-11-04' }, ['2026-10-04', '2026-11-04']);
    noteTarget(s, 'subscriptions', 2000, NOW);
    return s;
  };
  for (const last of ['2026-11-02', '2026-04-02']) for (const days of [30, 90, 365]) {
    // 139.00 ÷ 12 = 11.58, and 11.99
    assert.equal(targetOf(plan(build(last), days), 'subscriptions').pace, 2400, last + ', ' + days + ' days');
  }
  // a payment the owner sends has no such cost: its rows of the period count as any purchase
  const byHand = build('2026-11-02');
  Object.assign(byHand.recurring[1], { byHand: true, dueDay: 4 });
  Object.assign(buy(byHand, '2026-10-25', 5000, 'subscriptions', { klass: 'book', raw: 'LANTERN RADIO' }), { recurringId: 'rec_b' });
  assert.equal(targetOf(plan(byHand, 30), 'subscriptions').pace, Math.round((perMonth(1199 + 5000, 30) + 1158) / 100) * 100, 'both payments of the period, not one a month');
});

test('T10: a move of the daily game never counts in a target, and a target on a daily-game category counts nowhere', () => {
  const s = record('2026-01-01', (one) => {
    buy(one, '2026-11-03', 6000, 'shopping');
    buy(one, '2026-11-04', 2500, 'shopping', { klass: 'game' }); // the owner counts this one in the daily round
    for (const day of every('2026-10-18', TODAY, 1)) row(one, day, -900, CAFE, { n: day });
  });
  lines(s, 700, 700);
  noteTarget(s, 'shopping', 1000, NOW);
  assert.equal(targetOf(plan(s), 'shopping').pace, 6100, '60.00 alone');
  const before = plan(s).total;
  noteTarget(s, 'cafe', 1000, NOW);
  const after = plan(s);
  assert.deepEqual(after.gameTargets, [{ category: 'cafe', cents: 1000 }]);
  assert.ok(!targetOf(after, 'cafe'));
  assert.deepEqual(after.total, before);
  // on its own it leaves the plan an invitation
  noteTarget(s, 'shopping', null, NOW + 1);
  assert.equal(plan(s).empty, true);
  assert.equal(plan(s).gameTargets.length, 1, 'and still named');
});

/** The plan's parts read again from the rows, by another route: loops over the record, none of flowplan's own code. */
function oracle(s, days) {
  const from = addDays(TODAY, -(days - 1));
  const first = s.txs.reduce((day, tx) => (tx.day < day ? tx.day : day), TODAY);
  const start = first > from ? first : from;
  const covered = diffDays(start, TODAY) + 1;
  const whole = (cents) => Math.round(cents / 100) * 100;
  const inside = s.txs.filter((tx) => tx.day >= start && tx.day <= TODAY && (tx.kind === 'spend' || tx.kind === 'refund'));
  const signed = (tx) => (tx.flow === 'in' ? -tx.amount : tx.amount);
  const monthOf = (cents) => Math.round(cents * (365.25 / 12) / covered);
  // a line whose cut frees its cost: in the Book, charged within a period and a half, and no payment of a card or transfer
  const runs = (rec) => rec.active && !['card_payment', 'transfer'].includes(rec.category)
    && diffDays(s.txs.reduce((day, tx) => (tx.recurringId === rec.id && tx.day > day ? tx.day : day), rec.anchor), TODAY) <= 1.5 * CADENCES[rec.cadence].days;
  const cut = whole(s.recurring.filter((rec) => runs(rec) && rec.verdict === 'cut').reduce((n, rec) => n + Math.round(annualCost(rec) / 12), 0));
  let allowed = 0;
  for (let day = start; day <= TODAY; day = addDays(day, 1)) allowed += [0, 6].includes(new Date(day + 'T12:00:00Z').getUTCDay()) ? s.habits[0].winOff : s.habits[0].winWork;
  const game = covered < 14 ? 0 : whole(monthOf(Math.max(0, inside.filter((tx) => tx.klass === 'game').reduce((n, tx) => n + signed(tx), 0) - allowed)));
  let targets = 0;
  for (const [category, cents] of Object.entries(s.settings.targets)) {
    if (klassOf(category) === 'game') continue;
    let spent = 0;
    for (const tx of inside) {
      const line = s.recurring.find((rec) => rec.id === tx.recurringId);
      if (tx.category === category && tx.klass !== 'game' && (!line || (!runs(line) && line.verdict !== 'cut'))) spent += signed(tx);
    }
    const lineCost = s.recurring.filter((rec) => runs(rec) && rec.category === category && rec.verdict !== 'cut').reduce((n, rec) => n + Math.round(annualCost(rec) / 12), 0);
    if (covered >= 14) targets += Math.max(0, whole(whole(monthOf(Math.max(0, spent)) + lineCost) - cents));
  }
  return { cut, game, targets, covered };
}

test('T11: the parts add up to the total as shown, in whole dollars, and the year is 12 times the month (200 random records)', () => {
  let seed = 20261224;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n); };
  const pool = Object.keys(CATEGORIES).filter((key) => key !== UNFILED);
  let freed = 0;
  let idle = 0;
  for (let i = 0; i < 200; i++) {
    const span = 5 + rnd(400);
    const s = bankRecord();
    buy(s, addDays(TODAY, -span), 1000, 'groceries');
    for (let k = rnd(60); k > 0; k--) {
      const category = pool[rnd(pool.length)];
      const tx = buy(s, addDays(TODAY, -rnd(span)), 100 + rnd(9000), category, { klass: rnd(12) === 0 ? 'game' : undefined, n: k });
      if (rnd(9) === 0) Object.assign(tx, { flow: 'in', kind: 'refund' });
    }
    for (let k = rnd(5); k > 0; k--) {
      const category = pool.filter((key) => klassOf(key) !== 'game')[rnd(pool.length - 4)];
      const rec = makeRecurring({ id: 'rec_' + k, source: 'detected', name: 'Line ' + k, mkey: 'line ' + k, amount: 100 + rnd(20000), cadence: ['weekly', 'monthly', 'quarterly', 'annual'][rnd(4)],
        anchor: addDays(TODAY, -rnd(rnd(3) ? 20 : 90)), category, active: rnd(6) > 0, verdict: [null, 'cut', 'cut', 'review'][rnd(4)] });
      s.recurring.push(rec);
      Object.assign(buy(s, rec.anchor, rec.amount, category, { klass: 'book', raw: rec.name }), { recurringId: rec.id });
    }
    lines(s, 100 * (1 + rnd(20)), 100 * (1 + rnd(30)));
    for (let k = rnd(5); k > 0; k--) s.settings.targets[pool[rnd(pool.length)]] = 1 + rnd(40000);
    const days = [30, 90, 365][rnd(3)];
    const read = plan(s, days);
    const want = oracle(s, days);
    const label = 'record ' + i + ', ' + days + ' days';
    assert.equal(read.window.covered, want.covered, label);
    assert.equal(read.cut.perMonth, want.cut, label + ': the cuts');
    assert.equal(read.game.save, want.game, label + ': the daily game');
    assert.equal(read.targets.reduce((n, one) => n + one.save, 0), want.targets, label + ': the targets');
    assert.equal(read.total.perMonth, want.cut + want.game + want.targets, label + ': the column adds up');
    assert.equal(read.total.perYear, read.total.perMonth * 12, label);
    for (const cents of [read.cut.perMonth, read.review.perMonth, read.game.save, read.game.under, ...read.targets.flatMap((one) => [one.save, one.under])]) {
      assert.ok(Number.isInteger(cents / 100) && cents >= 0, label + ': whole dollars, never below 0');
    }
    if (read.total.perMonth) freed += 1;
    if (s.recurring.some((rec) => rec.active && rec.verdict === 'cut' && !read.cut.lines.some((one) => one.id === rec.id))) idle += 1;
  }
  assert.ok(freed > 100, 'most of the records had something to free');
  assert.ok(idle > 20, 'and some a line in the Book whose cut frees nothing: stopped, or a payment of a card or transfer');
});

test('T12: no pace is read under 14 days on record, no rate under 60; nothing on record and an empty document read as nothing', () => {
  assert.equal(PLAN_PACE_DAYS, 14);
  const of = (days) => {
    const s = record(addDays(TODAY, -(days - 1)), (one) => {
      for (const day of every(addDays(TODAY, -(days - 1)), TODAY, 1)) row(one, day, -900, CAFE, { n: day });
      row(one, TODAY, 50000, ZELLE_A);
    });
    lines(s, 700, 700);
    noteTarget(s, 'groceries', 1000, NOW);
    book(s, { id: 'rec_a', name: 'Copperleaf Video', amount: 1500, anchor: TODAY, verdict: 'cut' });
    source(s, 1, 'Photo shoots', 'job', [ZELLE_A], { goal: { per: 'month', cents: 100000 } });
    return plan(s);
  };
  const thirteen = of(13);
  assert.equal(thirteen.read, false);
  assert.deepEqual([thirteen.game.pace, thirteen.game.save, targetOf(thirteen, 'groceries').pace, targetOf(thirteen, 'groceries').save], [null, 0, null, 0]);
  assert.equal(thirteen.bridge, null, 'no bridge without a pace, a cut marked or not');
  assert.equal(of(14).read, true);
  assert.ok(of(14).game.pace > 0 && of(14).bridge);
  assert.deepEqual([goalOf(of(59), 1).state, goalOf(of(59), 1).rate, goalOf(of(59), 1).fraction], ['early', null, 0]);
  assert.equal(goalOf(of(60), 1).state, 'short');
  assert.equal(goalOf(of(60), 1).rate, Math.round(50000 * 365 / 60 / 12 / 100) * 100);

  const none = bankRecord();
  for (const s of [none, defaultState(NOW), {}]) for (const days of [30, 90, 365]) {
    const read = flowPlan(s, NOW, days);
    assert.deepEqual([read.empty, read.read, read.game, read.bridge, read.widest], [true, false, null, null, null]);
    assert.deepEqual([read.total, read.targets, read.goals, read.without, read.cut.lines, read.cut.stopped, read.review.names], [{ perMonth: 0, perYear: 0 }, [], [], [], [], [], []]);
  }
});

test('the invitation names the widest extra with no target: never a need, the daily game, nor a category that has one', () => {
  const s = record('2026-01-01', (one) => {
    buy(one, '2026-11-01', 90000, 'health');
    buy(one, '2026-11-02', 7000, 'entertainment');
    buy(one, '2026-11-03', 5000, 'gifts');
  });
  assert.deepEqual(plan(s).widest, { category: 'entertainment', pace: 7100 });
  noteTarget(s, 'entertainment', 5000, NOW);
  assert.equal(plan(s).widest.category, 'gifts');
  const bare = record('2026-01-01', (one) => buy(one, '2026-11-01', 90000, 'health'));
  assert.equal(plan(bare).widest, null);
});

/* ------------------------------------------------------------------ what a rate counts */

test('T13: a One-off is never scaled to a year; a prospect is the whole goal short; an archived or removed source has no goal here', () => {
  const s = record('2026-07-10', (one) => { row(one, '2026-09-20', 50000, CHEQUE); });
  source(s, 1, 'Prize money', 'oneoff', [], { goal: { per: 'year', cents: 80000 } });
  fileDeposit(s, s.txs.find((tx) => tx.raw === CHEQUE).id, id(1), 'one', NOW);
  source(s, 2, 'App builds', 'job', [], { goal: { per: 'month', cents: 50000 } });
  source(s, 3, 'Old studio', 'job', [], { goal: { per: 'month', cents: 70000 } });
  source(s, 4, 'Side stall', 'job', [], { goal: { per: 'month', cents: 70000 } });
  editInlet(s, id(3), { gone: true }, NOW);
  editInlet(s, id(4), { removed: true }, NOW);
  const read = plan(s);
  assert.deepEqual(read.goals.map((one) => one.name), ['Prize money', 'App builds']);
  const prize = goalOf(read, 1);
  assert.deepEqual([prize.state, prize.received, prize.rate, prize.shortYear, prize.short], ['short', 50000, 50000, 30000, 2500], '$500.00 on 130 days is $500, not $1,404 a year');
  const none = goalOf(read, 2);
  assert.deepEqual([none.state, none.rate, none.short, none.shortYear, none.fraction], ['none', 0, 50000, 600000, 0]);
  // under 60 days a One-off still says what was received, and any other kind waits
  editInlet(s, id(1), { kind: 'job' }, NOW);
  const early = record('2026-10-20', (one) => { row(one, '2026-10-25', 50000, CHEQUE); });
  source(early, 1, 'Prize money', 'oneoff', [], { goal: { per: 'year', cents: 80000 } });
  fileDeposit(early, early.txs.find((tx) => tx.raw === CHEQUE).id, id(1), 'one', NOW);
  assert.equal(goalOf(plan(early), 1).state, 'short');
  editInlet(early, id(1), { kind: 'job' }, NOW);
  assert.equal(goalOf(plan(early), 1).state, 'early');
});

test('T13: Windfalls and Not yet filed are in no rate; sources without a goal are listed by what they brought', () => {
  const s = record('2025-10-01', (one) => {
    for (const day of every('2025-12-10', '2026-11-10', 30)) row(one, day, 30000, ZELLE_A);
    row(one, '2026-05-01', 90000, ZELLE_B);
    row(one, '2026-06-01', 70000, CHEQUE);
  });
  source(s, 1, 'Photo shoots', 'job', [ZELLE_A], { goal: { per: 'year', cents: 400000 } });
  const received = goalOf(plan(s), 1).received;
  assert.equal(received, 12 * 30000);
  noteInto(s, merchantKeyOf(s.txs.find((tx) => tx.raw === ZELLE_B).mkey), WINDFALL, NOW);
  assert.equal(goalOf(plan(s), 1).received, received, 'the windfall and the check nobody filed are not its money');
  source(s, 2, 'Print sales', 'job');
  source(s, 3, 'Market stall', 'job', [ZELLE_B]);
  assert.deepEqual(plan(s).without.map((one) => one.name), ['Market stall', 'Print sales']);
});

test('a source paid only before the 12 months is not said to have no money on record: its rate is nothing over them', () => {
  const s = record('2025-01-01', (one) => { row(one, '2025-06-01', 90000, ZELLE_A); });
  source(s, 1, 'Photo shoots', 'job', [ZELLE_A], { goal: { per: 'month', cents: 50000 } });
  source(s, 2, 'App builds', 'job', [], { goal: { per: 'month', cents: 50000 } });
  const quiet = goalOf(plan(s), 1);
  assert.deepEqual([quiet.state, quiet.rate, quiet.short, quiet.received, quiet.last], ['short', 0, 50000, 0, '2025-06-01']);
  assert.equal(goalOf(plan(s), 2).state, 'none');
});

test('T14: a payment another app reported counts once with its deposit; money in pencil or pending makes the rate an estimate', () => {
  const build = (fill) => {
    const s = record('2025-10-01', (one) => { for (const day of every('2025-12-10', '2026-11-10', 30)) row(one, day, 30000, ZELLE_A); fill(one); });
    source(s, 1, 'Photo shoots', 'job', [ZELLE_A], { goal: { per: 'year', cents: 400000 } });
    return s;
  };
  const plain = build(() => {});
  assert.deepEqual([goalOf(plan(plain), 1).received, goalOf(plan(plain), 1).est], [360000, false]);
  const pending = build((one) => { row(one, TODAY, 30000, ZELLE_A, { pending: true }); });
  assert.deepEqual([goalOf(plan(pending), 1).received, goalOf(plan(pending), 1).est], [390000, true], 'a deposit that has not posted');
  // the app reports the last deposit and one more the bank has not shown
  const reported = build(() => {});
  reportIn(reported, [item('a1', 'p-lark', 30000, '2026-11-09'), item('a2', 'p-lark', 11100, '2026-11-14')]);
  refresh(reported, NOW);
  source(reported, 2, 'Sittings', 'job', [], { goal: { per: 'year', cents: 400000 } });
  const matched = reported.txs.filter((tx) => tx.via === 'income' && !tx.matchId);
  assert.equal(matched.length, 1, 'one of the two met its deposit');
  for (const tx of reported.txs.filter((one) => one.via === 'income')) fileDeposit(reported, tx.id, id(2), 'one', NOW);
  const read = plan(reported);
  assert.equal(goalOf(read, 1).received + goalOf(read, 2).received, 360000 + 11100, 'the matched one once');
  assert.deepEqual([goalOf(read, 2).est, goalOf(read, 1).est], [true, false]);
});

/* ------------------------------------------------------------------ two devices */

/** One record on two devices: groceries from Jun 5, pay every 14 days, one client. */
function shared() {
  const s = bankRecord();
  row(s, '2026-06-05', -4200, 'QUARRY MARKET 118');
  for (const day of ['2026-10-02', '2026-10-16', '2026-10-30', '2026-11-13']) row(s, day, 210000, PAYROLL);
  row(s, '2026-11-01', 12000, ZELLE_A);
  buy(s, '2026-11-02', 40000, 'shopping');
  refresh(s, NOW);
  seedFlows(s, NOW);
  return s;
}

async function pair() {
  const a = deviceOf(shared(), () => NOW);
  const b = deviceOf(shared(), () => NOW + MIN);
  const repo = memory();
  await settle([a, b], repo);
  return { a, b, repo };
}

/** The owner's tap on a device: one target set or cleared, its own Undo step. */
function setTarget(d, cents, at, category = 'shopping') {
  d.clock = () => at;
  d.update((s) => { noteTarget(s, category, cents, at); }, { undo: 'target' });
}

/** What two devices show of the plan, without the ids each gave its own rows. */
const shownBy = (d, days = 30) => clone(flowPlan(d.state, NOW + 10 * MIN, days), (key, value) => value);

function sameOnBoth(a, b, cents, label) {
  assert.deepEqual([a.state.settings.targets.shopping ?? null, b.state.settings.targets.shopping ?? null], [cents, cents], label);
  assert.deepEqual(shownBy(a), shownBy(b), label + ': one plan');
}

test('T15: a target set, changed, removed and undone on two devices, in both orders: one target, one plan', async () => {
  const { a, b, repo } = await pair();
  const go = async (cents, label) => { await settle([a, b], repo); sameOnBoth(a, b, cents, label); };
  setTarget(a, 15000, NOW + 2 * MIN);
  await go(15000, 'set on A');
  setTarget(b, 20000, NOW + 5 * MIN);
  await go(20000, 'changed on B');
  a.clock = () => NOW + 6 * MIN;
  a.undo();
  await go(20000, 'A undoes its own set after B changed it: B\'s later say stands');
  setTarget(a, null, NOW + 8 * MIN);
  await go(null, 'removed on A');
  a.clock = () => NOW + 9 * MIN;
  a.undo();
  await go(20000, 'A undoes the removal');
  // set, or removed and changed, on both before they share: the later tap
  for (const [first, second, want] of [[15000, 20000, 20000], [null, 20000, 20000], [15000, null, null]]) {
    const two = await pair();
    setTarget(two.a, 9000, NOW + MIN);
    await settle([two.a, two.b], two.repo);
    setTarget(two.a, first, NOW + 4 * MIN);
    setTarget(two.b, second, NOW + 5 * MIN);
    await settle([two.b, two.a], two.repo);
    sameOnBoth(two.a, two.b, want, first + ' then ' + second);
  }
  // at one stamp: a removal beats a value, and of two values both devices keep the same one
  const tie = await pair();
  setTarget(tie.a, null, NOW + 4 * MIN);
  setTarget(tie.b, 7000, NOW + 4 * MIN);
  await settle([tie.a, tie.b], tie.repo);
  sameOnBoth(tie.a, tie.b, null, 'one stamp, a removal and a value');
  setTarget(tie.a, 15000, NOW + 6 * MIN);
  setTarget(tie.b, 9000, NOW + 6 * MIN);
  await settle([tie.a, tie.b], tie.repo);
  assert.equal(tie.a.state.settings.targets.shopping, tie.b.state.settings.targets.shopping);
  assert.deepEqual(shownBy(tie.a), shownBy(tie.b));
});

test('T16: a target is its own Undo step: an earlier action\'s Undo leaves it, and its own Undo travels', async () => {
  const { a, b, repo } = await pair();
  a.update((s) => { noteTarget(s, 'gifts', 5000, NOW + MIN); }, { undo: 'an earlier action' });
  setTarget(a, 15000, NOW + 2 * MIN);
  await settle([a, b], repo);
  sameOnBoth(a, b, 15000, 'set');
  a.clock = () => NOW + 3 * MIN;
  a.undo();
  await settle([a, b], repo);
  sameOnBoth(a, b, null, 'its own Undo');
  assert.equal(b.state.settings.targets.gifts, 5000, 'and only it');
  a.clock = () => NOW + 4 * MIN;
  a.undo();
  await settle([a, b], repo);
  assert.deepEqual([a.state.settings.targets, b.state.settings.targets], [{}, {}]);
});

test('T17: a goal on one device and the tag on another: both goals, one bridge, the source tagged last', async () => {
  const { a, b, repo } = await pair();
  a.update((s) => { makeInlet(s, { name: 'Print sales', kind: 'backend' }, NOW + MIN, id(1)); makeInlet(s, { name: 'Photo shoots', kind: 'job' }, NOW + MIN, id(2)); noteTarget(s, 'shopping', 10000, NOW + MIN); }, { undo: 'made' });
  await settle([a, b], repo);
  a.update((s) => editInlet(s, id(1), { goal: { per: 'year', cents: 400000 }, focus: true }, NOW + 2 * MIN), { undo: 'goal' });
  b.update((s) => editInlet(s, id(2), { goal: { per: 'month', cents: 100000 }, focus: true }, NOW + 3 * MIN), { undo: 'goal' });
  await settle([a, b], repo);
  for (const d of [a, b]) {
    const read = flowPlan(d.state, NOW + 10 * MIN, 30);
    assert.deepEqual(read.goals.map((one) => [one.name, one.per, one.goal, one.focus]).sort(), [['Photo shoots', 'month', 100000, true], ['Print sales', 'year', 400000, true]]);
    assert.deepEqual([read.bridge.name, read.bridge.cents], ['Photo shoots', read.total.perMonth], 'tagged last');
  }
  b.update((s) => editInlet(s, id(1), { goal: null }, NOW + 5 * MIN), { undo: 'goal' });
  await settle([a, b], repo);
  for (const d of [a, b]) assert.deepEqual(flowPlan(d.state, NOW + 10 * MIN, 30).goals.map((one) => one.name), ['Photo shoots']);
  assert.deepEqual(shownBy(a), shownBy(b));
});

test('T17b: a cut on a payment the owner sends is in the plan of both devices, given on either, and leaves both when cleared', async () => {
  const { a, b, repo } = await pair();
  let sent = null;
  a.update((s) => { sent = addByHand(s, { name: 'Window cleaner', amount: 9000, dueDay: 20 }, TODAY, NOW + MIN).id; refresh(s, NOW + MIN); }, { undo: 'added' });
  await settle([a, b], repo);
  const say = (d, value, at) => { d.clock = () => at; d.update((s) => { decideLine(s, s.recurring.find((rec) => rec.id === sent), 'verdict', value, at); }, { undo: 'verdict' }); };
  say(b, 'cut', NOW + 2 * MIN);
  await settle([b, a], repo);
  for (const d of [a, b]) {
    const read = flowPlan(d.state, NOW + 10 * MIN, 30);
    assert.deepEqual([read.cut.perMonth, read.cut.lines.map((one) => [one.name, one.state, one.day])], [9000, [['Window cleaner', 'due', '2026-11-20']]], 'the day it is next owed, as its checklist says');
  }
  assert.deepEqual(shownBy(a), shownBy(b));
  say(a, null, NOW + 3 * MIN);
  await settle([a, b], repo);
  for (const d of [a, b]) assert.equal(flowPlan(d.state, NOW + 10 * MIN, 30).cut.perMonth, 0);
  assert.deepEqual(shownBy(a), shownBy(b));
});

test('T18: two devices of different depth show the same plan and the same ladder: both are read from the shared floor', async () => {
  const build = (first) => {
    const s = bankRecord();
    row(s, first, -3000, 'QUARRY MARKET 118');
    for (const day of every('2025-07-04', '2026-11-13', 14)) if (day >= first) row(s, day, 210000, PAYROLL);
    for (const day of every('2025-07-20', TODAY, 9)) if (day >= first) buy(s, day, 6000, 'shopping');
    for (const day of every('2025-07-01', TODAY, 1)) if (day >= first) row(s, day, -900, CAFE, { n: day });
    refresh(s, NOW);
    lines(s, 700, 700);
    seedFlows(s, NOW);
    return s;
  };
  const deep = deviceOf(build('2025-07-01'), () => NOW);
  const young = deviceOf(build('2026-08-01'), () => NOW + MIN);
  const repo = memory();
  await settle([deep, young], repo);
  setTarget(deep, 5000, NOW + 2 * MIN);
  deep.update((s) => { source(s, 1, 'Day job', 'steady', [PAYROLL], { goal: { per: 'month', cents: 500000 } }); }, { undo: 'source' });
  await settle([deep, young], repo);
  for (const days of [30, 90, 365]) {
    const strip = (read) => ({ ...read, window: { ...read.window } });
    assert.deepEqual(strip(shownBy(deep, days)), strip(shownBy(young, days)), days + ' days');
  }
  const read = shownBy(deep, 365);
  assert.equal(read.window.covered, 108, 'Aug 1 to Nov 16 on both');
  assert.equal(read.goals[0].days, 108);
  assert.deepEqual(clone(incomeLadder(deep.state, NOW)), clone(incomeLadder(young.state, NOW)), 'the ladder');
  assert.equal(incomeLadder(deep.state, NOW).days, 108);
});

test('T19: the two builds before this one read every cell of these rounds with their own strict readers and write them back unchanged', async (t) => {
  // a target set, changed on the other device, removed, its removal undone; then a goal and the tag on each, one cleared
  const sections = [];
  const { a, b, repo } = await pair();
  const round = async () => { await settle([a, b], repo); sections.push(JSON.parse(repo.text).flows); };
  setTarget(a, 15000, NOW + 2 * MIN);
  await round();
  setTarget(b, 20000, NOW + 3 * MIN);
  await round();
  setTarget(a, null, NOW + 4 * MIN);
  await round();
  a.clock = () => NOW + 5 * MIN;
  a.undo();
  await round();
  a.update((s) => { makeInlet(s, { name: 'Print sales', kind: 'backend' }, NOW + 6 * MIN, id(1)); makeInlet(s, { name: 'Photo shoots', kind: 'job' }, NOW + 6 * MIN, id(2)); }, { undo: 'made' });
  await round();
  a.update((s) => editInlet(s, id(1), { goal: { per: 'year', cents: 400000 }, focus: true }, NOW + 7 * MIN), { undo: 'goal' });
  b.update((s) => editInlet(s, id(2), { goal: { per: 'month', cents: 100000 }, focus: true }, NOW + 8 * MIN), { undo: 'goal' });
  await round();
  b.update((s) => editInlet(s, id(1), { goal: null, focus: false }, NOW + 9 * MIN), { undo: 'goal' });
  await round();
  assert.deepEqual(sections.slice(0, 4).map((one) => one.targets.shopping).map((cell) => [cell.v ?? null, !!cell.deleted, !!cell.undo]), [[15000, false, false], [20000, false, false], [null, true, false], [20000, false, true]]);
  assert.ok(sections[5].inlets[id(1)].focus.v && sections[5].inlets[id(2)].goal.v.cents === 100000 && sections[6].inlets[id(1)].goal.deleted, 'the goals, the tags and a removal');
  const root = fileURLToPath(new URL('..', import.meta.url));
  for (const commit of ['f414276', 'f114955']) {
    let dir = null;
    try {
      dir = mkdtempSync(join(tmpdir(), 'networth-old-'));
      const tar = execFileSync('git', ['archive', '--format=tar', commit, 'js'], { cwd: root, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
      writeFileSync(join(dir, 'old.tar'), tar);
      execFileSync('tar', ['-xf', join(dir, 'old.tar'), '-C', dir]);
    } catch {
      if (dir) rmSync(dir, { recursive: true, force: true });
      t.skip('no git, or a copy without that build');
      return;
    }
    try {
      const from = (file) => import(pathToFileURL(join(dir, 'js', 'model', file)).href);
      const [oldShare, oldFlows, oldSchema] = [await from('share.js'), await from('flowsection.js'), await from('schema.js')];
      for (const section of sections) {
        assert.deepEqual(oldFlows.readFlows(clone(section)), readFlows(clone(section)), commit + '\'s strict reader takes every cell');
        const text = fileText({ v: 1, app: 'networth', savedAt: 5, byHand: {}, flows: section });
        assert.ok(oldShare.readSharedFile(text), commit + ' reads the file');
        const state = oldSchema.defaultState(NOW);
        state.settings.words = 'finance';
        state.settings.wordsAt = NOW;
        const repo = memory();
        repo.text = text;
        repo.sha = 's0';
        await oldShare.roundShared({ state: () => state, stale: () => false, update: (now) => now(state) }, repo, () => NOW + 20 * MIN);
        assert.deepEqual(readSharedFile(repo.text).flows.targets, readFlows(section).targets, commit + ' writes the targets back');
        assert.deepEqual(readSharedFile(repo.text).flows.inlets, readFlows(section).inlets, commit + ' writes the goals and the tags back');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('nothing new travels: the section after a target, a goal and a cut holds the maps and the cells it held before this pass', () => {
  const s = shared();
  noteTarget(s, 'shopping', 15000, NOW);
  source(s, 1, 'Print sales', 'job', [], { goal: { per: 'year', cents: 400000 }, focus: true });
  flowPlan(s, NOW, 30);
  const out = exportFlows(s, NOW);
  assert.deepEqual(Object.keys(out).sort(), ['inlets', 'since', 'targets', ...(out.v !== undefined ? ['v'] : [])].sort());
  assert.deepEqual(out.targets, { shopping: { v: 15000, at: NOW } });
  assert.deepEqual(Object.keys(out.inlets[id(1)]).sort(), ['focus', 'goal', 'kind', 'name']);
  assert.deepEqual(storedFlows(s).targets, out.targets);
  assert.equal(inletsOf(s).get(id(1)).goal.cents, 400000);
});
