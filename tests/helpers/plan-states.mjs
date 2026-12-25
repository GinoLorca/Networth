/**
 * The plan's states for the tests (pass 4): each a record and the moment it is read at. The first seven are the sample
 * owner's record with more or less of the plan set, the rest a small invented bank record of some length. Every name,
 * merchant and figure is invented. The section of each, as plain text in both word modes, is in plan-states.txt.
 */

import { buildDemoState } from '../../js/model/demo.js';
import { addDays } from '../../js/model/dates.js';
import { makeAccount, makeRecurring } from '../../js/model/schema.js';
import { refresh } from '../../js/model/detect.js';
import { merchantKeyOf } from '../../js/model/corrections.js';
import { decideLine, noteInto, noteTarget, seedFlows } from '../../js/model/flowsection.js';
import { editInlet, fileDeposit, inletsOf, makeInlet } from '../../js/model/inlets.js';
import { CHEQUE, NOW, PAYROLL, TODAY, ZELLE_A, bankRecord, every, row } from './inlets-fixture.mjs';

/** The sample is read at this moment. */
export const SAMPLE_AT = new Date('2026-06-18T14:30:00').getTime();
const DAY = 86400000;
const JOB = 'n0000000000001';

const lineOf = (s, re) => s.recurring.find((rec) => re.test(rec.name));
const sourceOf = (s, name) => [...inletsOf(s).values()].find((one) => one.name === name).id;
const sample = () => buildDemoState(SAMPLE_AT, { moneyIn: true });

/** The sample with nothing of the plan set: no verdict to cut or review, no target, no goal, no tag. */
function bare() {
  const s = sample();
  for (const rec of s.recurring.filter((one) => one.verdict === 'cut' || one.verdict === 'review')) decideLine(s, rec, 'verdict', null, SAMPLE_AT);
  for (const category of Object.keys(s.settings.targets)) noteTarget(s, category, null, SAMPLE_AT);
  for (const one of inletsOf(s).values()) editInlet(s, one.id, { goal: null, focus: false }, SAMPLE_AT);
  return s;
}

/** A bank record of `days` days: a cafe stop a day, an arcade every nine days, pay every two weeks; its win line `win`. */
function short(days, win) {
  const s = bankRecord();
  const from = addDays(TODAY, -(days - 1));
  row(s, from, -3000, 'QUARRY MARKET 118');
  for (const day of every(from, TODAY, 1)) row(s, day, -900, 'FERNLEAF CAFE 0042', { n: day });
  for (const day of every(addDays(from, 3), TODAY, 9)) row(s, day, -6000, 'PIXEL PARLOR ARCADE', { n: day });
  for (const day of every('2026-07-10', '2026-11-13', 14)) if (day >= from) row(s, day, 200000, PAYROLL);
  refresh(s, NOW);
  const begun = addDays(TODAY, -3);
  s.habits = days >= 15 ? [{ from: begun, work: 1500, off: 2000, winWork: win, winOff: win }] : [];
  s.meta.matchStart = days >= 15 ? begun : null;
  seedFlows(s, NOW);
  makeInlet(s, { name: 'Day job', kind: 'steady' }, NOW, JOB);
  const pay = s.txs.find((tx) => tx.raw === PAYROLL);
  if (pay) noteInto(s, merchantKeyOf(pay.mkey), JOB, NOW);
  return s;
}

/** A record of 22 months whose one source was paid in June 2025 alone, with a goal. */
function quiet(goal) {
  const s = bankRecord();
  row(s, '2025-01-01', -3000, 'QUARRY MARKET 118');
  row(s, '2025-06-01', 90000, ZELLE_A);
  refresh(s, NOW);
  seedFlows(s, NOW);
  makeInlet(s, { name: 'Photo shoots', kind: 'job' }, NOW, JOB);
  noteInto(s, merchantKeyOf(s.txs.find((tx) => tx.raw === ZELLE_A).mkey), JOB, NOW);
  editInlet(s, JOB, { goal }, NOW);
  return [s, NOW];
}

