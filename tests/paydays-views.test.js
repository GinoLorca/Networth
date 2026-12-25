/**
 * Step 3b, the screens and words of paydays (PAYDAYS-3B sections 2, 6 and 8): In and out's captions (a payer with pay
 * streams in two accounts is named by account; new pay; one payday, and a payday fewer), a Steady pay row's new pay,
 * Last deposit, the newest linked deposit of a stream, a bonus included, and the lines of a payroll that stopped, which
 * name its last paycheck. Most views are given their inputs directly, so those tests read the screens alone; the ones
 * that say "through the model" or "the page" read the same screens from a record. What the model gives (flows'
 * inAndOut, inlets' moneyInBySource): a pay stream carries `fresh: true` only when it is new in the period and
 * `accountId` only when its payer has pay streams in two accounts, neither key otherwise; a Steady pay row's `fresh` is
 * a count, 0 with none. Every payer, name and figure here is invented.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { addDays } from '../js/model/dates.js';
import { inAndOut } from '../js/model/flows.js';
import { merchantKeyOf } from '../js/model/corrections.js';
import { fileQueueItem, makeInlet, moneyInBySource } from '../js/model/inlets.js';
import { MIN, NOW, PAYROLL, TODAY, bankRecord, refresh, row } from './helpers/inlets-fixture.mjs';

const MODES = ['chess', 'finance'];
const SECOND = 'HARBOR LIGHT CAFE PAYROLL PPD ID: 7781';
const NAME = 'Northwind Tooling Payroll';
const NAME2 = 'Harbor Light Cafe Payroll';
const STIPEND = 'Juniper Row Stipend';

/** The pure word functions of the views, called in a process of their own (the views import the store). */
function call(calls) {
  const helper = fileURLToPath(new URL('./helpers/inlets-words.mjs', import.meta.url));
  const out = JSON.parse(execFileSync(process.execPath, [helper, JSON.stringify(calls)], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
  assert.ok(Array.isArray(out), String(out).slice(0, 600));
  return out;
}
const text = (markup) => String(markup || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
const sum = (list, key) => list.reduce((n, item) => n + item[key], 0);

/** One pay stream of In and out's `paydays.streams` with both keys there (`left` is not read by the captions). */
const one = (id, name, accountId, now, before, fresh = false) => ({ id, name, accountId, now, before, extra: now - before, left: 0, fresh });
/** The same as the model gives it when it is not new pay and its payer pays into one account: neither key. */
const bare = (id, name, now, before) => ({ id, name, now, before, extra: now - before, left: 0 });
/** In and out's `paydays` over those streams. */
const paydaysOf = (streams) => ({ now: sum(streams, 'now'), before: sum(streams, 'before'), extra: sum(streams, 'extra'), left: 0, streams });
const differ = (now, before, days) => (now === 1 ? '1 payday' : now + ' paydays') + ' in these ' + days + ' days, ' + before + ' in the ' + days
  + ' before; the change leaves the ' + (now > before ? 'extra ' : 'missing ') + (Math.abs(now - before) === 1 ? 'one' : Math.abs(now - before)) + ' out.';
const newPay = (now, days) => (now === 1 ? '1 payday in these ' + days + ' days, none before: new pay, so the change counts it.'
  : now + ' paydays in these ' + days + ' days, none before: new pay, so the change counts them all.');

let ids = 0;
const nid = () => 'n' + (0x2000000000000 + (ids += 1)).toString(16).slice(-13);
const txOf = (s, raw) => s.txs.find((tx) => tx.raw === raw);
/** A payroll every 14 days, the latest `latest` days ago, back `back` days. */
function payroll(s, { latest = 6, back = 300, cents = 210000, raw = PAYROLL, account } = {}) {
  for (let d = addDays(TODAY, -latest); d >= addDays(TODAY, -back); d = addDays(d, -14)) row(s, d, cents, raw, account ? { account } : {});
}

/* ------------------------------------------------------------------ In and out's captions */

test('In and out\'s caption names the account of a payer with pay streams in two accounts, so the same name never reads twice', () => {
  const accounts = bankRecord().accounts;
  const split = paydaysOf([one('s1', NAME, 'acc_chk', 2, 3), one('s2', NAME, 'acc_sav', 2, 3)]);
  for (const words of MODES) {
    const [both, nick, half, others, lone, lost, young] = call([
      ['list:flows', 'paydayCaptions', split, 30, words, accounts],
      // an account the owner named
      ['list:flows', 'paydayCaptions', split, 30, words, accounts.map((account) => (account.id === 'acc_sav' ? { ...account, nick: 'Rainy day' } : account))],
      // one of the two has as many paydays as before: the other is still named by its account
      ['list:flows', 'paydayCaptions', paydaysOf([one('s1', NAME, 'acc_chk', 2, 2), one('s2', NAME, 'acc_sav', 2, 3)]), 30, words, accounts],
      // two payers, each with one stream: their names alone
      ['list:flows', 'paydayCaptions', paydaysOf([one('s1', NAME, 'acc_chk', 2, 3), one('s3', NAME2, 'acc_chk', 3, 2)]), 30, words, accounts],
      // one pay stream: no name
      ['list:flows', 'paydayCaptions', paydaysOf([one('s1', NAME, 'acc_chk', 2, 3)]), 30, words, accounts],
      // an account that is not on record, or none: the name alone, never an empty account
      ['list:flows', 'paydayCaptions', paydaysOf([one('s1', NAME, 'acc_gone', 2, 3), one('s2', NAME, null, 2, 3)]), 30, words, accounts],
      // no window before: nothing to compare
      ['list:flows', 'paydayCaptions', { now: 4, before: null, extra: 0, left: 0, streams: [] }, 30, words, accounts],
    ]);
    assert.deepEqual(both, [NAME + ' into Everyday: ' + differ(2, 3, 30), NAME + ' into Savings: ' + differ(2, 3, 30)], words + ': each account once');
    assert.deepEqual(nick, [NAME + ' into Everyday: ' + differ(2, 3, 30), NAME + ' into Rainy day: ' + differ(2, 3, 30)], words + ': the owner\'s name for the account');
    assert.deepEqual(half, [NAME + ' into Savings: ' + differ(2, 3, 30)], words + ': the one that differs, by its account');
    assert.deepEqual(others, [NAME + ': ' + differ(2, 3, 30), NAME2 + ': ' + differ(3, 2, 30)], words + ': two payers by name');
    assert.deepEqual(lone, [differ(2, 3, 30)], words + ': one stream, no name');
    assert.deepEqual(lost, [NAME + ': ' + differ(2, 3, 30), NAME + ': ' + differ(2, 3, 30)], words + ': no account to name');
    assert.deepEqual(young, [], words + ': no window before, no caption');
  }
});

test('In and out\'s caption says new pay for a pay stream first paid inside the period: the change counts every one of its paydays', () => {
  const accounts = bankRecord().accounts;
  for (const words of MODES) {
    const [many, single, beside, splitNew, notNew] = call([
      ['list:flows', 'paydayCaptions', paydaysOf([one('s3', NAME2, 'acc_chk', 3, 0, true)]), 90, words, accounts],
      ['list:flows', 'paydayCaptions', paydaysOf([one('s3', NAME2, 'acc_chk', 1, 0, true)]), 30, words, accounts],
      // beside a payroll that compares like with like, and a stream with as many paydays as before (no caption of its own)
      ['list:flows', 'paydayCaptions', paydaysOf([one('s1', NAME, 'acc_chk', 6, 7), one('s3', NAME2, 'acc_chk', 3, 0, true), one('s4', STIPEND, 'acc_chk', 3, 3)]), 90, words, accounts],
      // new pay paid into two accounts: each named by its account
      ['list:flows', 'paydayCaptions', paydaysOf([one('s3', NAME2, 'acc_chk', 3, 0, true), one('s5', NAME2, 'acc_sav', 3, 0, true)]), 90, words, accounts],
      // none in the window before, yet not new (the calendar of a monthly stream): like with like, as before step 3b
      ['list:flows', 'paydayCaptions', paydaysOf([one('s4', STIPEND, 'acc_chk', 2, 0, false)]), 30, words, accounts],
    ]);
    assert.deepEqual(many, [newPay(3, 90)], words + ': three paydays of new pay');
    assert.equal(many[0], '3 paydays in these 90 days, none before: new pay, so the change counts them all.', words + ': the words');
    assert.deepEqual(single, ['1 payday in these 30 days, none before: new pay, so the change counts it.'], words + ': one payday of new pay');
    assert.deepEqual(beside, [NAME + ': ' + differ(6, 7, 90), NAME2 + ': ' + newPay(3, 90)], words + ': named beside the others');
    assert.deepEqual(splitNew, [NAME2 + ' into Everyday: ' + newPay(3, 90), NAME2 + ' into Savings: ' + newPay(3, 90)], words + ': new pay in two accounts');
    assert.deepEqual(notNew, [differ(2, 0, 30)], words + ': not new, like with like');
  }
});

test('In and out\'s caption counts one payday as "1 payday" and calls a payday fewer the missing one, in the words of the Steady pay rows under it', () => {
  const year = { cents: 0, est: false, paid: 0, months: 12, cash: 0, deposits: 0, payments: 0 };
  // [paydays now, paydays before, days, the caption]
  const cases = [
    [1, 2, 30, '1 payday in these 30 days, 2 in the 30 before; the change leaves the missing one out.'],
    [1, 0, 30, '1 payday in these 30 days, 0 in the 30 before; the change leaves the extra one out.'],
    [2, 1, 30, '2 paydays in these 30 days, 1 in the 30 before; the change leaves the extra one out.'],
    [6, 7, 90, '6 paydays in these 90 days, 7 in the 90 before; the change leaves the missing one out.'],
    [0, 2, 30, '0 paydays in these 30 days, 2 in the 30 before; the change leaves the missing 2 out.'],
    [1, 4, 90, '1 payday in these 90 days, 4 in the 90 before; the change leaves the missing 3 out.'],
    [5, 3, 30, '5 paydays in these 30 days, 3 in the 30 before; the change leaves the extra 2 out.'],
  ];
  for (const words of MODES) {
    const captions = call(cases.map(([now, before, days]) => ['list:flows', 'paydayCaptions', paydaysOf([bare('s1', NAME, now, before)]), days, words, []]));
    assert.deepEqual(captions.map((list) => list.join()), cases.map((one) => one[3]), words);
    const rows = call(cases.map(([now, before, days]) => ['inflows', 'whyOf', { words },
      { kind: 'steady', year, paydays: { now, before, extra: now - before, left: 0, mixed: false, fresh: 0, elsewhere: 0 } }, days]));
    assert.deepEqual(rows.map((why) => text(why) + '.'), cases.map((one) => one[3]), words + ': a Steady pay row says the same of the same paydays');
  }
});

test('the captions of what the model gives a plain record: two payrolls paid since the floor carry neither fresh nor accountId, as the older builds\' In and out, and read by their names, like with like', () => {
  const s = bankRecord();
  payroll(s, { latest: 2 });
  payroll(s, { latest: 12, cents: 150000, raw: SECOND });
  refresh(s, NOW);
  // the first paid 2 and 16 days ago against 30, 44 and 58, the second 12 and 26 against 40 and 54; at 90 days 7 against 6
  // and 6 against 6
  const want = { 30: [[NAME, 2, 3], [NAME2, 2, 2]], 90: [[NAME, 7, 6], [NAME2, 6, 6]] };
  for (const days of [30, 90]) {
    const { paydays } = inAndOut(s, NOW, days);
    for (const x of paydays.streams) assert.deepEqual(Object.keys(x).sort(), ['before', 'extra', 'id', 'left', 'name', 'now'], days + ' days: ' + x.name + ' has the older builds\' keys, no more');
    assert.deepEqual(paydays.streams.map((x) => [x.name, x.now, x.before]).sort((a, b) => (a[0] < b[0] ? 1 : -1)), want[days], days + ' days: the counts');
    for (const words of MODES) {
      const [captions] = call([['list:flows', 'paydayCaptions', paydays, days, words, s.accounts]]);
      assert.deepEqual(captions, want[days].filter(([, now, before]) => now !== before).map(([name, now, before]) => name + ': ' + differ(now, before, days)), words + ', ' + days + ' days');
    }
  }
});

/**
 * N9's record: a payroll split between two accounts ($1,600 and $500 every 14 days, the latest 2 days ago) and a second
 * payroll begun 40 days ago ($1,500 every 14 days: 40, 26 and 12 days ago).
 */
function n9Record() {
  const s = bankRecord();
  payroll(s, { latest: 2, cents: 160000 });
  payroll(s, { latest: 2, cents: 50000, account: 'acc_sav' });
  for (const ago of [12, 26, 40]) row(s, addDays(TODAY, -ago), 150000, SECOND);
  refresh(s, NOW);
  return s;
}
/** N9's captions: at 30 days the second payroll was paid in the window before too; at 90 days it is new pay. */
const N9 = {
  30: [NAME2 + ': ' + differ(2, 1, 30), NAME + ' into Everyday: ' + differ(2, 3, 30), NAME + ' into Savings: ' + differ(2, 3, 30)],
  90: [NAME2 + ': ' + newPay(3, 90), NAME + ' into Everyday: ' + differ(7, 6, 90), NAME + ' into Savings: ' + differ(7, 6, 90)],
};

test('N9, the captions: a pay split between two accounts and a second payroll begun 40 days ago, at 30 and 90 days', () => {
  const accounts = bankRecord().accounts;
  const shapes = {
    30: paydaysOf([one('s1', NAME, 'acc_chk', 2, 3), one('s2', NAME, 'acc_sav', 2, 3), one('s3', NAME2, 'acc_chk', 2, 1)]),
    90: paydaysOf([one('s1', NAME, 'acc_chk', 7, 6), one('s2', NAME, 'acc_sav', 7, 6), one('s3', NAME2, 'acc_chk', 3, 0, true)]),
  };
  for (const words of MODES) {
    const [at30, at90] = call([['list:flows', 'paydayCaptions', shapes[30], 30, words, accounts], ['list:flows', 'paydayCaptions', shapes[90], 90, words, accounts]]);
    assert.deepEqual(at30.slice().sort(), N9[30], words + ': 30 days, each account named, the second payroll like with like');
    assert.deepEqual(at90.slice().sort(), N9[90], words + ': 90 days, each account named, the second payroll new pay');
  }
});

test('N9, the counts the captions read: the model counts the record\'s paydays stream by stream as the captions\' shapes have them', () => {
  const s = n9Record();
  const counts = (days) => inAndOut(s, NOW, days).paydays.streams.map((x) => [x.name, x.now, x.before].join('|')).sort();
  assert.deepEqual(counts(30), [NAME2 + '|2|1', NAME + '|2|3', NAME + '|2|3'], '30 days');
  assert.deepEqual(counts(90), [NAME2 + '|3|0', NAME + '|7|6', NAME + '|7|6'], '90 days');
});

test('N9 through the model: In and out\'s own paydays of that record give the split caption and new pay at 30 and 90 days', () => {
  const s = n9Record();
  for (const days of [30, 90]) {
    const io = inAndOut(s, NOW, days);
    for (const words of MODES) {
      const [captions] = call([['list:flows', 'paydayCaptions', io.paydays, days, words, s.accounts]]);
      assert.deepEqual(captions.slice().sort(), N9[days], words + ', ' + days + ' days');
    }
  }
});

/* ------------------------------------------------------------------ In and out on the page */

const PAGE = fileURLToPath(new URL('./helpers/render-paydays.mjs', import.meta.url));
/**
 * The notes of In and out on the Money in and out page of N9's record (or of one monthly payroll, `kase` 'monthly'), and
 * paydayCaptions' captions of In and out's own paydays there.
 */
function pageOf(words, days, kase = '') {
  const out = JSON.parse(execFileSync(process.execPath, [PAGE, words, String(days), kase], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  assert.ok(!out.error, String(out.error).slice(0, 600));
  const at = out.page.indexOf('class="band fl-io"');
  assert.ok(at >= 0, 'In and out is on the page');
  const section = out.page.slice(at, out.page.indexOf('</section>', at));
  return { notes: [...section.matchAll(/<em class="row-note">([\s\S]*?)<\/em>/g)].map((m) => text(m[1])), captions: out.captions };
}

test('the page: In and out shows a note of its own for every pay stream whose paydays differ, as paydayCaptions words them from In and out\'s paydays and the record\'s accounts', () => {
  for (const words of MODES) {
    for (const days of [30, 90]) {
      const page = pageOf(words, days);
      assert.equal(page.captions.length, 3, words + ', ' + days + ': the three streams differ');
      assert.deepEqual(page.notes.filter((note) => page.captions.includes(note)), page.captions, words + ', ' + days + ': each caption a note under Money in, in their order');
      assert.ok(!page.notes.some((note) => /paydays in each/.test(note)), words + ', ' + days + ': never "paydays in each" beside them');
    }
  }
});

test('the page, N9 through the model: In and out names each account of the split pay, and the second payroll as new pay at 90 days', () => {
  for (const words of MODES) {
    for (const days of [30, 90]) {
      assert.deepEqual(pageOf(words, days).notes.filter((note) => /payday/.test(note)).sort(), N9[days], words + ', ' + days + ' days');
    }
  }
});

test('the page, a payroll paid once a month: "1 payday in each" at 30 days, never "1 paydays", and a payday more at 90', () => {
  for (const words of MODES) {
    const at30 = pageOf(words, 30, 'monthly');
    assert.deepEqual(at30.captions, [], words + ', 30: Oct 20 against Sep 20, no caption of its own');
    const same = at30.notes.filter((note) => /payday/.test(note));
    assert.equal(same.length, 1, words + ', 30: one note');
    assert.match(same[0], / · 1 payday in each$/, words + ', 30');
    // Aug 20, Sep 20 and Oct 20 against Jun 20 and Jul 20
    assert.deepEqual(pageOf(words, 90, 'monthly').notes.filter((note) => /payday/.test(note)), [differ(3, 2, 90)], words + ', 90');
  }
});

/* ------------------------------------------------------------------ a Steady pay row's new pay */

test('a Steady pay row names its new pay apart, all of it in the change, beside the paydays it compares and those in other rows', () => {
  const year = { cents: 0, est: false, paid: 0, months: 12, cash: 0, deposits: 0, payments: 0 };
  const rowOf = (paydays) => ({ kind: 'steady', year, paydays });
  for (const words of MODES) {
    const ctx = { words };
    const [both, only, single, elsewhere, none, young] = call([
      ['inflows', 'whyOf', ctx, rowOf({ now: 6, before: 7, extra: -1, left: -210000, mixed: false, fresh: 3, elsewhere: 0 }), 90],
      // a row that holds new pay only: no count of paydays compared
      ['inflows', 'whyOf', ctx, rowOf({ now: 0, before: 0, extra: 0, left: 0, mixed: false, fresh: 3, elsewhere: 0 }), 90],
      ['inflows', 'whyOf', ctx, rowOf({ now: 2, before: 2, extra: 0, left: 0, mixed: false, fresh: 1, elsewhere: 0 }), 30],
      ['inflows', 'whyOf', ctx, rowOf({ now: 0, before: 0, extra: 0, left: 0, mixed: false, fresh: 2, elsewhere: 1 }), 30],
      // no new pay: as before step 3b
      ['inflows', 'whyOf', ctx, rowOf({ now: 4, before: 3, extra: 1, left: 150000, mixed: false, fresh: 0, elsewhere: 0 }), 30],
      // no window before: its paydays alone
      ['inflows', 'whyOf', ctx, rowOf({ now: 3, before: null, extra: 0, left: 0, mixed: false, fresh: 0 }), 365],
    ]);
    assert.equal(text(both), '6 paydays in these 90 days, 7 in the 90 before; the change leaves the missing one out · 3 paydays of new pay, all in the change', words);
    assert.equal(text(only), '3 paydays of new pay, all in the change', words + ': new pay only');
    assert.equal(text(single), '2 paydays, as in the 30 before · 1 payday of new pay, in the change', words + ': one payday of new pay');
    assert.equal(text(elsewhere), '2 paydays of new pay, all in the change · 1 more in another row', words + ': new pay, and one elsewhere');
    assert.equal(text(none), '4 paydays in these 30 days, 3 in the 30 before; the change leaves the extra one out', words + ': no new pay');
    assert.equal(text(young), '3 paydays', words + ': no window before');
  }
});

/** A payroll 400 days deep and a second payroll begun 40 days ago, both filed to one Steady pay source. */
function dayJob() {
  const s = bankRecord();
  payroll(s, { back: 400 });
  for (const ago of [12, 26, 40]) row(s, addDays(TODAY, -ago), 150000, SECOND);
  refresh(s, NOW);
  const job = makeInlet(s, { name: 'Day job', kind: 'steady' }, NOW, nid());
  for (const raw of [PAYROLL, SECOND]) assert.ok(fileQueueItem(s, { intoKey: merchantKeyOf(txOf(s, raw).mkey) }, job, NOW + MIN), raw + ' filed');
  return { s, job };
}
const whyThrough = (s, job, days, words) => {
  const found = moneyInBySource(s, NOW, days).rows.find((x) => x.id === job);
  const [why] = call([['inflows', 'whyOf', { words }, JSON.parse(JSON.stringify({ ...found, last: null })), days]]);
  return text(why);
};

test('a Steady pay row through the model, 30 days: a second payroll paid in the window before too compares like with like, never as new pay', () => {
  const { s, job } = dayJob();
  for (const words of MODES) {
    const why = whyThrough(s, job, 30, words);
    assert.match(why, /^4 paydays in these 30 days, 3 in the 30 before; the change leaves the extra one out/, words);
    assert.doesNotMatch(why, /new pay/, words);
  }
});

test('a Steady pay row through the model, 90 days: a second payroll begun 40 days ago is its new pay, all in the change', () => {
  const { s, job } = dayJob();
  for (const words of MODES) {
    assert.match(whyThrough(s, job, 90, words), /^6 paydays in these 90 days, 7 in the 90 before; the change leaves the missing one out · 3 paydays of new pay, all in the change/, words);
  }
});

/* ------------------------------------------------------------------ Last deposit */

test('Last deposit is the day of a stream\'s newest linked deposit up to today, a bonus beside the paychecks included: never a paired row, money out, another stream\'s or a later day', () => {
  const tx = (id, day, extra = {}) => ({ id, streamId: 'st_pay', flow: 'in', day, amount: 182000, matchId: null, ...extra });
  const state = { txs: [
    tx('a', '2026-10-30'), tx('b', '2026-11-13'),            // paychecks
    tx('c', '2026-11-14', { amount: 500000 }),               // a bonus the day after payday: the newest deposit
    tx('d', '2026-11-15', { matchId: 'm1' }),                // paired with another row
    tx('e', '2026-11-15', { flow: 'out' }),                  // money out
    tx('f', '2026-11-15', { streamId: 'st_other' }),         // another stream's
    tx('g', '2026-11-20'),                                   // after today
    tx('h', null),                                           // no day
  ] };
  const [newest, before, later, other, none] = call([
    ['sheet-stream', 'lastDepositOf', state, 'st_pay', '2026-11-16'],
    ['sheet-stream', 'lastDepositOf', state, 'st_pay', '2026-11-13'],
    ['sheet-stream', 'lastDepositOf', state, 'st_pay', '2026-11-20'],
    ['sheet-stream', 'lastDepositOf', state, 'st_other', '2026-11-16'],
    ['sheet-stream', 'lastDepositOf', state, 'st_none', '2026-11-16'],
  ]);
  assert.equal(newest, '2026-11-14', 'the bonus, the newest linked deposit');
  assert.equal(before, '2026-11-13', 'the day before the bonus: the paycheck');
  assert.equal(later, '2026-11-20', 'a later deposit, once its day has come');
  assert.equal(other, '2026-11-15', 'each stream its own');
  assert.equal(none, 'null', 'no linked deposit: none (the sheet falls back to the anchor)');
});

/* ------------------------------------------------------------------ a payroll that stopped */

const STREAM_PAGES = fileURLToPath(new URL('./helpers/render-stream.mjs', import.meta.url));
/**
 * What the screens say of the payer paid every two weeks (helpers/render-stream.mjs, today Nov 14): its row in the Book and
 * its facts on the stream sheet, each sentence that says since when its regular deposits stopped (the Book, the Board, Material),
 * the note on it, and the Book's passage on how pay is counted.
 */
function stoppedPages(words, ...flags) {
  const out = JSON.parse(execFileSync(process.execPath, [STREAM_PAGES, 'plain', words, ...flags], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  for (const page of ['book', 'sheet', 'board', 'material']) assert.doesNotMatch(out[page], /^ERROR/, page + ' renders');
  const at = out.book.indexOf('<li data-key="' + out.stream.id + '"');
  assert.ok(at >= 0, 'the stream has a row in the Book');
  const row = out.book.slice(at, out.book.indexOf('</li>', at));
  const facts = text(out.sheet);
  const said = (markup) => text(markup).replace(/ ([;.,])/g, '$1').match(/No (?:regular )?(?:paycheck|deposit|payday|pay) from Quillmere Studios since [^.]*\./g) || [];
  return {
    stream: out.stream,
    row: text(row.slice(0, row.indexOf('</em>'))),
    counted: text(row.slice(row.indexOf('bk-counted">') + 12, row.lastIndexOf('</em>'))),
    facts: facts.slice(facts.indexOf('Last deposit'), facts.indexOf(' Name ')),
    book: said(out.book), board: said(out.board), material: said(out.material),
    notes: out.noteTexts.filter((note) => /Quillmere/.test(note)),
    counting: text(out.book.slice(out.book.indexOf('bk-prose'))),
    all: text(out.book) + ' ' + text(out.board) + ' ' + text(out.material) + ' ' + out.noteTexts.join(' '),
  };
}

test('a payroll that stopped, then paid a last lump (case 49): the line on its stop names its last paycheck, the day the lapse is counted from, and Last deposit beside it the lump, in the Book, on the sheet, on the Board, in Material and in the notes', () => {
  for (const words of MODES) {
    // its last paycheck 25 days ago (Oct 20), over 1.6 periods of 14 days; a last $5,000 worded as it 4 days ago (Nov 10)
    const lump = stoppedPages(words, 'stopped-25', 'lump-4');
    assert.equal(lump.row, 'Quillmere Studios Salary · every 2 weeks · last deposit Tue, Nov 10 · Side Checking', words + ': the Book row, the lump\'s day');
    assert.equal(lump.facts, 'Last deposit Tue, Nov 10 · 4 days ago Deposits seen 11, into Side Checking · no regular deposit since Oct 20', words + ': the sheet, the lump\'s day, no payday expected, and since when');
    assert.equal(lump.counted, words === 'finance' ? 'Cash basis' : 'Counted when it arrives', words + ': the row does not count it as earned day by day, which the line under it denies');
    const line = 'No regular deposit from Quillmere Studios since Oct 20';
    assert.deepEqual(lump.book, [line + (words === 'finance' ? '; it no longer sets the payday or accrues.' : '; it no longer sets the payday or counts as earned.')], words + ': the Book, under its rows');
    // the coach's note is on the Board too
    assert.deepEqual(lump.board, [line + (words === 'finance' ? '; pay is no longer accrued.' : '; pay is no longer counted as earned.'), line + '.'], words + ': the Board');
    assert.deepEqual(lump.material, [line + '.'], words + ': Material');
    assert.deepEqual(lump.notes, [line + '. 25 days on, its pay is no longer counted.'], words + ': the note');
    assert.doesNotMatch(lump.all, /No (?:deposit|paycheck) from/, words + ': no line denies the lump, and all say it as the sheet does');
    // with no lump the two days are one: the same lines, and the last deposit is the last paycheck
    const plain = stoppedPages(words, 'stopped-25');
    assert.equal(plain.row, 'Quillmere Studios Salary · every 2 weeks · last deposit Tue, Oct 20 · Side Checking', words + ': no lump, the Book row');
    assert.equal(plain.facts, 'Last deposit Tue, Oct 20 · 25 days ago Deposits seen 10, into Side Checking · no regular deposit since Oct 20', words + ': no lump, the sheet expects no payday either, and says since when');
    // 21 days after its last paycheck its payday is late, not stopped: still expected, still counted day by day
    const late = stoppedPages(words, 'stopped-21');
    assert.match(late.facts, /^Last deposit Sat, Oct 24 · 21 days ago Next expected Sat, Nov 7 · not on the bank’s record yet Deposits seen 10,/, words + ': late, its payday awaited');
    assert.match(late.counted, words === 'finance' ? /^Accrued daily, / : /^Counted as earned day by day, /, words + ': late, counted day by day');
    assert.deepEqual(late.book, [], words + ': late, no line on a stop');
    assert.deepEqual([plain.book, plain.board, plain.material, plain.notes], [lump.book, lump.board, lump.material, lump.notes], words + ': no lump, the same lines');
    // no other pay, the rent due: the Book also says so where it would mark the charges before payday
    const sole = stoppedPages(words, 'stopped-25', 'lump-4', 'sole');
    assert.match(sole.all, /No payday is expected, so nothing is marked as falling before it\. No regular deposit from Quillmere Studios since Oct 20\./, words + ': the only pay, above the charges');
    assert.deepEqual(sole.book, [line + '.', ...lump.book], words + ': the only pay, above the charges and under its row');
    // counted when it arrives: only its payday ends
    const arrival = stoppedPages(words, 'stopped-25', 'lump-4', 'arrival');
    assert.deepEqual(arrival.book, [line + '; it no longer sets the payday.'], words + ': counted on arrival, the Book');
    assert.deepEqual(arrival.board, [line + '; its payday is no longer expected.', line + '.'], words + ': counted on arrival, the Board');
    assert.deepEqual(arrival.notes, [line + '. 25 days on, its payday is no longer expected.'], words + ': counted on arrival, the note');
  }
});

test('N8\'s own record: once the stopped stream is no longer active, its row and its sheet say since when it has no regular deposit beside a later lump, and "not seen lately" only when nothing came after its last paycheck', () => {
  for (const words of MODES) {
    // its last paycheck 60 days ago (Sep 15), the lump 10 days ago (Nov 4)
    const lump = stoppedPages(words, 'stopped-60', 'lump-10');
    assert.equal(lump.stream.active, false, words + ': no longer active');
    assert.equal(lump.row, 'Quillmere Studios Salary · every 2 weeks · last deposit Wed, Nov 4 · Side Checking · no regular deposit since Sep 15', words + ': the Book row');
    assert.equal(lump.facts, 'Last deposit Wed, Nov 4 · 10 days ago Deposits seen 11, into Side Checking · no regular deposit since Sep 15', words + ': the sheet');
    assert.deepEqual([lump.book, lump.board, lump.material, lump.notes], [[], [], [], []], words + ': its lapse is no longer news');
    const plain = stoppedPages(words, 'stopped-60');
    assert.equal(plain.row, 'Quillmere Studios Salary · every 2 weeks · last deposit Tue, Sep 15 · Side Checking · not seen lately', words + ': no lump, the Book row');
    assert.equal(plain.facts, 'Last deposit Tue, Sep 15 · 60 days ago Deposits seen 10, into Side Checking · not seen lately', words + ': no lump, the sheet');
  }
  const stopped = { active: false, anchor: '2026-04-01' };
  const [far, near, same, none, lost] = call([
    ['sheet-stream', 'stoppedWords', stopped, '2026-11-04', '2026-11-14'],
    ['sheet-stream', 'stoppedWords', { ...stopped, anchor: '2026-05-18' }, '2026-11-04', '2026-11-14'],
    ['sheet-stream', 'stoppedWords', stopped, '2026-04-01', '2026-11-14'],
    ['sheet-stream', 'stoppedWords', stopped, null, '2026-11-14'],
    ['sheet-stream', 'stoppedWords', { active: false, anchor: null }, '2026-11-04', '2026-11-14'],
  ]);
  assert.equal(far, 'no regular deposit since Apr\u00a01,\u00a02026', 'over 180 days back: with its year, the date on one line');
  assert.equal(near, 'no regular deposit since May\u00a018', '180 days back');
  assert.deepEqual([same, none, lost], ['not seen lately', 'not seen lately', 'not seen lately'], 'nothing after its last paycheck, no deposit linked, no anchor');
});

test('a payer the owner filed as not salary (to a source paid by the job) that skips its payments: no screen says it stopped, and nothing else on the screens calls it pay', () => {
  for (const words of MODES) {
    // the same payer, 25 days after its last payment (over 1.6 periods), filed and not
    const filed = stoppedPages(words, 'stopped-25', 'filed');
    assert.deepEqual([filed.book, filed.board, filed.material, filed.notes], [[], [], [], []], words + ': filed, no line on any screen, nor a note');
    assert.doesNotMatch(filed.all, /No (?:regular )?(?:deposit|paycheck) from/, words + ': filed, no other wording of it');
    assert.equal(filed.row, 'Quillmere Studios Other income · every 2 weeks · last deposit Tue, Oct 20 · Side Checking', words + ': its row in the Book');
    assert.doesNotMatch(filed.facts, /no regular deposit since|not seen lately/, words + ': nor its sheet');
    // the only payer: the Book does not name it above the charges either
    const sole = stoppedPages(words, 'stopped-25', 'filed', 'sole');
    assert.doesNotMatch(sole.all, /No (?:regular )?(?:deposit|paycheck) from/, words + ': the only payer, filed');
    assert.equal(stoppedPages(words, 'stopped-25').book.length, 1, words + ': not filed, the line is there');
  }
});

test('the Board gives the pay earned the earliest of its payers\' last paychecks, the day the Book gives, not the biggest payer\'s', () => {
  const page = (words, ...flags) => JSON.parse(execFileSync(process.execPath, [STREAM_PAGES, 'plain', words, ...flags], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  for (const words of MODES) {
    const earned = words === 'finance' ? 'accrued income since ' : 'pay earned since ';
    // $1,820 paid on Nov 13 and $900 paid on Nov 6, both every two weeks: the sum runs from Nov 6
    const apart = page(words, 'apart');
    assert.match(text(apart.board), new RegExp(earned + 'Nov 6 '), words + ': the Board, the earliest day');
    assert.match(text(apart.book), /the earliest on Fri, Nov 6\b/, words + ': the Book, the same day');
    const same = page(words);
    assert.match(text(same.board), new RegExp(earned + 'Nov 13 '), words + ': both paid the same day');
    const one = page(words, 'sole');
    assert.match(text(one.board), new RegExp(earned + 'Nov 13 '), words + ': one payer');
  }
});

test('the facts of a sheet: a number and its unit, and a date, stay on one line (no-break spaces); the words around them wrap', () => {
  const page = (...flags) => JSON.parse(execFileSync(process.execPath, [STREAM_PAGES, 'plain', 'chess', ...flags], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  const factsOf = (markup) => { const at = markup.indexOf('bks-facts'); assert.ok(at > 0, 'a list of facts'); return markup.slice(at, markup.indexOf('</ul>', at)).replace(/<[^>]+>/g, '|'); };
  const plain = page();
  assert.match(factsOf(plain.sheet), /\|Fri,\u00a0Nov\u00a013 · yesterday\|/, 'the last deposit');
  assert.match(factsOf(plain.sheet), /\|Fri,\u00a0Nov\u00a027 · in\u00a013\u00a0days\|/, 'the next expected');
  assert.match(factsOf(plain.entry), /\|Tue,\u00a0Dec\u00a01 · in\u00a017\u00a0days\|/, 'an entry of the Book: its next charge');
  assert.match(factsOf(plain.entry), /\|\$17,400\.00 \|\$47\.64\u00a0a\u00a0day\|/, 'its cost a day, apart from its cost a year');
  assert.match(factsOf(plain.entry), /\|2, the last on Nov\u00a01,\u00a02026\|/, 'its charges');
  const stopped = page('stopped-25');
  assert.match(factsOf(stopped.sheet), /\|Tue,\u00a0Oct\u00a020 · 25\u00a0days\u00a0ago\|/, 'days ago');
  assert.match(factsOf(stopped.sheet), / · no regular deposit since Oct\u00a020\|/, 'a stop: its words wrap, its day does not');
  assert.match(factsOf(page('filed').source), /\|1\u00a0payer, app or deposit\|/, 'a source: what is filed to it');
  for (const screen of ['board', 'book', 'material']) assert.match(stopped[screen], /No regular deposit from Quillmere Studios since Oct\u00a020[;.]/, screen + ': the day of the line on its stop');
  // no unit is left on a breaking space in any of them
  for (const markup of [plain.sheet, plain.entry, stopped.sheet]) assert.doesNotMatch(factsOf(markup), /\d (?:days?|a day|payments?)\b|\bin \d|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d/);
});

test('the facts of a sheet: a long value, such as a stopped stream\'s "no regular deposit since", wraps beside its label, which never breaks letter by letter', () => {
  const css = readFileSync(new URL('../css/views/book.css', import.meta.url), 'utf8');
  const rule = (sel) => { const at = css.indexOf('\n' + sel + ' {'); return at < 0 ? '' : css.slice(at, css.indexOf('}', at)); };
  // the page breaks long unbroken text anywhere (base.css): without these the value takes the row and the label's width falls to 0
  assert.match(rule('.bks-facts .row'), /grid-template-columns: minmax\(min-content, 1fr\) auto;/, 'the label keeps at least its longest word');
  assert.match(rule('.bks-facts .row-label'), /min-width: 6\.4em; overflow-wrap: normal;/, '"Deposits seen" and "Next expected" (6.2 and 6.35em) stay on one line');
  assert.match(rule('.bks-facts .row-value:not(.fig)'), /overflow-wrap: anywhere;/, 'an account named without a space still wraps');
});

test('the Book\'s passage on pay counted as it is earned counts from each payer\'s last paycheck, never "last deposit", which its rows name beside a bonus', () => {
  for (const words of MODES) {
    // two payrolls paid on Fri, Nov 13, and a bonus of one of them on Sat, Nov 14
    const page = stoppedPages(words, 'bonus');
    assert.match(page.row, /last deposit Sat, Nov 14/, words + ': the row, the bonus');
    assert.match(page.counting, words === 'finance' ? / is accrued income since each one’s last paycheck, the earliest on Fri, Nov 13, not yet received;/
      : / has been earned since each one’s last paycheck, the earliest on Fri, Nov 13, and not yet received;/, words + ': the passage, the paychecks');
    assert.doesNotMatch(page.counting, /each one’s last deposit|,,/, words);
    // one payroll: its day, as before
    assert.match(stoppedPages(words, 'bonus', 'alone').counting, words === 'finance' ? / is accrued income since Fri, Nov 13, not yet received;/ : / has been earned since Fri, Nov 13 and not yet received;/, words + ': one payroll');
  }
});