/** The brief's 12 states, by the names plan-states.txt gives them. */
export const STATES = {
  'nothing set': () => [bare(), SAMPLE_AT],
  'nothing set, no source named': () => { const s = bare(); s.share.flows.inlets = {}; return [s, SAMPLE_AT]; },
  'nothing on record': () => { const s = bankRecord(); seedFlows(s, NOW); return [s, NOW]; },
  'only cuts': () => {
    const s = bare();
    decideLine(s, lineOf(s, /hulu/i), 'verdict', 'cut', SAMPLE_AT - 45 * DAY);
    decideLine(s, lineOf(s, /spotify/i), 'verdict', 'cut', SAMPLE_AT);
    decideLine(s, lineOf(s, /apple/i), 'verdict', 'review', SAMPLE_AT);
    return [s, SAMPLE_AT];
  },
  'only targets': () => { const s = bare(); noteTarget(s, 'entertainment', 6000, SAMPLE_AT); noteTarget(s, 'transit', 20000, SAMPLE_AT); return [s, SAMPLE_AT]; },
  'only goals (one met, one a year, a prospect)': () => {
    const s = bare();
    for (const [name, per, cents] of [['Photo shoots', 'month', 100000], ['Day job', 'month', 380000], ['Stock photos', 'year', 400000], ['App builds', 'month', 50000]]) {
      editInlet(s, sourceOf(s, name), { goal: { per, cents } }, SAMPLE_AT);
    }
    return [s, SAMPLE_AT];
  },
  'everything: the sample as this pass leaves it, its cafe target kept to show the row': () => { const s = sample(); noteTarget(s, 'cafe', 12000, SAMPLE_AT); return [s, SAMPLE_AT]; },
  'a record of 9 days': () => {
    const s = short(9, 700);
    noteTarget(s, 'entertainment', 10000, NOW);
    editInlet(s, JOB, { goal: { per: 'month', cents: 420000 } }, NOW);
    return [s, NOW];
  },
  'a record of 20 days': () => {
    const s = short(20, 700);
    noteTarget(s, 'entertainment', 10000, NOW);
    editInlet(s, JOB, { goal: { per: 'month', cents: 420000 } }, NOW);
    return [s, NOW];
  },
  '130 days, the pace under the win line, the target held, a goal short': () => {
    const s = short(130, 1200);
    noteTarget(s, 'entertainment', 40000, NOW);
    editInlet(s, JOB, { goal: { per: 'month', cents: 480000 }, focus: true }, NOW);
    return [s, NOW];
  },
  '130 days, nothing set, the pace under the win line': () => [short(130, 1200), NOW],
  'a cut that stopped, a One-off with a goal': () => {
    const s = short(130, 700);
    for (const day of ['2026-07-11', '2026-08-11', '2026-09-11']) row(s, day, -1500, 'KITEFIELD CLOUD 800-777', { account: 'acc_card' });
    row(s, '2026-09-20', 50000, CHEQUE);
    refresh(s, NOW);
    decideLine(s, lineOf(s, /kitefield/i), 'verdict', 'cut', NOW - 60 * DAY);
    const prize = makeInlet(s, { name: 'Prize money', kind: 'oneoff' }, NOW, 'n0000000000002');
    fileDeposit(s, s.txs.find((tx) => tx.raw === CHEQUE).id, prize, 'one', NOW);
    editInlet(s, prize, { goal: { per: 'year', cents: 80000 } }, NOW);
    return [s, NOW];
  },
};

/** A year on record with one line of $40 a month in Entertainment, a target of $50 on it, and the verdict given. */
function target(verdict) {
  const s = bankRecord();
  row(s, '2025-06-01', -3000, 'QUARRY MARKET 118');
  s.recurring.push(makeRecurring({ id: 'rec_club', name: 'Juniper Film Club', mkey: 'juniper film club', amount: 4000, cadence: 'monthly', anchor: '2026-11-05', category: 'entertainment', source: 'detected', verdict }));
  for (const day of ['2026-09-05', '2026-10-05', '2026-11-05']) {
    Object.assign(row(s, day, -4000, 'JUNIPER FILM CLUB', { account: 'acc_card' }), { klass: 'book', category: 'entertainment', recurringId: 'rec_club', locks: ['category', 'klass'] });
  }
  seedFlows(s, NOW);
  noteTarget(s, 'entertainment', 5000, NOW);
  return [s, NOW];
}

/** States beside the brief's 12, for the rows and the edges they do not show. */
export const MORE = {
  /** 13 days with a line marked to cut: its worth is the Book's, and no total or bridge is read from so few days. */
  'a cut before a pace': () => {
    const s = short(13, 700);
    s.recurring.push(makeRecurring({ id: 'rec_own', name: 'Larkspur Yoga', mkey: 'larkspur yoga', amount: 4500, cadence: 'monthly', anchor: '2026-11-28', category: 'subscriptions', source: 'manual', since: '2026-11-10', locks: ['name', 'category'], verdict: 'cut' }));
    return [s, NOW];
  },
  /** The match has begun and the period holds under 14 days (the shared floor of a younger device). */
  'a win line before a pace': () => { const s = short(130, 700); s.share.flows.since = '2026-11-08'; return [s, NOW]; },
  /** A target on a category of the daily game alone: still an invitation, and the target named with its way out. */
  'only a daily-game target': () => { const s = bare(); noteTarget(s, 'cafe', 12000, SAMPLE_AT); return [s, SAMPLE_AT]; },
  /** Five lines to cut and five under review, and the loan on record beside them: three named, then how many more. */
  'many lines marked': () => {
    const s = bare();
    s.recurring.forEach((rec, i) => { if (rec.byHand !== true && i < 12) decideLine(s, rec, 'verdict', i % 2 ? 'cut' : 'review', SAMPLE_AT); });
    return [s, SAMPLE_AT];
  },
  /**
   * Lines marked to cut that a cut would not free, beside two it would: stopped though the owner named or added them, a
   * card's payment, a loan on record. The days of a yearly line and of one that stopped last year are in other years.
   */
  'cut lines that free nothing': () => {
    const s = bankRecord();
    row(s, '2025-06-01', -3000, 'QUARRY MARKET 118');
    s.accounts.push(makeAccount({ id: 'acc_loan', source: 'manual', type: 'loan', name: 'Car loan', balance: -900000, asOf: NOW, basis: 'manual' }));
    const line = (n, name, amount, day, last, more = {}) => {
      const rec = makeRecurring({ id: 'rec_' + n, name, mkey: name.toLowerCase(), amount, cadence: 'monthly', anchor: last || day, category: 'subscriptions', source: 'manual', since: day, locks: ['name', 'category'], verdict: 'cut', ...more });
      s.recurring.push(rec);
      if (last) Object.assign(row(s, last, -amount, name.toUpperCase(), { account: 'acc_card' }), { klass: 'book', recurringId: rec.id });
    };
    line(1, 'Tern Weather', 12000, '2026-01-05', '2026-03-02', { cadence: 'annual' });
    line(2, 'Harbor Gym', 6000, '2026-01-05', '2026-11-04');
    line(3, 'Copperleaf Video', 1549, '2025-06-05', '2025-12-08');
    line(4, 'Lantern Radio', 1199, '2026-02-05', '2026-08-08');
    line(5, 'Larkspur Yoga', 4500, '2026-07-01', null);
    line(6, 'Card autopay', 20000, '2026-01-05', '2026-11-03', { category: 'card_payment' });
    line(7, 'Car loan', 25000, '2026-01-05', '2026-11-05', { category: 'debt_service', toAccountId: 'acc_loan' });
    line(8, 'Willow Press', 900, '2026-01-05', '2026-06-09', { verdict: 'review' });
    seedFlows(s, NOW);
    return [s, NOW];
  },
  /** Two lines marked to cut on a card the owner has hidden: one still charged each month, one that stopped. */
  'lines on a hidden card': () => {
    const s = bankRecord();
    row(s, '2025-06-01', -3000, 'QUARRY MARKET 118');
    const line = (n, name, amount, days) => {
      s.recurring.push(makeRecurring({ id: 'rec_' + n, name, mkey: name.toLowerCase(), amount, cadence: 'monthly', anchor: days[days.length - 1], accountId: 'acc_card', category: 'subscriptions', source: 'detected', verdict: 'cut', locks: ['name'] }));
      for (const day of days) Object.assign(row(s, day, -amount, name.toUpperCase(), { account: 'acc_card' }), { klass: 'book', recurringId: 'rec_' + n });
    };
    line(1, 'Kitefield Cloud', 1299, ['2026-09-04', '2026-10-04', '2026-11-04']);
    line(2, 'Lantern Radio', 1199, ['2026-06-08', '2026-07-08', '2026-08-08']);
    seedFlows(s, NOW);
    s.accounts.find((one) => one.id === 'acc_card').hidden = true;
    return [s, NOW];
  },
  /** One line of $40 a month in a category with a target of $50: kept, then marked to cut. */
  'a target, its line kept': () => target(null),
  'a target, its line marked cut': () => target('cut'),
  /** The sample's card payment and its loan marked to cut, and nothing else set: named, and counted nowhere. */
  'only lines that free nothing': () => {
    const s = bare();
    for (const re of [/^Alderline/, /^Scheduled Transfer/]) decideLine(s, lineOf(s, re), 'verdict', 'cut', SAMPLE_AT);
    return [s, SAMPLE_AT];
  },
  /** A deposit still pending and a goal a year under it: money received that is an estimate. */
  'pending money': () => {
    const s = short(130, 700);
    row(s, TODAY, 200000, PAYROLL, { pending: true });
    refresh(s, NOW);
    editInlet(s, JOB, { goal: { per: 'month', cents: 480000 } }, NOW);
    return [s, NOW];
  },
  /** A full year with money only before it: a rate of nothing, never "no money on record", and the day it was last paid. */
  'quiet for a year': () => quiet({ per: 'month', cents: 50000 }),
  'quiet for a year, a goal a year': () => quiet({ per: 'year', cents: 500000 }),
};
