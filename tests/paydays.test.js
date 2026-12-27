/**
 * Paydays and pay (PAYDAYS.md (b) to (e) and PAYDAYS-3B.md; ARCHITECTURE 3.11 and 6). First the pay set of PAYDAYS (b):
 * which streams are pay (the app's say by half, the payer's, and a catch-all key's own deposits by a majority of at
 * least two), a Steady pay source's own paydays, Windfalls' change, All earned as In and out less Windfalls, the window
 * before beyond the queue, and a sharing round that refreshes an earlier copy only when its pay changes. Then step 3b's
 * payday rule (PAYDAYS-3B.md: one payday a pay period, read per stream from the deposits since the shared floor, by
 * detection, the ledger's clock, In and out and the Steady pay rows alike): the parked tests of its section 9, the new
 * ones (N1 to N10, N12), payrolls read through the app on every day of a real calendar year, and what its wiring adds
 * (detection from the shared floor, the readings kept, the ledger outside the rule's reach). Every payer, name and
 * figure here is invented.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { addDays, diffDays, gameDay } from '../js/model/dates.js';
import { defaultState, makeAccount, makeTx } from '../js/model/schema.js';
import { inAndOut, isNewPay } from '../js/model/flows.js';
import { makeLedger } from '../js/model/ledger.js';
import { exportGlance } from '../js/model/glance.js';
import { merchantKeyOf } from '../js/model/corrections.js';
import { floorOf, notPayKeys, seedFlows } from '../js/model/flowsection.js';
import {
  LEAVE, WINDFALL, depositQueue, editInlet, fileDeposit, fileQueueItem, makeInlet, moneyInBySource, payEnded, suggestions, acceptOffer,
} from '../js/model/inlets.js';
import { MIN, NOW, PAYROLL, TODAY, at, bankRecord, deviceOf, item, memory, refresh, reportIn, row, settle } from './helpers/inlets-fixture.mjs';

let ids = 0;
const nid = () => 'n' + (0x2000000000000 + (ids += 1)).toString(16).slice(-13);
const clone = (x) => JSON.parse(JSON.stringify(x));
const CASHOUT = 'VENMO CASHOUT PPD ID: 5264681992';
const PAYOUTS = 'FERNWAY CARD SERVICES PPD ID: 8812';
const BENEFITS = 'NYS DOL UI DD BENEFITS';
const txOf = (s, raw, day, account) => s.txs.find((tx) => tx.raw === raw && (!day || tx.day === day) && (!account || tx.accountId === account));
const payNames = (s, t = NOW) => makeLedger(s, t).payStreams().map((one) => one.name + '|' + one.accountId).sort();
const isPay = (s, tx, t = NOW) => makeLedger(s, t).payStreams().some((one) => one.id === tx.streamId);
const update = (d, fn, label = 'money in') => d.update((s) => fn(s), { undo: label });

/** A payroll of $2,100 every 14 days, the latest `latest` days ago, back `back` days. */
function payroll(s, { latest = 6, back = 300, cents = 210000, raw = PAYROLL, account } = {}) {
  for (let d = addDays(TODAY, -latest); d >= addDays(TODAY, -back); d = addDays(d, -14)) row(s, d, cents, raw, account ? { account } : {});
}

/** A weekly cash-out of $300 (a catch-all key), the latest yesterday. */
function cashouts(s, { back = 250, cents = 30000, account } = {}) {
  for (let d = addDays(TODAY, -1); d >= addDays(TODAY, -back); d = addDays(d, -7)) row(s, d, cents, CASHOUT, account ? { account } : {});
}

/** The queue's one-deposit items of a raw wording, newest first. */
const onesOf = (s, raw) => depositQueue(s, NOW).items.filter((x) => x.kind === 'one' && txOf(s, raw) && s.txs.find((tx) => tx.id === x.txId).raw === raw)
  .sort((a, b) => (a.last < b.last ? 1 : -1));

/* ------------------------------------------------------------------ which streams are pay (PAYDAYS (b)) */

test('pay (b): a catch-all key\'s own deposits end its pay at the second of most filed away, and Undo puts it back; one filing never does', () => {
  const s = bankRecord();
  payroll(s);
  cashouts(s);
  refresh(s, NOW);
  const d = deviceOf(s, () => NOW);
  const cash = () => txOf(d.state, CASHOUT);
  assert.ok(isPay(d.state, cash()), 'the cash-out is read as pay');
  const job = nid();
  update(d, (st) => makeInlet(st, { name: 'Coaching', kind: 'job' }, NOW, job));
  const [first, second] = onesOf(d.state, CASHOUT);
  update(d, (st) => fileQueueItem(st, first, job, NOW + MIN));
  assert.ok(isPay(d.state, cash()), 'one filed away: still pay');
  const before = clone(makeLedger(d.state, NOW).payStreams());
  update(d, (st) => fileQueueItem(st, second, job, NOW + 2 * MIN));
  assert.ok(!isPay(d.state, cash()), 'two agreeing: no pay');
  assert.ok(notPayKeys(d.state).has(merchantKeyOf(cash().mkey) + '|acc_chk'), 'the stream\'s key and account');
  assert.ok(payEnded(before, d.state, NOW).includes(before.find((x) => x.id === cash().streamId).name), 'the toast names it');
  assert.ok(d.undo(), 'Undo');
  assert.ok(isPay(d.state, cash()), 'Undo restores its pay');
});

test('pay (b): filings split over two By the job sources end it; two to Steady pay keep it; Leave it never counts; a filing to Windfalls counts as away', () => {
  const make = () => { const s = bankRecord(); payroll(s); cashouts(s); refresh(s, NOW); return s; };
  {
    const s = make();
    const a = makeInlet(s, { name: 'Coaching', kind: 'job' }, NOW, nid());
    const b = makeInlet(s, { name: 'Coaching', kind: 'job' }, NOW, nid());
    const [one, two] = onesOf(s, CASHOUT);
    assert.ok(fileQueueItem(s, one, a, NOW + MIN));
    assert.ok(fileQueueItem(s, two, b, NOW + 2 * MIN));
    assert.ok(!isPay(s, txOf(s, CASHOUT)), 'split over two By the job sources: no pay');
  }
  {
    const s = make();
    const a = makeInlet(s, { name: 'Day job', kind: 'steady' }, NOW, nid());
    const [one, two, three] = onesOf(s, CASHOUT);
    assert.ok(fileQueueItem(s, one, a, NOW + MIN));
    assert.ok(fileQueueItem(s, two, a, NOW + 2 * MIN));
    assert.ok(isPay(s, txOf(s, CASHOUT)), 'two to Steady pay: pay');
    assert.ok(fileQueueItem(s, three, WINDFALL, NOW + 3 * MIN));
    assert.ok(isPay(s, txOf(s, CASHOUT)), '1 away of 3: pay');
  }
  {
    const s = make();
    const a = makeInlet(s, { name: 'Coaching', kind: 'job' }, NOW, nid());
    const list = onesOf(s, CASHOUT);
    assert.ok(fileQueueItem(s, list[0], a, NOW + MIN));
    for (let k = 1; k < 6; k++) assert.ok(fileQueueItem(s, list[k], LEAVE, NOW + (k + 1) * MIN));
    assert.ok(isPay(s, txOf(s, CASHOUT)), 'one away and five left: still pay');
    assert.ok(fileQueueItem(s, list[6], WINDFALL, NOW + 9 * MIN));
    assert.ok(!isPay(s, txOf(s, CASHOUT)), 'a second away (to Windfalls): no pay');
  }
});

test('pay (b): a payer filed to Steady pay holds its stream whatever its own deposits say; another account\'s stream on the same key keeps its pay; an accrue lock wins', () => {
  {
    const s = bankRecord();
    payroll(s);
    cashouts(s);
    refresh(s, NOW);
    const steady = makeInlet(s, { name: 'Day job', kind: 'steady' }, NOW, nid());
    const job = makeInlet(s, { name: 'Coaching', kind: 'job' }, NOW, nid());
    assert.ok(fileDeposit(s, txOf(s, CASHOUT).id, steady, 'all', NOW + MIN), 'All from this payer to Steady pay');
    const three = s.txs.filter((tx) => tx.raw === CASHOUT).sort((a, b) => (a.day < b.day ? 1 : -1)).slice(0, 3);
    three.forEach((tx, k) => assert.ok(fileDeposit(s, tx.id, job, 'one', NOW + (2 + k) * MIN)));
    assert.ok(isPay(s, txOf(s, CASHOUT)), 'the payer\'s say wins: 3 filed away, still pay');
  }
  {
    const s = bankRecord();
    payroll(s);
    cashouts(s);
    cashouts(s, { account: 'acc_sav', cents: 25000 });
    refresh(s, NOW);
    const checking = txOf(s, CASHOUT, null, 'acc_chk');
    const savings = txOf(s, CASHOUT, null, 'acc_sav');
    assert.notEqual(checking.streamId, savings.streamId, 'two streams, one an account');
    assert.ok(isPay(s, checking) && isPay(s, savings));
    const job = makeInlet(s, { name: 'Coaching', kind: 'job' }, NOW, nid());
    const two = s.txs.filter((tx) => tx.raw === CASHOUT && tx.accountId === 'acc_chk').sort((a, b) => (a.day < b.day ? 1 : -1)).slice(0, 2);
    two.forEach((tx, k) => assert.ok(fileDeposit(s, tx.id, job, 'one', NOW + (1 + k) * MIN)));
    assert.ok(!isPay(s, checking), 'checking\'s cash-outs filed away: no pay');
    assert.ok(isPay(s, savings), 'savings\' stream on the same key: still pay');
  }
  {
    const s = bankRecord();
    payroll(s);
    cashouts(s);
    refresh(s, NOW);
    const stream = s.streams.find((one) => one.id === txOf(s, CASHOUT).streamId);
    stream.locks = [...(stream.locks || []), 'accrue'];
    stream.accrue = true;
    const job = makeInlet(s, { name: 'Coaching', kind: 'job' }, NOW, nid());
    const [one, two] = onesOf(s, CASHOUT);
    assert.ok(fileQueueItem(s, one, job, NOW + MIN));
    assert.ok(fileQueueItem(s, two, job, NOW + 2 * MIN));
    assert.ok(isPay(s, txOf(s, CASHOUT)), 'accrual locked on by hand: still pay');
  }
});

test('pay (b): own filings on a named payer\'s key never end its pay: a bonus and a correction of an unfiled payroll filed away', () => {
  const s = bankRecord();
  payroll(s);
  // the correction older than the newest 13 deposits: two odd ones among them end the stream on f414276's detection, which
  // step 3 keeps (P9, STEP-3B.md)
  row(s, addDays(TODAY, -10), 500000, PAYROLL);
  row(s, addDays(TODAY, -205), 15000, PAYROLL);
  refresh(s, NOW);
  assert.ok(isPay(s, txOf(s, PAYROLL)), 'pay before any filing');
  const prize = makeInlet(s, { name: 'Bonus', kind: 'oneoff' }, NOW, nid());
  assert.ok(fileDeposit(s, txOf(s, PAYROLL, addDays(TODAY, -10)).id, prize, 'one', NOW + MIN));
  assert.ok(fileDeposit(s, txOf(s, PAYROLL, addDays(TODAY, -205)).id, WINDFALL, 'one', NOW + 2 * MIN));
  assert.ok(isPay(s, txOf(s, PAYROLL)), 'still pay');
  assert.equal(notPayKeys(s).size, 0, 'nothing is no pay');
});

test('pay (b): the reporting app\'s say needs at least half of the payer\'s deposits paired: one payroll deposit paired by chance keeps the payroll pay', () => {
  const s = bankRecord();
  payroll(s, { back: 170 });
  refresh(s, NOW);
  // the app reports one payment of the payroll's very cents on a payday: matching pairs that deposit with it
  const day = addDays(TODAY, -20);
  reportIn(s, [item('one-1', 'p-lark', 210000, day)], NOW);
  refresh(s, NOW);
  const pairs = Object.values(s.income.pairs || {});
  assert.ok(pairs.includes(txOf(s, PAYROLL, day).id), 'one payroll deposit is paired with the app');
  const app = suggestions(s, NOW).shown.find((one) => one.key[0] === 'r');
  assert.ok(app, 'the app is suggested');
  assert.ok(acceptOffer(s, app, NOW + MIN, nid()), 'the app filed to By the job');
  assert.ok(isPay(s, txOf(s, PAYROLL), NOW + 2 * MIN), '1 of 13 paired: the payroll is still pay');
});

test('pay (b): two devices of different depth agree, reading the deposits on or after the shared floor', async () => {
  const make = (back) => { const s = bankRecord(); payroll(s, { back }); cashouts(s, { back }); refresh(s, NOW); return s; };
  const a = deviceOf(make(300), () => NOW);
  const b = deviceOf(make(100), () => NOW + MIN);
  const repo = memory();
  await settle([a, b], repo);
  const job = nid();
  update(a, (st) => makeInlet(st, { name: 'Coaching', kind: 'job' }, NOW + 2 * MIN, job));
  // one deposit before the shared floor (B's first day), filed from its sheet on A: it is no say
  const old = a.state.txs.filter((tx) => tx.raw === CASHOUT && tx.day < addDays(TODAY, -100)).sort((x, y) => (x.day < y.day ? 1 : -1))[0];
  update(a, (st) => fileDeposit(st, old.id, job, 'one', NOW + 3 * MIN));
  const recent = a.state.txs.filter((tx) => tx.raw === CASHOUT).sort((x, y) => (x.day < y.day ? 1 : -1));
  update(a, (st) => fileDeposit(st, recent[0].id, job, 'one', NOW + 4 * MIN));
  await settle([a, b], repo);
  assert.deepEqual(payNames(a.state), payNames(b.state), 'one before the floor and one after: the same pay on both');
  assert.ok(payNames(a.state).some((x) => /Venmo/i.test(x)), 'still pay: one say since the floor');
  update(a, (st) => fileDeposit(st, recent[1].id, job, 'one', NOW + 5 * MIN));
  await settle([a, b], repo);
  assert.deepEqual(payNames(a.state, NOW + 10 * MIN), payNames(b.state, NOW + 10 * MIN), 'two since the floor: the same pay on both');
  assert.ok(!payNames(b.state, NOW + 10 * MIN).some((x) => /Venmo/i.test(x)), 'no pay on either');
});

/* ------------------------------------------------------------------ the section (PAYDAYS (d), (e)) */

test('the section: Windfalls compares the paydays of benefits a built-in rule files there; All earned is In and out less Windfalls\' change', () => {
  const s = bankRecord();
  payroll(s);
  for (let d = addDays(TODAY, -2); d >= addDays(TODAY, -300); d = addDays(d, -14)) row(s, d, 45000, BENEFITS);
  refresh(s, NOW);
  const ben = txOf(s, BENEFITS);
  assert.ok(isPay(s, ben), 'detection reads the benefits as pay');
  assert.equal(ben.ruleId, 'builtin:benefits', 'a built-in rule files them to Windfalls');
  for (const days of [30, 90]) {
    const io = inAndOut(s, NOW, days);
    const sec = moneyInBySource(s, NOW, days);
    const one = io.paydays.streams.find((x) => x.id === ben.streamId);
    const money = sec.windfalls.cents - sec.windfalls.before;
    assert.equal(sec.windfalls.change, money - one.left, days + ': Windfalls\' change leaves out its paydays\' difference');
    if (days === 30) assert.deepEqual([one.now, one.before, sec.windfalls.change], [2, 3, 0], '30 days: 2 benefits against 3, Windfalls ±$0');
    assert.equal(sec.earned.change, io.in.change - sec.windfalls.change, days + ': All earned = In and out - Windfalls');
  }
});

test('the section: beyond the queue (365 days), a source holding only deposits filed one at a time reads "—", one holding others too compares those and says so; 30 and 90 days compare deposit for deposit', () => {
  // 2.5 years of a payroll and a cash-out every 14 days on a fixed cycle (the same $6,240 each year), the queue's
  // cash-outs filed to Clients (By the job) one tap each, the payroll to Day job (round 7 review's record)
  const START = at(2024, 5, 1, 9);
  const s = defaultState(START);
  s.meta.origin = 'bank';
  s.accounts.push(makeAccount({ id: 'acc_chk', source: 'bank', type: 'checking', name: 'Everyday', balance: 500000, asOf: NOW, basis: 'bank', ext: { src: 'simplefin', id: 'ext-chk-1', conn: 'c1' } }));
  let seq = 0;
  const put = (day, cents, raw) => { seq += 1; s.txs.push(makeTx({ id: 'tx_y' + seq, source: 'bank', accountId: 'acc_chk', day, postedDay: day, amount: cents, flow: 'in', raw, fp: 'acc_chk|' + day + '|' + cents + '|' + raw.toLowerCase() + '|0', ext: { id: 'ext-y' + seq }, loggedAt: START })); };
  const cycle = [18000, 30000, 24000, 21000, 27000, 19500, 28500];
  let k = 0;
  for (let d = addDays(gameDay(START, 4), 3); d <= TODAY; d = addDays(d, 14)) put(d, 245000, PAYROLL);
  for (let d = addDays(gameDay(START, 4), 6); d <= TODAY; d = addDays(d, 14)) put(d, cycle[k++ % cycle.length], 'VENMO CASHOUT');
  refresh(s, NOW);
  seedFlows(s, NOW);
  const pay = makeInlet(s, { name: 'Day job', kind: 'steady' }, NOW, nid());
  const clients = makeInlet(s, { name: 'Clients', kind: 'job' }, NOW, nid());
  for (let taps = 0; taps < 100; taps++) { const it = depositQueue(s, NOW).items[0]; if (!it) break; assert.ok(fileQueueItem(s, it, it.kind === 'payer' ? pay : clients, NOW)); }
  // the same record with a Zelle client of $200 every 28 days, filed to Clients with its payer
  const t = clone(s);
  const ZELLE = 'Zelle payment from TAMSIN OKORO 55120';
  for (let d = addDays(gameDay(START, 4), 9); d <= TODAY; d = addDays(d, 28)) { seq += 1; t.txs.push(makeTx({ id: 'tx_z' + seq, source: 'bank', accountId: 'acc_chk', day: d, postedDay: d, amount: 20000, flow: 'in', raw: ZELLE, fp: 'acc_chk|' + d + '|20000|' + ZELLE.toLowerCase() + '|0', ext: { id: 'ext-z' + seq }, loggedAt: START })); }
  refresh(t, NOW);
  assert.ok(fileDeposit(t, txOf(t, ZELLE).id, clients, 'all', NOW + MIN), 'the Zelle client with its payer');
  {
    const sec = moneyInBySource(t, NOW, 365);
    const r = sec.rows.find((x) => x.id === clients);
    const w = sec.window;
    const zelle = (from, to) => t.txs.filter((tx) => tx.raw === ZELLE && tx.day >= from && tx.day <= to).reduce((n, tx) => n + tx.amount, 0);
    assert.equal(r.oneAtATime, false, '365 days: compared');
    assert.equal(r.change, zelle(w.from, w.to) - zelle(w.prevFrom, w.prevTo), '365 days: the Zelle client, year against year');
    assert.ok(r.leftOneAtATime > 0, '365 days: the cash-outs filed one at a time are left out, and counted');
    for (const days of [30, 90]) assert.equal(moneyInBySource(t, NOW, days).rows.find((x) => x.id === clients).leftOneAtATime, 0, days + ': nothing left out');
  }
  assert.ok(!makeLedger(s, NOW).payStreams().some((x) => /venmo/i.test(x.name)), 'the cash-out filed away one at a time is no pay');
  const year = moneyInBySource(s, NOW, 365);
  const row365 = year.rows.find((r) => r.id === clients);
  assert.ok(row365.cents > 0, 'its money in the year');
  assert.equal(row365.change, null, '365 days: no change');
  assert.equal(row365.oneAtATime, true, '365 days: filed one at a time');
  assert.equal(year.rows.find((r) => r.id === pay).change, 0, '365 days: Day job, filed by its payer, compares');
  assert.equal(year.earned.change, inAndOut(s, NOW, 365).in.change - year.windfalls.change, '365 days: All earned keeps its change');
  assert.equal(inAndOut(s, NOW, 365).in.change, 0, '365 days: In and out, the cash-out\'s years alike');
  for (const days of [30, 90]) {
    const sec = moneyInBySource(s, NOW, days);
    const r = sec.rows.find((x) => x.id === clients);
    assert.equal(r.oneAtATime, false, days + ': compared');
    assert.equal(r.leftOneAtATime, 0, days + ': nothing left out');
    assert.equal(r.change, r.cents - r.before, days + ': deposit for deposit');
  }
});

/* ------------------------------------------------------------------ a sharing round (F6) */

test('a sharing round refreshes an earlier copy only when what arrived changes its pay: not for a deposit\'s filing, Leave it, a name or a goal; yes for a payer filed to By the job or a source\'s kind', async () => {
  // a mark detection would rewrite (a detected stream's confidence), set in the copy Undo keeps: still there after the
  // round means no run of detection there
  const round = async (act, extra) => {
    const make = () => { const s = bankRecord(); payroll(s); cashouts(s); if (extra) extra(s); refresh(s, NOW); return s; };
    const a = deviceOf(make(), () => NOW);
    const b = deviceOf(make(), () => NOW + MIN);
    const repo = memory();
    await settle([a, b], repo);
    const shared = nid();
    update(b, (st) => makeInlet(st, { name: 'Coaching', kind: 'job' }, NOW + 2 * MIN, shared));
    await settle([a, b], repo);
    for (const stream of a.state.streams) stream.confidence = 0.01;
    update(a, (st) => { st.settings.rolloverHour = st.settings.rolloverHour; }, 'a copy');
    for (const stream of a.state.streams) stream.confidence = 0.02;
    update(b, (st) => assert.ok(act(st, shared)));
    await b.round(repo);
    await a.round(repo);
    assert.deepEqual(notPayKeys(a.state), notPayKeys(b.state), 'the filing arrived');
    assert.ok(a.undo(), 'back to the copy');
    return a.state.streams.some((stream) => stream.confidence === 0.01);
  };
  const one = (st) => onesOf(st, CASHOUT)[0];
  assert.equal(await round((st, id) => fileQueueItem(st, one(st), id, NOW + 3 * MIN)), true, 'a deposit filed on its own (no pay changes): no run');
  assert.equal(await round((st) => fileQueueItem(st, one(st), LEAVE, NOW + 3 * MIN)), true, 'Leave it: no run');
  assert.equal(await round((st, id) => editInlet(st, id, { name: 'Sitters' }, NOW + 3 * MIN)), true, 'a name: no run');
  assert.equal(await round((st, id) => editInlet(st, id, { goal: { per: 'month', cents: 50000 } }, NOW + 3 * MIN)), true, 'a goal: no run');
  assert.equal(await round((st, id) => fileQueueItem(st, { intoKey: merchantKeyOf(txOf(st, PAYROLL).mkey) }, id, NOW + 3 * MIN)), false, 'the payroll filed to By the job: a run');
  assert.equal(await round((st, id) => {
    assert.ok(fileQueueItem(st, { intoKey: merchantKeyOf(txOf(st, PAYROLL).mkey) }, makeInlet(st, { name: 'Day job', kind: 'steady' }, NOW + 3 * MIN, nid()), NOW + 4 * MIN));
    return true;
  }), true, 'the payroll filed to Steady pay changes no pay: no run');
  assert.equal(await round((st, id) => {
    const [x, y] = onesOf(st, CASHOUT);
    return fileQueueItem(st, x, id, NOW + 3 * MIN) && fileQueueItem(st, y, id, NOW + 4 * MIN);
  }), false, 'two cash-outs filed away end its pay: a run');
  // round 11: a Zelle sender with no cadence (never pay) filed to By the job adds its key, and changes no pay: no run
  const WREN = 'Zelle payment from WREN ATTLEE 66120';
  assert.equal(await round((st, id) => {
    const sender = depositQueue(st, NOW).items.find((x) => x.kind === 'payer' && st.txs.find((tx) => tx.id === x.txId).raw === WREN);
    return !!sender && fileQueueItem(st, sender, id, NOW + 3 * MIN);
  }, (s) => { for (const [ago, cents] of [[3, 12000], [11, 4500], [30, 30000], [52, 8000], [90, 15000]]) row(s, addDays(TODAY, -ago), cents, WREN); }), true, 'a sender who was never pay filed to By the job: no run');
});

/* ------------------------------------------------------------------ round 10: Windfalls beyond the queue */


test('round 10: beyond the queue (365 days), Windfalls leaves out the deposits filed to it one at a time, in both windows, so All earned reads no drop for money that came in both years (round 11: "—")', () => {
  // the round-7 review's year record (2.5 years, a payroll, a $180 to $300 cash-out every 14 days, $6,240 each year), every
  // queued cash-out tapped to Windfalls with the queue's chip, the payroll to Day job
  const START = at(2024, 5, 1, 9);
  const s = defaultState(START);
  s.meta.origin = 'bank';
  s.accounts.push(makeAccount({ id: 'acc_chk', source: 'bank', type: 'checking', name: 'Everyday', balance: 500000, asOf: NOW, basis: 'bank', ext: { src: 'simplefin', id: 'ext-chk-1', conn: 'c1' } }));
  let seq = 0;
  const put = (day, cents, raw) => { seq += 1; s.txs.push(makeTx({ id: 'tx_w' + seq, source: 'bank', accountId: 'acc_chk', day, postedDay: day, amount: cents, flow: 'in', raw, fp: 'acc_chk|' + day + '|' + cents + '|' + raw.toLowerCase() + '|0', ext: { id: 'ext-w' + seq }, loggedAt: START })); };
  const cycle = [18000, 30000, 24000, 21000, 27000, 19500, 28500];
  let k = 0;
  for (let d = addDays(gameDay(START, 4), 3); d <= TODAY; d = addDays(d, 14)) put(d, 245000, PAYROLL);
  for (let d = addDays(gameDay(START, 4), 6); d <= TODAY; d = addDays(d, 14)) put(d, cycle[k++ % cycle.length], 'VENMO CASHOUT');
  refresh(s, NOW);
  seedFlows(s, NOW);
  const pay = makeInlet(s, { name: 'Day job', kind: 'steady' }, NOW, nid());
  let taps = 0;
  for (; taps < 100; taps++) { const it = depositQueue(s, NOW).items[0]; if (!it) break; assert.ok(fileQueueItem(s, it, it.kind === 'payer' ? pay : WINDFALL, NOW)); }
  assert.ok(taps > 20, 'the queue\'s cash-outs, one tap each');
  const io = inAndOut(s, NOW, 365);
  const year = moneyInBySource(s, NOW, 365, { io });
  assert.equal(io.in.change, 0, '365 days: In and out, the years alike');
  assert.ok(year.windfalls.cents > 0, '365 days: Windfalls holds the year\'s cash-outs');
  // round 11 (D6): Windfalls holds only deposits filed one at a time ("—"), and All earned has no reading of a year never
  // asked about ("—"), never the drop of round 8 nor the gift of round 9 read as earned growth
  assert.equal(year.windfalls.change, null, '365 days: Windfalls compares nothing filed one at a time: "—"');
  assert.ok(year.windfalls.oneAtATime, '365 days: Windfalls says why');
  assert.equal(year.earned.change, null, '365 days: All earned reads no drop: "—"');
  assert.ok(year.earned.oneAtATime, '365 days: All earned says why');
  // within the queue's reach nothing is left out: Windfalls compares its money, All earned is In and out less it
  for (const days of [30, 90]) {
    const io2 = inAndOut(s, NOW, days);
    const sec = moneyInBySource(s, NOW, days, { io: io2 });
    assert.equal(sec.windfalls.change, sec.windfalls.cents - sec.windfalls.before, days + ': Windfalls, money against money');
    assert.equal(sec.earned.change, io2.in.change - sec.windfalls.change, days + ': All earned');
  }
});

/* ------------------------------------------------------------------ round 11 */


test('round 11 (D6): beyond the queue (365 days), Windfalls holding deposits filed to it one at a time gives All earned no change ("—"): a gift and a refund cheque new this year, and the same cash-outs filed only this year', () => {
  const START = at(2024, 5, 1, 9);
  const s = defaultState(START);
  s.meta.origin = 'bank';
  s.accounts.push(makeAccount({ id: 'acc_chk', source: 'bank', type: 'checking', name: 'Everyday', balance: 500000, asOf: NOW, basis: 'bank', ext: { src: 'simplefin', id: 'ext-chk-1', conn: 'c1' } }));
  let seq = 0;
  const put = (day, cents, raw) => { seq += 1; s.txs.push(makeTx({ id: 'tx_g' + seq, source: 'bank', accountId: 'acc_chk', day, postedDay: day, amount: cents, flow: 'in', raw, fp: 'acc_chk|' + day + '|' + cents + '|' + raw.toLowerCase() + '|' + seq, ext: { id: 'ext-g' + seq }, loggedAt: START })); };
  for (let d = addDays(gameDay(START, 4), 3); d <= TODAY; d = addDays(d, 14)) put(d, 210000, PAYROLL);
  put(addDays(TODAY, -120), 150000, 'MOBILE CHECK DEPOSIT');
  put(addDays(TODAY, -60), 80000, 'MOBILE CHECK DEPOSIT');
  refresh(s, NOW);
  seedFlows(s, NOW);
  const pay = makeInlet(s, { name: 'Day job', kind: 'steady' }, NOW, nid());
  for (let taps = 0; taps < 10; taps++) { const it = depositQueue(s, NOW).items[0]; if (!it) break; assert.ok(fileQueueItem(s, it, it.kind === 'payer' ? pay : WINDFALL, NOW)); }
  const io = inAndOut(s, NOW, 365);
  const year = moneyInBySource(s, NOW, 365, { io });
  assert.equal(io.in.change, 230000, '365 days: In and out keeps its change (+$2,300)');
  assert.equal(year.windfalls.cents, 230000, 'Windfalls holds the two cheques');
  assert.equal(year.windfalls.change, null, 'Windfalls: nothing else to compare, "—"');
  assert.ok(year.windfalls.oneAtATime, 'Windfalls says why');
  assert.equal(year.earned.change, null, 'All earned: no reading of the year before\'s cheques, "—"');
  assert.ok(year.earned.oneAtATime, 'All earned says why');
  // within the queue's reach: compared, All earned ±$0 for its unchanged pay, Windfalls the cheques
  for (const days of [90, 180]) {
    const io2 = inAndOut(s, NOW, days);
    const sec = moneyInBySource(s, NOW, days, { io: io2 });
    if (sec.windfalls.change == null) continue;
    assert.equal(sec.earned.change, io2.in.change - sec.windfalls.change, days + ': All earned = In and out less Windfalls');
    assert.ok(!sec.earned.oneAtATime, days + ': compared');
  }
});

test('round 11: a benefit a built-in rule files to Windfalls, moved on its own to a source, reads as money moved: Windfalls lower, All earned higher, the source its money', () => {
  const s = bankRecord();
  payroll(s);
  for (let d = addDays(TODAY, -2); d >= addDays(TODAY, -300); d = addDays(d, -14)) row(s, d, 45000, BENEFITS);
  refresh(s, NOW);
  const ben = s.txs.filter((tx) => tx.raw === BENEFITS).sort((a, b) => (a.day < b.day ? 1 : -1))[0];
  assert.ok(isPay(s, ben), 'the benefits are read as pay');
  const odd = makeInlet(s, { name: 'Odd jobs', kind: 'job' }, NOW, nid());
  const before = Object.fromEntries([30, 90].map((days) => [days, moneyInBySource(s, NOW, days)]));
  assert.ok(fileDeposit(s, ben.id, odd, 'one', NOW + MIN), 'the newest benefit, This deposit only, to Odd jobs');
  for (const days of [30, 90]) {
    const io = inAndOut(s, NOW + MIN, days);
    const sec = moneyInBySource(s, NOW + MIN, days, { io });
    assert.equal(sec.windfalls.change, before[days].windfalls.change - 45000, days + ': Windfalls $450 lower');
    assert.equal(sec.earned.change, before[days].earned.change + 45000, days + ': All earned $450 higher');
    assert.equal(sec.rows.find((x) => x.id === odd).change, 45000, days + ': Odd jobs its money');
  }
});

test('round 11: a cheque of the pay that sets your payday (a payroll paid by cheque) opens "New source…" on Steady pay; a cash-out beside a payroll stays By the job', () => {
  const s = bankRecord();
  for (let d = addDays(TODAY, -6); d >= addDays(TODAY, -300); d = addDays(d, -14)) row(s, d, 200000, 'MOBILE CHECK DEPOSIT');
  refresh(s, NOW);
  const L = makeLedger(s, NOW);
  assert.equal(L.payMain(), txOf(s, 'MOBILE CHECK DEPOSIT').streamId, 'the cheques set the payday');
  const ones = depositQueue(s, NOW).items.filter((x) => x.kind === 'one');
  assert.ok(ones.length > 2 && ones.every((x) => x.newKind === 'steady'), 'every cheque item opens on Steady pay');
  // the payroll's cash-outs: By the job, as round 5
  const t = bankRecord();
  payroll(t);
  cashouts(t);
  refresh(t, NOW);
  const outs = onesOf(t, CASHOUT);
  assert.ok(outs.length > 2 && outs.every((x) => x.newKind === 'job'), 'cash-outs beside the payroll open on By the job');
});

/* ------------------------------------------------------------------ step 3b: the payday rule (PAYDAYS-3B.md) */

/*
 * One payday a pay period: a pay stream's paydays are read from its bank deposits since the shared floor, and every
 * other deposit of it is money (PAYDAYS-3B section 2). First the parked tests of its section 9 (tests 1, 2, 3, 6, 9,
 * 10, 11 and 12 as they were; 4, 8 and 13 restated; 5, D1's level, dropped; 7 and 14 are view tests, kept with the
 * screens' tests), then the new ones (N9 here is the model's part: what In and out's result carries for the captions,
 * which the screens' tests read; N10 is the cost against the build before the rule). Every figure is the design's (its
 * case table and section 9), read again on the reference prototype with the case harness's own arithmetic; where no
 * case holds the record, the working is written
 * above the test. In and out's arithmetic: a window's paydays are its days with a payday deposit of the stream, its
 * money every deposit of the stream; the change is the money's change less (paydays now - paydays before) x the mean
 * a payday, which is the window's payday deposits over its paydays (else the window before's).
 */

const DAY = 86400000;

/** The rule's reading of one deposit: the ledger's paydays() (section 8: a Map of streamId -> { paydays: Set of tx ids, … }). */
const kindOf = (s, tx, t = NOW) => {
  const read = makeLedger(s, t).paydays().get(tx.streamId);
  return read && read.paydays.has(tx.id) ? 'payday' : 'money';
};
/** The day a stream's pay earned starts from (its line among the ledger's receivables), or null when it earns nothing day by day. */
const earnedSince = (s, id, t = NOW) => {
  const line = makeLedger(s, t).position().receivables.find((one) => one.id === id);
  return line ? line.since : null;
};
/** In and out's reading of one stream: [its paydays now, its paydays before, the change of money in]. */
const readIo = (s, id, t, days) => {
  const io = inAndOut(s, t, days);
  const one = io.paydays.streams.find((x) => x.id === id);
  return [one ? one.now : 0, one ? one.before : 0, io.in.change];
};
const streamOf = (s, raw = PAYROLL) => s.streams.find((one) => one.id === txOf(s, raw).streamId);
const clockOf = (s, t = NOW) => { const c = makeLedger(s, t).clock(); return [c.nextPayday, c.payAwaited]; };
const live = (s, t = NOW) => makeLedger(s, t).position().live;

/** $2,100 every 14 days, 3, 17, 31 … days ago, 400 days deep, with some paychecks replaced: days ago -> cents. */
function replaced(swap, step = 14, cents = 210000, latest = 3) {
  const s = bankRecord();
  for (let d = addDays(TODAY, -latest); d >= addDays(TODAY, -400); d = addDays(d, -step)) {
    const ago = -Math.round((Date.parse(d) - Date.parse(TODAY)) / 86400000);
    row(s, d, Object.hasOwn(swap, ago) ? swap[ago] : cents, PAYROLL);
  }
  refresh(s, NOW);
  return s;
}

/** A payroll every 14 days, the latest `latest` days ago, back 400 days: $2,150, or cents(k) for the k-th newest. */
function fixture(latest, cents = 215000) {
  const s = bankRecord();
  let k = 0;
  for (let d = addDays(TODAY, -latest); d >= addDays(TODAY, -400); d = addDays(d, -14)) row(s, d, typeof cents === 'function' ? cents(k++) : cents, PAYROLL);
  return s;
}

/**
 * A payroll every 14 days whose official day is a Friday and which lands the Thursday before 3 periods in 4 (the latest
 * on Thursday 2026-11-12, 4 days ago), 300 days deep: Thursday and Friday are both its landing days.
 */
function thursdayPayroll(s, cents = 248000) {
  for (let k = 0; ; k++) {
    const friday = addDays(TODAY, -3 - 14 * k);
    const day = [3, 7, 11, 16].includes(k) ? friday : addDays(friday, -1);
    if (day < addDays(TODAY, -300)) break;
    row(s, day, cents, PAYROLL);
  }
}

/** A calendar payday: a Saturday or a Sunday is paid the Friday before. */
const fridayBefore = (day) => { const wd = new Date(day + 'T12:00:00Z').getUTCDay(); return wd === 6 ? addDays(day, -1) : wd === 0 ? addDays(day, -2) : day; };
/** The 15th and the last day of each month, weekend days paid the Friday before, from `from` to `to`, oldest first. */
function halfMonths(from, to) {
  const out = [];
  for (let y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7)); ; m++) {
    if (m > 12) { m = 1; y += 1; }
    const ym = y + '-' + String(m).padStart(2, '0');
    if (ym > to.slice(0, 7)) break;
    for (const dom of [15, new Date(Date.UTC(y, m, 0)).getUTCDate()]) {
      const day = fridayBefore(ym + '-' + String(dom).padStart(2, '0'));
      if (day >= from && day <= to) out.push(day);
    }
  }
  return out;
}

/* ---- the parked tests (section 9's table) */

test('3b parked 1 (P9): a bonus and a correction worded as the payroll in the same 13 deposits never end its pay stream: it accrues, sets the next payday and take-home', () => {
  const s = bankRecord();
  payroll(s);
  row(s, addDays(TODAY, -10), 500000, PAYROLL);   // a bonus on an off day
  row(s, addDays(TODAY, -45), 15000, PAYROLL);    // a correction on another
  refresh(s, NOW);
  const id = txOf(s, PAYROLL).streamId;
  const stream = s.streams.find((one) => one.id === id);
  assert.ok(stream, 'one stream');
  assert.equal(txOf(s, PAYROLL, addDays(TODAY, -10)).streamId, id, 'the bonus stays linked to it (its money counts)');
  assert.equal(stream.cadence, 'biweekly', 'the cadence is read without the two');
  assert.equal(stream.accrue, true, 'it accrues');
  assert.equal(stream.amount, 210000, 'take-home is the paycheck');
  assert.equal(stream.anchor, addDays(TODAY, -6), 'the last payday is the last paycheck, never the bonus');
  const L = makeLedger(s, NOW);
  assert.ok(L.payStreams().some((one) => one.id === id), 'a pay stream');
  assert.equal(L.clock().nextPayday, addDays(TODAY, 8), 'the next payday on its rhythm');
  // one of them alone, as before
  const t = bankRecord();
  payroll(t);
  row(t, addDays(TODAY, -10), 500000, PAYROLL);
  refresh(t, NOW);
  assert.equal(t.streams.find((one) => one.id === txOf(t, PAYROLL).streamId).accrue, true);
});

test('3b parked 2: a raise of any size on the landing day stays a payday; a real stop still ends the stream, a later bonus or not', () => {
  // a raise from $2,100 to $3,900 for the newest 6: every deposit is in the fit, take-home is the new pay
  const s = bankRecord();
  let k = 0;
  for (let d = addDays(TODAY, -6); d >= addDays(TODAY, -300); d = addDays(d, -14)) row(s, d, k++ < 6 ? 390000 : 210000, PAYROLL);
  refresh(s, NOW);
  const stream = s.streams.find((one) => one.id === txOf(s, PAYROLL).streamId);
  assert.equal(stream.cadence, 'biweekly');
  assert.equal(stream.anchor, addDays(TODAY, -6), 'the raised paycheck is its last payday');
  assert.ok(isPay(s, txOf(s, PAYROLL)), 'still pay');
  for (const days of [30, 90]) {
    const io = inAndOut(s, NOW, days);
    const one = io.paydays.streams.find((x) => x.id === stream.id);
    assert.ok(one && one.now >= 2, days + ': the raised deposits are paydays of In and out');
  }
  // a raise past twice ($1,000 to $2,500): after 1, 2, 3 and 5 raised paychecks the stream stays pay (each lands on its
  // landing day, so it is its period's payday at any amount, and the last payday)
  for (const raised of [1, 2, 3, 5]) {
    const r = bankRecord();
    let n = 0;
    for (let d = addDays(TODAY, -6); d >= addDays(TODAY, -300); d = addDays(d, -14)) row(r, d, n++ < raised ? 250000 : 100000, PAYROLL);
    refresh(r, NOW);
    const st = r.streams.find((one) => one.id === txOf(r, PAYROLL).streamId);
    assert.ok(isPay(r, txOf(r, PAYROLL)), raised + ' raised: still pay');
    assert.equal(st.cadence, 'biweekly', raised + ' raised: its cadence');
    assert.equal(st.anchor, addDays(TODAY, -6), raised + ' raised: its last payday, the raised paycheck');
    assert.ok(makeLedger(r, NOW).clock().nextPayday, raised + ' raised: a next payday');
  }
  // the payroll stops 60 days ago; a last $5,000 worded as the payroll comes 10 days ago: the stream lapses
  const t = bankRecord();
  payroll(t, { latest: 60, back: 360 });
  row(t, addDays(TODAY, -10), 500000, PAYROLL);
  refresh(t, NOW);
  const gone = t.streams.find((one) => one.id === txOf(t, PAYROLL).streamId);
  assert.equal(gone.anchor, addDays(TODAY, -60), 'its last payday');
  assert.equal(gone.active, false, 'lapsed');
  assert.ok(!isPay(t, txOf(t, PAYROLL)), 'no pay: no accrual, no payday');
});

test('3b parked 3: a bonus, a correction or a refund worded as the payroll on a day of its own is money, never a payday nor in the mean, filed or not', () => {
  for (const [label, cents] of [['a $5,000 bonus', 500000], ['a $150 correction', 15000], ['an $80 expense refund', 8000]]) {
    const s = bankRecord();
    payroll(s);
    row(s, addDays(TODAY, -10), cents, PAYROLL);
    refresh(s, NOW);
    const id = txOf(s, PAYROLL).streamId;
    for (const days of [30, 90]) {
      const io = inAndOut(s, NOW, days);
      const one = io.paydays.streams.find((x) => x.id === id);
      assert.deepEqual([one.now, one.before], days === 30 ? [2, 2] : [6, 7], label + ' ' + days + ': its paychecks only');
      assert.equal(io.in.change, cents, label + ' ' + days + ': the change is its money');
      // the same filed to Day job, and with the deposit filed on its own elsewhere: In and out reads no filing
      const t = clone(s);
      const job = makeInlet(t, { name: 'Day job', kind: 'steady' }, NOW, nid());
      assert.ok(fileQueueItem(t, { intoKey: merchantKeyOf(txOf(t, PAYROLL).mkey) }, job, NOW + MIN));
      assert.equal(inAndOut(t, NOW, days).in.change, cents, label + ' ' + days + ': filed to Day job');
      const sec = moneyInBySource(t, NOW, days);
      assert.equal(sec.rows.find((r) => r.id === job).change, cents, label + ' ' + days + ': Day job holds it as money');
      assert.equal(sec.earned.change, cents, label + ' ' + days + ': All earned');
    }
  }
});

test('3b parked 4 (restated): the rule reads from the shared floor, so two devices of different depth read the same paydays', async () => {
  // a varying cash-out read as pay: $200 to $520; the deeper device holds 300 days, the other 85
  const amounts = [20000, 45000, 28000, 52000, 31000, 24000, 47000, 36000, 22000, 50000, 33000, 26000, 44000, 39000, 21000, 48000];
  const make = (back) => {
    const s = bankRecord();
    payroll(s, { back });
    let k = 0;
    for (let d = addDays(TODAY, -1); d >= addDays(TODAY, -back); d = addDays(d, -7)) row(s, d, amounts[(k++) % amounts.length], CASHOUT);
    refresh(s, NOW);
    return s;
  };
  const a = deviceOf(make(300), () => NOW);
  const b = deviceOf(make(85), () => NOW + MIN);
  const repo = memory();
  await settle([a, b], repo);
  for (const days of [30, 90]) {
    const read = (d) => { const io = inAndOut(d.state, NOW + 2 * MIN, days); return { change: io.in.change, paydays: io.paydays.streams.map((x) => x.name + ' ' + x.now + '/' + x.before) }; };
    assert.deepEqual(read(a), read(b), days + ': both devices read the same');
  }
  // every deposit both devices hold (on or after the shallower one's first day) has one reading
  const kinds = (d) => d.state.txs.filter((tx) => tx.flow === 'in' && tx.day >= addDays(TODAY, -85))
    .map((tx) => tx.raw + '|' + tx.day + '|' + tx.amount + '|' + kindOf(d.state, tx, NOW + 2 * MIN)).sort();
  assert.deepEqual(kinds(a), kinds(b), 'the same paydays on both');
  assert.ok(kinds(a).length > 15 && kinds(a).every((x) => x.endsWith('|payday')), 'a deposit on its landing day is a payday at any amount');
});

test('3b parked 6: a pay stream first paid inside the period is new there, none of its paydays left out; one that paid before keeps like with like (In and out and a Steady pay source)', () => {
  const OTHER = 'HARBOR LIGHT CAFE PAYROLL PPD ID: 7781';
  const s = bankRecord();
  payroll(s, { back: 400 });
  for (let d = addDays(TODAY, -12); d >= addDays(TODAY, -40); d = addDays(d, -14)) row(s, d, 150000, OTHER);   // -12, -26, -40
  refresh(s, NOW);
  const other = txOf(s, OTHER).streamId;
  assert.ok(isPay(s, txOf(s, OTHER)), 'the new payroll is pay');
  // at 30 days its first deposit (40 days ago) is in the window before: it paid before, like with like
  const io30 = inAndOut(s, NOW, 30);
  const at30 = io30.paydays.streams.find((x) => x.id === other);
  assert.deepEqual([at30.now, at30.before, at30.fresh === true, at30.left], [2, 1, false, 150000], '30 days: 2 against 1, the extra one left out');
  assert.ok(!('fresh' in at30) && !('accountId' in at30), 'a stream that is not new, of a payer with one account, carries neither key (so a plain record reads as before the rule, key for key)');
  // at 90 days it is new: its three paydays are in the change, and the caption says so
  const io90 = inAndOut(s, NOW, 90);
  const at90 = io90.paydays.streams.find((x) => x.id === other);
  assert.deepEqual([at90.now, at90.before, at90.extra, at90.fresh, at90.left], [3, 0, 3, true, 0], '90 days: new');
  const main = io90.paydays.streams.find((x) => x.id === txOf(s, PAYROLL).streamId);
  assert.deepEqual([main.now, main.before], [6, 7], '90 days: the payroll 6 against 7, its missing one left out');
  assert.equal(io90.in.change, 450000, '90 days: the new pay\'s $4,500 shows in the change');
  // a Steady pay source holding both reads the same
  const job = makeInlet(s, { name: 'Day job', kind: 'steady' }, NOW, nid());
  for (const raw of [PAYROLL, OTHER]) assert.ok(fileQueueItem(s, { intoKey: merchantKeyOf(txOf(s, raw).mkey) }, job, NOW + MIN));
  for (const days of [30, 90]) {
    const sec = moneyInBySource(s, NOW, days);
    const r = sec.rows.find((x) => x.id === job);
    assert.equal(r.change, inAndOut(s, NOW, days).in.change, days + ': Day job reads In and out\'s change');
    assert.equal(r.paydays.fresh, days === 90 ? 3 : 0, days + ': its new pay\'s paydays');
  }
  // a monthly stream with no payday in this window (the calendar) is not new: like with like
  const t = bankRecord();
  const STIPEND = 'NORTHWIND TOOLING STIPEND PPD ID: 4456';
  for (let k = 1; k <= 12; k++) row(t, addDays(TODAY, -(k * 30) - 2), 40000, STIPEND);   // the latest 32 days ago
  payroll(t, { back: 400 });
  refresh(t, NOW);
  const st = inAndOut(t, NOW, 30).paydays.streams.find((x) => x.id === txOf(t, STIPEND).streamId);
  assert.ok(st, 'the stipend is pay and was paid in the window before');
  assert.deepEqual([st.now, st.before, st.fresh === true, st.left], [0, 1, false, -40000], 'no payday in these 30 days: a payday fewer, left out');
});

test('3b parked 8 (restated): a paycheck on its landing day is that period\'s payday at any amount (a short one, one with a bonus or retro pay in it) and stays in its window\'s mean: In and out, a Steady pay row and All earned', () => {
  // the harness's figures (cases 19 to 21): 2 paydays against 3 at 30 days, 7 against 6 at 90, the payday fewer or
  // more left out at the window's own mean, the odd paycheck in it. $800: $2,900 against $6,300, plus the mean $1,450:
  // -$1,950; $13,400 against $12,600, less $13,400 / 7: -$1,114.29. $7,100: +$7,500 / +$4,285.71. $4,410: +$3,465 / +$1,980
  for (const [label, cents, change] of [['a short $800 paycheck', 80000, { 30: -195000, 90: -111429 }], ['a $7,100 paycheck with a $5,000 bonus', 710000, { 30: 750000, 90: 428571 }],
    ['a $4,410 paycheck with retro pay', 441000, { 30: 346500, 90: 198000 }]]) {
    const s = replaced({ 17: cents });
    const id = txOf(s, PAYROLL).streamId;
    for (const [days, counts] of [[30, [2, 3]], [90, [7, 6]]]) {
      const io = inAndOut(s, NOW, days);
      const one = io.paydays.streams.find((x) => x.id === id);
      assert.deepEqual([one.now, one.before], counts, label + ', ' + days + ': the paycheck of 17 days ago is a payday');
      assert.equal(io.in.change, change[days], label + ', ' + days + ': like with like, the harness\'s figure');
    }
    // the payer filed to a Steady pay source: Day job and All earned read the same figure
    const job = makeInlet(s, { name: 'Day job', kind: 'steady' }, NOW, nid());
    assert.ok(fileQueueItem(s, { intoKey: merchantKeyOf(txOf(s, PAYROLL).mkey) }, job, NOW + MIN));
    for (const days of [30, 90]) {
      const io = inAndOut(s, NOW, days);
      const sec = moneyInBySource(s, NOW, days, { io });
      const r = sec.rows.find((x) => x.id === job);
      assert.equal(io.in.change, change[days], label + ', ' + days + ': filed, In and out as before');
      assert.equal(r.change, change[days], label + ', ' + days + ': Day job');
      assert.equal(sec.earned.change, change[days], label + ', ' + days + ': All earned');
      assert.equal(r.paydays.now, days === 30 ? 2 : 7, label + ', ' + days + ': Day job counts the paycheck');
    }
  }
  // the newest paycheck replaced ($5,100 with a bonus in it, or $900): by the same arithmetic, $7,200 against $6,300
  // plus the mean $3,600: +$4,500, and $17,700 against $12,600 less $17,700 / 7: +$2,571.43; $3,000 against $6,300 plus
  // $1,500: -$1,800, and $13,500 against $12,600 less $13,500 / 7: -$1,028.57
  for (const [cents, change] of [[510000, { 30: 450000, 90: 257143 }], [90000, { 30: -180000, 90: -102857 }]]) {
    const s = replaced({ 3: cents });
    for (const days of [30, 90]) assert.equal(inAndOut(s, NOW, days).in.change, change[days], cents + ', ' + days + ': the newest paycheck');
  }
  // two short paychecks in a row, the newest two: both paydays (case 56: -$3,690 / -$2,108.57); a weekly pay with three
  // short weeks in 13 (case 57: -$150 / -$1,800)
  {
    const s = replaced({ 3: 84000, 17: 90000 });
    const io = inAndOut(s, NOW, 30);
    assert.deepEqual(io.paydays.streams.map((x) => [x.now, x.before]), [[2, 3]], 'two short paychecks: both paydays');
    assert.equal(io.in.change, -369000, 'two short paychecks, 30 days: $1,740 against $6,300, plus their mean $870');
    assert.equal(inAndOut(s, NOW, 90).in.change, -210857, 'two short paychecks, 90 days');
    const w = replaced({ 10: 40000, 38: 40000, 66: 40000 }, 7, 100000);
    const wio = inAndOut(w, NOW, 90);
    assert.deepEqual(wio.paydays.streams.map((x) => [x.now, x.before]), [[13, 13]], 'weekly, three short weeks: each a payday');
    assert.equal(wio.in.change, -180000, 'the three weeks\' cut');
    assert.equal(inAndOut(w, NOW, 30).in.change, -15000, 'weekly, 30 days: 4 against 5');
  }
  // an extra deposit beside the paychecks stays money: an off-day bonus or correction
  for (const [cents, change] of [[500000, 500000], [15000, 15000]]) {
    const s = replaced({});
    row(s, addDays(TODAY, -10), cents, PAYROLL, { n: 9 });
    refresh(s, NOW);
    const io = inAndOut(s, NOW, 30);
    assert.deepEqual(io.paydays.streams.map((x) => [x.now, x.before]), [[2, 3]], cents + ' off day: no payday');
    assert.equal(io.in.change, change, cents + ' off day: its money');
  }
  // and of two odd deposits in one paycheck's place only one is its payday (case 58): the short $800 paycheck on its
  // day, the $150 correction two days after it money: $3,050 against $6,300, plus the payday mean $1,450: -$1,800;
  // $13,550 against $12,600, less $13,400 / 7: -$964.29
  {
    const s = replaced({ 17: 80000 });
    row(s, addDays(TODAY, -15), 15000, PAYROLL, { n: 9 });
    refresh(s, NOW);
    const io = inAndOut(s, NOW, 30);
    assert.deepEqual(io.paydays.streams.map((x) => [x.now, x.before]), [[2, 3]], 'two odd deposits in one place: one payday');
    assert.equal(io.in.change, -180000, 'the short paycheck in the mean, the correction as money');
    const io90 = inAndOut(s, NOW, 90);
    assert.deepEqual(io90.paydays.streams.map((x) => [x.now, x.before]), [[7, 6]], '90 days: one payday in its place');
    assert.equal(io90.in.change, -96429, '90 days');
    assert.equal(kindOf(s, txOf(s, PAYROLL, addDays(TODAY, -15))), 'money', 'the correction is money');
    assert.equal(kindOf(s, txOf(s, PAYROLL, addDays(TODAY, -17))), 'payday', 'the short paycheck is the payday');
  }
  // a window with no usual paycheck in either: a monthly payroll on the 17th, its October paycheck short ($900): at 30 days
  // none now and that one before, so like with like leaves out the paycheck the window before holds (±$0), as f414276
  {
    const m = bankRecord();
    for (let k = 1; k <= 13; k++) {
      const day = addDays(TODAY, 0).slice(0, 8) + '17';
      const d = new Date(Date.parse(day + 'T12:00:00Z'));
      d.setUTCMonth(d.getUTCMonth() - k);
      row(m, d.toISOString().slice(0, 10), k === 1 ? 90000 : 210000, PAYROLL);
    }
    refresh(m, NOW);
    const io = inAndOut(m, NOW, 30);
    assert.deepEqual(io.paydays.streams.map((x) => [x.now, x.before]), [[0, 1]], 'monthly: none now, the short one before');
    assert.equal(io.in.change, 0, 'monthly: the short paycheck left out at its own amount');
  }
  // a payroll that stopped still lapses, and its lump after is money (test N8 has its figures)
  const t = bankRecord();
  payroll(t, { latest: 60, back: 360 });
  row(t, addDays(TODAY, -10), 500000, PAYROLL);
  refresh(t, NOW);
  assert.ok(!isPay(t, txOf(t, PAYROLL)), 'stopped: no pay');
});

test('3b parked 9: detection fits the cadence and the last payday on the paydays, an odd paycheck on its payday included: varying hours, a session count, a newest odd paycheck not yet followed', () => {
  // an hourly payroll paid every 14 days: 10 to 80 hours at $25, the short weeks below half the median
  const hours = [42, 12, 66, 38, 14, 80, 45, 10, 57, 33, 70, 11, 48, 61, 18, 52, 40, 75, 13, 44, 36, 58, 12, 64, 49, 30];
  const s = bankRecord();
  hours.forEach((h, k) => row(s, addDays(TODAY, -2 - 14 * k), h * 2500, PAYROLL));
  refresh(s, NOW);
  const id = txOf(s, PAYROLL).streamId;
  const stream = s.streams.find((one) => one.id === id);
  assert.equal(stream.cadence, 'biweekly', 'hourly: its cadence');
  assert.equal(stream.anchor, addDays(TODAY, -2), 'hourly: its last payday, a short week (12 h)');
  assert.ok(isPay(s, txOf(s, PAYROLL)), 'hourly: pay');
  assert.equal(makeLedger(s, NOW).clock().nextPayday, addDays(TODAY, 12), 'hourly: the next payday');
  assert.ok(suggestions(s, NOW).shown.some((offer) => offer.kind === 'steady'), 'hourly: offered as Steady pay');
  // a client's Zelle of 1 to 3 sessions of $95 a week, 1-session weeks below half the median
  const z = bankRecord();
  const sessions = [2, 1, 3, 2, 2, 1, 3, 3, 1, 2, 3, 1, 2, 2, 3, 1, 2, 3, 2, 1];
  const ZELLE = 'Zelle payment from WREN ATTLEE 66120';
  sessions.forEach((n, k) => row(z, addDays(TODAY, -1 - 7 * k), n * 9500, ZELLE));
  refresh(z, NOW);
  const zs = z.streams.find((one) => one.id === txOf(z, ZELLE).streamId);
  assert.equal(zs.cadence, 'weekly', 'sessions: its cadence');
  assert.ok(isPay(z, txOf(z, ZELLE)), 'sessions: pay');
  // the newest paycheck far from the usual one ($5,100 or $900), read the day after the next payday with that one not
  // posted: still pay, accruing, awaited, its take-home the paycheck (the owner's lapse)
  for (const cents of [510000, 90000]) {
    const r = bankRecord();
    payroll(r, { latest: 6, back: 400, cents: 215000 });
    r.txs.find((tx) => tx.day === addDays(TODAY, -6)).amount = cents;
    const late = NOW + 9 * 86400000;
    refresh(r, late);
    const st = r.streams.find((one) => one.id === txOf(r, PAYROLL).streamId);
    assert.equal(st.anchor, addDays(TODAY, -6), cents + ': the odd paycheck is the last payday');
    assert.equal(st.active, true, cents + ': not lapsed');
    assert.equal(st.amount, 215000, cents + ': take-home the usual paycheck');
    const L = makeLedger(r, late);
    assert.ok(L.payStreams().some((one) => one.id === st.id), cents + ': pay');
    assert.equal(L.clock().nextPayday, addDays(TODAY, 9), cents + ': the next payday is awaited');
  }
});

test('3b parked 10: a bonus, a correction or a refund worded as the payroll in the last days before a payday that has not come is money: In and out, the anchor, the pay earned and the next payday read as without it', () => {
  // the last paycheck 12 days ago, the next due in 2 days; the deposit 11 days after it (yesterday), read today. None is
  // within 15% of the paycheck (a usual-size one is O1's named stand-in: test N12)
  for (const [label, cents] of [['a $5,000 bonus', 500000], ['a $150 correction', 15000], ['an $80 refund', 8000]]) {
    const plain = fixture(12);
    refresh(plain, NOW);
    const s = fixture(12);
    row(s, addDays(TODAY, -1), cents, PAYROLL, { n: 7 });
    refresh(s, NOW);
    const id = txOf(s, PAYROLL).streamId;
    for (const days of [30, 90]) {
      const io = inAndOut(s, NOW, days);
      const control = inAndOut(plain, NOW, days);
      assert.equal(io.in.change, control.in.change + cents, label + ', ' + days + ': the rule\'s figure (its money)');
      assert.deepEqual(io.paydays.streams.map((x) => [x.now, x.before]), control.paydays.streams.map((x) => [x.now, x.before]), label + ', ' + days + ': no payday');
    }
    const st = s.streams.find((one) => one.id === id);
    assert.equal(st.anchor, addDays(TODAY, -12), label + ': the last payday is the last paycheck');
    assert.equal(live(s), live(plain), label + ': the pay earned runs on from the last paycheck');
    assert.equal(makeLedger(s, NOW).clock().nextPayday, addDays(TODAY, 2), label + ': the next payday is the paycheck\'s');
    // the paycheck posts on its day: the deposit stays money, its payday is the paycheck's
    row(s, addDays(TODAY, 2), 215000, PAYROLL);
    row(plain, addDays(TODAY, 2), 215000, PAYROLL);
    const later = NOW + 2 * 86400000;
    refresh(s, later);
    refresh(plain, later);
    assert.equal(inAndOut(s, later, 30).in.change, inAndOut(plain, later, 30).in.change + cents, label + ': once paid, the same');
    assert.equal(live(s, later), live(plain, later), label + ': once paid, the live number');
  }
  // a short paycheck paid on its payday is that payday (its landing day, at any amount). Restated with test 8: the
  // parked figure, -$1,250, kept the short paycheck out of the mean (round 10's stand-in arithmetic); section 2's mean
  // holds it: 3 paydays against 2, $5,200 against $4,300, less the mean $5,200 / 3 = $1,733.33: -$833.33
  const short = fixture(14);
  row(short, TODAY, 90000, PAYROLL);
  refresh(short, NOW);
  const io = inAndOut(short, NOW, 30);
  assert.deepEqual(io.paydays.streams.map((x) => [x.now, x.before]), [[3, 2]], 'a short paycheck on its payday: a payday');
  assert.equal(io.in.change, -83333, 'a short paycheck on its payday: like with like at the window\'s mean');
  assert.equal(short.streams.find((one) => one.id === txOf(short, PAYROLL).streamId).anchor, TODAY, 'the short paycheck is the last payday');
});

test('3b parked 11: an off-day bonus or correction worded as the payroll never starts the pay earned again: the live number and the next payday read as without it (the ledger reads the payday rule)', () => {
  // the last paycheck 6 days ago; a deposit 3 days after it (3 days ago)
  for (const cents of [15000, 500000]) {
    const plain = fixture(6);
    refresh(plain, NOW);
    const s = fixture(6);
    row(s, addDays(TODAY, -3), cents, PAYROLL, { n: 7 });
    refresh(s, NOW);
    assert.equal(live(s), live(plain), cents + ': the pay earned since the last paycheck');
    assert.equal(makeLedger(s, NOW).clock().nextPayday, makeLedger(plain, NOW).clock().nextPayday, cents + ': the next payday');
    assert.ok(makeLedger(s, NOW).payStreams().some((one) => one.id === txOf(s, PAYROLL).streamId), cents + ': still pay');
  }
  // a young record (2 paychecks): with no rhythm to read, every deposit is a payday, as pass 1 read them; a short newest
  // paycheck keeps the pay, never read as stopped
  const young = bankRecord();
  row(young, addDays(TODAY, -30), 210000, PAYROLL);
  row(young, addDays(TODAY, -16), 210000, PAYROLL);
  row(young, addDays(TODAY, -2), 90000, PAYROLL);
  refresh(young, NOW + 13 * 86400000);
  assert.ok(makeLedger(young, NOW + 13 * 86400000).payStreams().length === 1, 'young: still pay 13 days on');
});

test('3b parked 12: a new pay\'s short first paycheck counts as its payday, so the job\'s start never reads as a drop; at 90 days it is new pay', () => {
  const s = bankRecord();
  // a record 400 days deep (interest), the job's first paycheck (prorated) 40 days ago
  for (let d = addDays(TODAY, -5); d >= addDays(TODAY, -400); d = addDays(d, -30)) row(s, d, 37, 'INTEREST PAID', { account: 'acc_sav' });
  row(s, addDays(TODAY, -40), 70000, PAYROLL);
  row(s, addDays(TODAY, -26), 210000, PAYROLL);
  row(s, addDays(TODAY, -12), 210000, PAYROLL);
  refresh(s, NOW);
  const io = inAndOut(s, NOW, 30);
  assert.deepEqual(io.paydays.streams.map((x) => [x.now, x.before]), [[2, 1]], '2 paydays against the short first one');
  assert.equal(io.in.change, 420000 - 70000 - 210000, '30 days: +$1,400, as f414276');
  assert.equal(inAndOut(s, NOW, 90).in.change, 490000, '90 days: new pay, all in the change');
});

test('3b parked 13 (restated to cases 32 and 33): a payroll that went from weekly to every 14 days, its newest paycheck short or with retro pay in it, is pay on devices of 400 and 110 days, every 14 days, with one clock', async () => {
  // weekly ($1,050) until 133 days back, then $2,100 every 14 days from 126 days back; the newest (2 days ago) $900 or
  // $5,200. The cases' figures at 30 days: $3,000 against $6,300, plus the mean $1,500: -$1,800; $7,300 against
  // $6,300, plus $3,650: +$4,650 (2/3). At 90 days on the 400-day device alone: 7 paydays against 9 (two every 14
  // days and seven weekly ones, each a payday of the rhythm before): $13,500 against $11,550, plus 2 x $13,500 / 7:
  // +$5,807.14; $17,800 against $11,550, plus 2 x $17,800 / 7: +$11,335.71
  for (const [newest, at30, at90] of [[90000, -180000, 580714], [520000, 465000, 1133571]]) {
    const make = (back) => {
      const s = bankRecord();
      row(s, addDays(TODAY, -2), newest, PAYROLL);
      for (let k = 16; k <= 126; k += 14) if (k <= back) row(s, addDays(TODAY, -k), 210000, PAYROLL);
      for (let k = 133; k <= back; k += 7) row(s, addDays(TODAY, -k), 105000, PAYROLL);
      refresh(s, NOW);
      return s;
    };
    // the deeper device before the other joins: its own 400 days are the floor
    {
      const alone = make(400);
      const st = streamOf(alone);
      assert.equal(st.cadence, 'biweekly', newest + ', 400 days alone: every 14 days');
      assert.equal(st.anchor, addDays(TODAY, -2), newest + ', 400 days alone: the newest paycheck is the last payday');
      assert.ok(isPay(alone, txOf(alone, PAYROLL)), newest + ', 400 days alone: pay');
      assert.deepEqual(clockOf(alone), [addDays(TODAY, 12), null], newest + ', 400 days alone: the next payday');
      assert.deepEqual(readIo(alone, st.id, NOW, 30), [2, 3, at30], newest + ', 400 days alone: 30 days');
      assert.deepEqual(readIo(alone, st.id, NOW, 90), [7, 9, at90], newest + ', 400 days alone: 90 days, the weekly paychecks paydays');
    }
    const a = deviceOf(make(400), () => NOW);
    const b = deviceOf(make(110), () => NOW + MIN);
    const repo = memory();
    await settle([a, b], repo);
    const read = (d, t) => {
      refresh(d.state, t);
      const st = d.state.streams.find((one) => one.id === txOf(d.state, PAYROLL).streamId);
      const L = makeLedger(d.state, t);
      const io = inAndOut(d.state, t, 30);
      return { anchor: st.anchor, cadence: st.cadence, pay: L.payStreams().length, next: L.clock().nextPayday, awaited: L.clock().payAwaited, io: io.in.change, paydays: io.paydays.streams.map((x) => [x.now, x.before]) };
    };
    const want = { anchor: addDays(TODAY, -2), cadence: 'biweekly', pay: 1, next: addDays(TODAY, 12), awaited: null, io: at30, paydays: [[2, 3]] };
    assert.deepEqual(read(a, NOW + 2 * MIN), want, newest + ': the 400-day device');
    assert.deepEqual(read(b, NOW + 2 * MIN), want, newest + ': the 110-day device');
    // 13 days on, the paycheck due the day before not yet posted: still pay on both, the countdown waiting, one In and
    // out (2 paydays against 2: $3,000 or $7,300 against $4,200)
    const late = NOW + 13 * 86400000;
    const waiting = { anchor: addDays(TODAY, -2), cadence: 'biweekly', pay: 1, next: addDays(TODAY, 13), awaited: addDays(TODAY, 12), io: newest + 210000 - 420000, paydays: [[2, 2]] };
    assert.deepEqual(read(a, late), waiting, newest + ': a day late, the 400-day device');
    assert.deepEqual(read(b, late), waiting, newest + ': a day late, the 110-day device');
  }
});

/* ---- the new tests (section 9: N1 to N8 and N12; N9 is the screens', N10 the cost check, N11 the race fix's) */

test('3b N1: a salary paid 2 days early for a holiday is the payday the day it lands (O1); an early paycheck that is not the usual one of a steady payroll, or of an hourly payroll, is money with the countdown on the usual day, then today, and the payday from the day after', () => {
  // No case of the harness holds an early paycheck; worked from section 2 (eligible 3) and read on the prototype.
  // (a) $2,150 every 14 days, the last paycheck 12 days ago, the next due in 2 days (a bank holiday), so it lands today.
  // The usual paycheck of a stream steady in amount counts at once. 30 days: paydays today, 12 and 26 days ago against
  // 40 and 54 days ago, 3/2; $6,450 against $4,300, less the mean $6,450 / 3 = $2,150: ±$0 (as money it would read 2/2
  // and +$2,150). 90 days: 7/6, $15,050 against $12,900, less $2,150: ±$0. The same on the next 3 days (each window
  // moves a day and holds the same paydays). The pay earned starts again today; the next payday is the usual day of
  // the next period, 16 days on (f414276's own clock on these paydays).
  {
    const s = fixture(12);
    row(s, TODAY, 215000, PAYROLL);
    for (let k = 0; k <= 3; k++) {
      const t = NOW + k * DAY;
      refresh(s, t);
      const tx = txOf(s, PAYROLL, TODAY);
      const id = tx.streamId;
      const on = 'the salary, ' + k + ' days on';
      assert.deepEqual(readIo(s, id, t, 30), [3, 2, 0], on + ': 30 days, a payday');
      assert.deepEqual(readIo(s, id, t, 90), [7, 6, 0], on + ': 90 days, a payday');
      assert.equal(streamOf(s).anchor, TODAY, on + ': the last payday');
      assert.equal(earnedSince(s, id, t), TODAY, on + ': the pay earned starts on it');
      assert.deepEqual(clockOf(s, t), [addDays(TODAY, 16), null], on + ': the next payday, a period after the usual day');
      assert.equal(kindOf(s, tx, t), 'payday', on + ': the rule reads it as the payday');
    }
  }
  // An early paycheck that waits: money today, tomorrow and on the usual day (2 days on), with the control's paydays
  // (2/2 and 6/6), the last payday still 12 days ago, the pay earned running on, the countdown on the usual day (on
  // that day: today). From the day after the landing day it is the payday of the day it landed.
  const waits = (label, make, cents, after, earns) => {
    const plain = make();
    const s = make();
    row(s, TODAY, cents, PAYROLL, { n: 5 });
    for (let k = 0; k <= 2; k++) {
      const t = NOW + k * DAY;
      refresh(plain, t);
      refresh(s, t);
      const tx = txOf(s, PAYROLL, TODAY);
      const id = tx.streamId;
      const on = label + ', ' + k + ' days on';
      assert.deepEqual(readIo(s, id, t, 30), [2, 2, cents], on + ': 30 days, money beside 2 paydays against 2');
      assert.deepEqual(readIo(s, id, t, 90), [6, 6, cents], on + ': 90 days, money beside 6 paydays against 6');
      assert.equal(streamOf(s).anchor, addDays(TODAY, -12), on + ': the last payday is the last paycheck');
      assert.equal(earnedSince(s, id, t), earns ? addDays(TODAY, -12) : null, on + ': the pay earned runs on');
      assert.equal(live(s, t), live(plain, t), on + ': the live number as without it');
      assert.deepEqual(clockOf(s, t), [addDays(TODAY, 2), null], on + ': the countdown on the usual day');
      assert.equal(kindOf(s, tx, t), 'money', on + ': the rule reads it as money');
    }
    const t = NOW + 3 * DAY;
    refresh(s, t);
    const tx = txOf(s, PAYROLL, TODAY);
    const id = tx.streamId;
    assert.deepEqual(readIo(s, id, t, 30), [3, 2, after[30]], label + ', 3 days on: 30 days, the payday of the day it landed');
    assert.deepEqual(readIo(s, id, t, 90), [7, 6, after[90]], label + ', 3 days on: 90 days');
    assert.equal(streamOf(s).anchor, TODAY, label + ', 3 days on: the last payday');
    assert.equal(earnedSince(s, id, t), earns ? TODAY : null, label + ', 3 days on: the pay earned starts on it');
    assert.deepEqual(clockOf(s, t), [addDays(TODAY, 16), null], label + ', 3 days on: the next payday');
    assert.equal(kindOf(s, tx, t), 'payday', label + ', 3 days on: the rule reads it as the payday');
  };
  // (b) the same payroll, the early paycheck $1,600 (unpaid days): outside 15% of $2,150 ($1,827.50 to $2,472.50) and
  // like a paycheck (over half of it), so it waits. Once the payday: 30 days 3/2, $5,900 against $4,300, less the mean
  // $5,900 / 3 = $1,966.67: -$366.67; 90 days 7/6, $14,500 against $12,900, less $14,500 / 7 = $2,071.43: -$471.43
  waits('a $1,600 paycheck of a $2,150 payroll', () => fixture(12), 160000, { 30: -36667, 90: -47143 }, true);
  // (c) an hourly payroll: $1,400, $2,600, $1,800 and $2,200 in turn (the newest, 12 days ago, $1,400): 3 of its last
  // 13 paydays within 15% of their median ($1,800), so not steady in amount and earning nothing day by day; its $1,900
  // paycheck lands today (like a paycheck: half to twice $2,000, the median of the last 6). Once the payday: 30 days
  // 3/2, $1,900 + $1,400 + $2,600 = $5,900 against $1,800 + $2,200 = $4,000, less $5,900 / 3: -$66.67; 90 days 7/6,
  // $13,900 against $12,000, less $13,900 / 7 = $1,985.71: -$85.71
  const turn = [140000, 260000, 180000, 220000];
  waits('an hourly $1,900 paycheck', () => fixture(12, (k) => turn[k % 4]), 190000, { 30: -6667, 90: -8571 }, false);
});

test('3b N2: an extra like a paycheck on the payroll\'s usual Thursday is the payday for that Thursday only: the paycheck on its official Friday takes its slot back and the extra is money from then (the one named stand-in)', () => {
  // No case of the harness holds an extra on a landing day; worked from section 2 (the payday by rank) and read on the
  // prototype. $2,480 every 14 days, Thursday 3 periods in 4, else Friday; the last paycheck Thursday 4 days ago.
  const make = () => { const s = bankRecord(); thursdayPayroll(s); return s; };
  const s = make();
  const plain = make();
  const thursday = addDays(TODAY, 10);
  const friday = addDays(TODAY, 11);
  refresh(s, NOW + 9 * DAY);
  assert.deepEqual(clockOf(s, NOW + 9 * DAY), [thursday, null], 'Wednesday: the countdown on the usual Thursday');
  // Thursday: a $1,900 run lands (like a paycheck, on a landing day: eligible at once, and the only one). 30 days:
  // paydays 18 and 4 days ago and today against 2, 3/2; $6,860 against $4,960, less the mean $6,860 / 3 = $2,286.67:
  // -$386.67. 90 days: 7/6, $16,780 against $14,880, less $16,780 / 7 = $2,397.14: -$497.14. The pay earned starts
  // again and the countdown moves a period on, to the Thursday after next.
  row(s, thursday, 190000, PAYROLL);
  let t = NOW + 10 * DAY;
  refresh(s, t);
  const id = txOf(s, PAYROLL).streamId;
  assert.deepEqual(readIo(s, id, t, 30), [3, 2, -38667], 'Thursday, 30 days: the extra is the payday');
  assert.deepEqual(readIo(s, id, t, 90), [7, 6, -49714], 'Thursday, 90 days');
  assert.equal(streamOf(s).anchor, thursday, 'Thursday: the last payday');
  assert.equal(earnedSince(s, id, t), thursday, 'Thursday: the pay earned starts on the extra');
  assert.deepEqual(clockOf(s, t), [addDays(TODAY, 24), null], 'Thursday: the countdown a period on');
  assert.equal(kindOf(s, txOf(s, PAYROLL, thursday), t), 'payday', 'Thursday: the rule reads the extra as the payday');
  // Friday: the $2,480 paycheck posts. The usual paycheck of a steady stream on a landing day outranks the extra,
  // which is money from now: 3 paydays against 2, $9,340 against $4,960, less the mean $7,440 / 3 = $2,480: +$1,900;
  // 90 days 7/6, $19,260 against $14,880, less $2,480: +$1,900. On Saturday 2 paydays against 3: $6,860 against
  // $7,440, plus $2,480: +$1,900. The pay earned and the clock read as without the extra.
  row(s, friday, 248000, PAYROLL);
  row(plain, friday, 248000, PAYROLL);
  for (const k of [11, 12]) {
    t = NOW + k * DAY;
    refresh(s, t);
    refresh(plain, t);
    const on = k === 11 ? 'Friday' : 'Saturday';
    assert.deepEqual(readIo(s, id, t, 30), k === 11 ? [3, 2, 190000] : [2, 3, 190000], on + ', 30 days: the extra is money');
    assert.deepEqual(readIo(s, id, t, 90), [7, 6, 190000], on + ', 90 days: the extra is money');
    assert.equal(streamOf(s).anchor, friday, on + ': the last payday is the paycheck');
    assert.equal(earnedSince(s, id, t), friday, on + ': the pay earned starts on the paycheck');
    assert.equal(live(s, t), live(plain, t), on + ': the live number as without the extra');
    assert.deepEqual(clockOf(s, t), [addDays(TODAY, 24), null], on + ': the countdown on the usual Thursday');
    assert.equal(kindOf(s, txOf(s, PAYROLL, thursday), t), 'money', on + ': the rule reads the extra as money');
    assert.equal(kindOf(s, txOf(s, PAYROLL, friday), t), 'payday', on + ': and the paycheck as the payday');
  }
});

test('3b N12: O1\'s stand-in: on a steady payroll an extra within 15% of the paycheck, 2 days before payday, is the payday until the paycheck posts on its landing day, then money; a $1,200 bonus or a $150 correction on that day is money on every day', () => {
  // No case of the harness holds it; worked from section 2 (eligible 3, the rank) and read on the prototype.
  // $2,150 every 14 days, the last paycheck 12 days ago, the next due in 2 days; a $2,000 extra (within 15%: $1,827.50
  // to $2,472.50) lands today. Today and tomorrow it is the payday: 30 days 3/2, $6,300 against $4,300, less the mean
  // $6,300 / 3 = $2,100: -$100; 90 days 7/6, $14,900 against $12,900, less $14,900 / 7 = $2,128.57: -$128.57. The pay
  // earned starts again on it and the countdown moves a period on (16 days).
  const payday = addDays(TODAY, 2);
  {
    const s = fixture(12);
    const plain = fixture(12);
    row(s, TODAY, 200000, PAYROLL, { n: 5 });
    for (const k of [0, 1]) {
      const t = NOW + k * DAY;
      refresh(s, t);
      refresh(plain, t);
      const tx = txOf(s, PAYROLL, TODAY);
      const id = tx.streamId;
      const on = 'the $2,000 extra, ' + k + ' days on';
      assert.deepEqual(readIo(s, id, t, 30), [3, 2, -10000], on + ': 30 days, the payday');
      assert.deepEqual(readIo(s, id, t, 90), [7, 6, -12857], on + ': 90 days, the payday');
      assert.equal(streamOf(s).anchor, TODAY, on + ': the last payday');
      assert.equal(earnedSince(s, id, t), TODAY, on + ': the pay earned starts on the extra');
      assert.ok(live(s, t) < live(plain, t), on + ': the live number under the control\'s, a period\'s pay earned gone');
      assert.deepEqual(clockOf(s, t), [addDays(TODAY, 16), null], on + ': the countdown a period on');
      assert.equal(kindOf(s, tx, t), 'payday', on + ': the rule reads it as the payday');
    }
    // the paycheck posts on its landing day: a steady stream's usual paycheck on a landing day outranks its usual
    // paycheck anywhere, so the extra is money from now. 30 days 3/2, $8,450 against $4,300, less the mean
    // $6,450 / 3 = $2,150: +$2,000; 90 days 7/6, $17,050 against $12,900, less $2,150: +$2,000; the same the day after
    row(s, payday, 215000, PAYROLL);
    row(plain, payday, 215000, PAYROLL);
    for (const k of [2, 3]) {
      const t = NOW + k * DAY;
      refresh(s, t);
      refresh(plain, t);
      const id = txOf(s, PAYROLL).streamId;
      const on = 'the paycheck posted, ' + k + ' days on';
      assert.deepEqual(readIo(s, id, t, 30), [3, 2, 200000], on + ': 30 days, the extra is money');
      assert.deepEqual(readIo(s, id, t, 90), [7, 6, 200000], on + ': 90 days, the extra is money');
      assert.equal(streamOf(s).anchor, payday, on + ': the last payday is the paycheck');
      assert.equal(earnedSince(s, id, t), payday, on + ': the pay earned starts on the paycheck');
      assert.equal(live(s, t), live(plain, t), on + ': the live number as without the extra');
      assert.deepEqual(clockOf(s, t), [addDays(TODAY, 16), null], on + ': the countdown');
      assert.equal(kindOf(s, txOf(s, PAYROLL, TODAY), t), 'money', on + ': the rule reads the extra as money');
      assert.equal(kindOf(s, txOf(s, PAYROLL, payday), t), 'payday', on + ': and the paycheck as the payday');
    }
  }
  // a $1,200 bonus (like a paycheck, not within 15%) or a $150 correction on that early day never stands in: money
  // today and tomorrow (2/2), and beside the paycheck from its day (3/2); everything else reads as the control
  for (const [label, cents] of [['a $1,200 bonus', 120000], ['a $150 correction', 15000]]) {
    const s = fixture(12);
    const plain = fixture(12);
    row(s, TODAY, cents, PAYROLL, { n: 5 });
    for (let k = 0; k <= 3; k++) {
      const t = NOW + k * DAY;
      if (k === 2) { row(s, payday, 215000, PAYROLL); row(plain, payday, 215000, PAYROLL); }
      refresh(s, t);
      refresh(plain, t);
      const id = txOf(s, PAYROLL).streamId;
      const on = label + ', ' + k + ' days on';
      assert.deepEqual(readIo(s, id, t, 30), k < 2 ? [2, 2, cents] : [3, 2, cents], on + ': 30 days, its money');
      assert.deepEqual(readIo(s, id, t, 90), k < 2 ? [6, 6, cents] : [7, 6, cents], on + ': 90 days, its money');
      assert.equal(streamOf(s).anchor, k < 2 ? addDays(TODAY, -12) : payday, on + ': the last payday is a paycheck');
      assert.equal(live(s, t), live(plain, t), on + ': the live number as without it');
      assert.deepEqual(clockOf(s, t), k < 2 ? [payday, null] : [addDays(TODAY, 16), null], on + ': the countdown as without it');
      assert.equal(kindOf(s, txOf(s, PAYROLL, TODAY), t), 'money', on + ': the rule reads it as money');
    }
  }
});

test('3b N3: a calendar payday on a Sunday is paid the Friday before: a steady salary is the payday that Friday, twice a month or monthly on the 1st; an hourly one is the payday at most 3 days later', () => {
  // Case 45 holds twice a month on other days; none reads a weekend-moved paycheck on its own day. Worked from section
  // 2 (the usual day of a calendar cadence; eligible 3) and read on the prototype.
  const friday = addDays(TODAY, -3);   // 2026-11-13, paid for Sunday the 15th
  const turn = [140000, 260000, 180000, 220000, 150000, 250000, 170000, 240000];
  // twice a month (the 15th and the last day), a salary of $1,825. Read that Friday at 30 days: paydays Oct 15, Oct 30
  // and Nov 13 against Sep 15 and Sep 30, 3/2; $5,475 against $3,650, less the mean $1,825: ±$0 (as money: 2/2 and
  // +$1,825). On Saturday, Sunday and Monday: Oct 30 and Nov 13 against Sep 30 and Oct 15, 2/2, ±$0
  {
    const s = bankRecord();
    for (const day of halfMonths('2025-12-01', friday)) row(s, day, 182500, PAYROLL);
    for (let k = -3; k <= 0; k++) {
      const t = NOW + k * DAY;
      refresh(s, t);
      const tx = txOf(s, PAYROLL, friday);
      const on = 'twice a month, ' + addDays(TODAY, k);
      assert.equal(streamOf(s).cadence, 'semimonthly', on + ': its cadence');
      assert.deepEqual(readIo(s, tx.streamId, t, 30), k === -3 ? [3, 2, 0] : [2, 2, 0], on + ': 30 days, the Friday paycheck a payday');
      assert.equal(streamOf(s).anchor, friday, on + ': the last payday is that Friday');
      assert.equal(kindOf(s, tx, t), 'payday', on + ': the rule reads it as the payday');
    }
  }
  // monthly on the 1st, a salary of $4,200; Sunday 2026-11-01 is paid Friday 2026-10-30. Read that Friday at 30 days:
  // Oct 1 and Oct 30 against Sep 1, 2/1; $8,400 against $4,200, less $4,200: ±$0 (as money: 1/1 and +$4,200). From
  // Saturday: Oct 30 against Oct 1, 1/1, ±$0
  const firsts = [];
  for (let i = 13; i >= 0; i--) firsts.push(fridayBefore(new Date(Date.UTC(2026, 10 - i, 1)).toISOString().slice(0, 10)));
  const paid = firsts[firsts.length - 1];
  assert.equal(paid, '2026-10-30');
  {
    const s = bankRecord();
    for (const day of firsts) row(s, day, 420000, PAYROLL);
    for (const [k, t] of [at(2026, 10, 30), at(2026, 10, 31), at(2026, 11, 1), at(2026, 11, 2)].entries()) {
      refresh(s, t);
      const tx = txOf(s, PAYROLL, paid);
      const on = 'monthly, ' + addDays(paid, k);
      assert.equal(streamOf(s).cadence, 'monthly', on + ': its cadence');
      assert.deepEqual(readIo(s, tx.streamId, t, 30), k === 0 ? [2, 1, 0] : [1, 1, 0], on + ': 30 days, the Friday paycheck a payday');
      assert.equal(streamOf(s).anchor, paid, on + ': the last payday is that Friday');
      assert.equal(kindOf(s, tx, t), 'payday', on + ': the rule reads it as the payday');
    }
  }
  // an hourly payroll twice a month ($1,400 to $2,600, not steady in amount): its Friday paycheck is the payday by
  // Monday at the latest (the day after its calendar day). 30 days on Monday: Oct 30 ($2,500) and Nov 13 ($1,700)
  // against Sep 30 ($2,200) and Oct 15 ($1,500), 2/2: +$500
  {
    const s = bankRecord();
    halfMonths('2025-12-01', friday).forEach((day, k) => row(s, day, turn[k % 8], PAYROLL));
    refresh(s, NOW);
    const tx = txOf(s, PAYROLL, friday);
    assert.equal(tx.amount, 170000, 'the Friday paycheck, $1,700');
    assert.deepEqual(readIo(s, tx.streamId, NOW, 30), [2, 2, 50000], 'hourly twice a month, Monday: the Friday paycheck a payday');
    assert.equal(streamOf(s).anchor, friday, 'hourly twice a month, Monday: the last payday');
    assert.equal(kindOf(s, tx, NOW), 'payday', 'hourly twice a month, Monday: the rule reads it as the payday');
  }
  // and monthly on the 1st ($2,800 to $5,200): its paycheck of Friday Oct 30 ($2,800) is the payday by Monday Nov 2.
  // 30 days that Monday: Oct 30 against Oct 1 ($5,200), 1/1: -$2,400
  {
    const s = bankRecord();
    firsts.forEach((day, k) => row(s, day, 2 * turn[(firsts.length - 1 - k) % 8], PAYROLL));
    const t = at(2026, 11, 2);
    refresh(s, t);
    const tx = txOf(s, PAYROLL, paid);
    assert.equal(tx.amount, 280000, 'the Friday paycheck, $2,800');
    assert.deepEqual(readIo(s, tx.streamId, t, 30), [1, 1, -240000], 'hourly monthly, Monday: the Friday paycheck a payday');
    assert.equal(streamOf(s).anchor, paid, 'hourly monthly, Monday: the last payday');
    assert.equal(kindOf(s, tx, t), 'payday', 'hourly monthly, Monday: the rule reads it as the payday');
  }
});

test('3b N5 (J8): an every-14-days payroll stays every 14 days when an extra splits a gap, where the fit on every deposit day reads twice a month', () => {
  // No case of the harness holds it; the shape is risk 5's (owner's fuzz seed 5025): the two cadences' windows overlap.
  // $2,100 every 14 days, the latest 6 days ago; the paycheck of 62 days ago was paid 3 days early (gaps of 11 and 17
  // days), and a $600 extra lands 13 days ago, halfway between two paychecks (two gaps of 7). Of the 12 gaps between
  // the newest 13 deposit days, 8 fit every 14 days (12 to 16 days: under 3 in 4) and 9 fit twice a month (13 to 17),
  // so the fit on every deposit day reads twice a month and counts down to the 25th. The rule reads the paydays' own
  // rhythm: every 14 days, the next payday 8 days on, the extra money beside the control's paydays (2/2 and 6/7, its
  // paycheck fewer left out at $2,100): +$600 at 30 and 90 days.
  const s = bankRecord();
  for (let n = 6; n <= 300; n += 14) row(s, addDays(TODAY, -(n === 62 ? 65 : n)), 210000, PAYROLL);
  row(s, addDays(TODAY, -13), 60000, PAYROLL);
  for (const k of [0, 5]) {
    const t = NOW + k * DAY;
    refresh(s, t);
    const st = streamOf(s);
    assert.equal(st.cadence, 'biweekly', k + ' days on: every 14 days');
    assert.equal(st.anchor, addDays(TODAY, -6), k + ' days on: the last payday');
    assert.ok(isPay(s, txOf(s, PAYROLL), t), k + ' days on: pay');
    assert.deepEqual(clockOf(s, t), [addDays(TODAY, 8), null], k + ' days on: the next payday on its rhythm');
    if (k !== 0) continue;
    assert.deepEqual(readIo(s, st.id, t, 30), [2, 2, 60000], '30 days: the extra is money');
    assert.deepEqual(readIo(s, st.id, t, 90), [6, 7, 60000], '90 days: the extra is money');
    assert.equal(kindOf(s, txOf(s, PAYROLL, addDays(TODAY, -13)), t), 'money', 'the rule reads the extra as money');
    assert.equal(kindOf(s, txOf(s, PAYROLL, addDays(TODAY, -65)), t), 'payday', 'and the paycheck paid 3 days early as a payday');
  }
});

test('3b N8 (case 49): a payroll that stopped stays stopped: a $5,000 lump 50 days after its last paycheck is money, and the stream lapses', () => {
  const s = bankRecord();
  payroll(s, { latest: 60, back: 360 });
  // 20 days after the last paycheck the payroll is still pay, its payday awaited (the case's read 40 days back)
  const then = at(2026, 10, 7);
  refresh(s, then);
  assert.ok(isPay(s, txOf(s, PAYROLL), then), '40 days ago: still pay');
  assert.deepEqual(clockOf(s, then), [addDays(TODAY, -40), addDays(TODAY, -46)], '40 days ago: its payday awaited');
  // the lump lands 10 days ago, 50 days after the last paycheck (over 1.6 periods): money, no payday, no pay
  row(s, addDays(TODAY, -10), 500000, PAYROLL);
  refresh(s, NOW);
  const st = streamOf(s);
  assert.equal(st.anchor, addDays(TODAY, -60), 'the last payday is the last paycheck');
  assert.equal(st.active, false, 'lapsed');
  assert.ok(!isPay(s, txOf(s, PAYROLL)), 'no pay');
  assert.deepEqual(clockOf(s), [null, null], 'no payday to count down to');
  assert.equal(earnedSince(s, st.id), null, 'no pay earned');
  // the case's figures: money against money, no payday counted. 30 days: the lump alone, +$5,000. 90 days: three
  // paychecks and the lump, $11,300, against six paychecks, $12,600: -$1,300
  assert.deepEqual(readIo(s, st.id, NOW, 30), [0, 0, 500000], '30 days: +$5,000 (0/0)');
  assert.deepEqual(readIo(s, st.id, NOW, 90), [0, 0, -130000], '90 days: -$1,300 (0/0)');
  assert.equal(kindOf(s, txOf(s, PAYROLL, addDays(TODAY, -10))), 'money', 'the rule reads the lump as money');
});

test('3b N4: a bonus paid on payday as a second deposit is money; the payday counts once and keeps its mean', () => {
  // Case 41's shape on the $2,100 payroll: a $1,500 bonus on the payday of 20 days ago. The paycheck is the nearest the
  // usual amount, and the stream does not pay in parts, so the bonus is money: +$1,500 beside 2/2 and 6/7
  const s = bankRecord();
  payroll(s);
  row(s, addDays(TODAY, -20), 150000, PAYROLL, { n: 2 });
  refresh(s, NOW);
  const id = txOf(s, PAYROLL).streamId;
  assert.deepEqual(readIo(s, id, NOW, 30), [2, 2, 150000], '30 days: its money');
  assert.deepEqual(readIo(s, id, NOW, 90), [6, 7, 150000], '90 days: its money, the mean a payday still $2,100');
  const that = s.txs.filter((tx) => tx.raw === PAYROLL && tx.day === addDays(TODAY, -20));
  assert.deepEqual(that.map((tx) => tx.amount + ' ' + kindOf(s, tx)).sort(), ['150000 money', '210000 payday'], 'the paycheck is the payday, the bonus money');
});

// The design words this "reads as f414276", which cannot be met to the letter: f414276 fits no cadence on two deposits a
// day, so the payer is not pay there (In and out compares it as money: ±$0 at 30 days, -$2,100 at 90). Section 2's rule
// stands: the stream pays in parts, every deposit of every payday since the floor is its payday, the first payday's too,
// and the cadence, the steadiness and the take-home are read on the paydays, one a day
test('3b N4: a payroll paid in two deposits to one account every payday is pay, both parts counted from its first payday; it counts each payday once, its take-home is both parts, and the pay earned starts again once a payday', async () => {
  // the same payroll paid in one deposit is the control: every figure of the app reads the two alike
  const build = (inParts, { latest = 6, back = 300, to = TODAY } = {}) => {
    const s = bankRecord();
    row(s, addDays(TODAY, -back), -500, 'CORNER MARKET 0042', { account: 'acc_card' });   // the record's first day
    for (let d = addDays(TODAY, -latest); d >= addDays(TODAY, -back); d = addDays(d, -14)) {
      if (d > to) continue;
      row(s, d, inParts ? 160000 : 210000, PAYROLL);
      if (inParts) row(s, d, 50000, PAYROLL, { n: 2 });
    }
    return s;
  };
  const s = build(true);
  refresh(s, NOW);
  const id = txOf(s, PAYROLL).streamId;
  assert.ok(isPay(s, txOf(s, PAYROLL)), 'pay');
  assert.equal(streamOf(s).cadence, 'biweekly', 'every 14 days');
  // the steadiness and the take-home read each payday at its whole amount, $2,100, not one of its parts
  assert.deepEqual([streamOf(s).amount, streamOf(s).accrue, streamOf(s).anchor], [210000, true, addDays(TODAY, -6)], 'take-home is the whole payday, and it accrues');
  assert.deepEqual(readIo(s, id, NOW, 30), [2, 2, 0], '30 days: 2 paydays against 2');
  assert.deepEqual(readIo(s, id, NOW, 90), [6, 7, 0], '90 days: 6 against 7, the payday fewer left out at $2,100');
  const parts = s.txs.filter((tx) => tx.raw === PAYROLL);
  assert.equal(parts.length, 44, '22 paydays of two deposits');
  assert.deepEqual(parts.filter((tx) => kindOf(s, tx) !== 'payday').map((tx) => tx.day), [], 'both deposits of every payday since the floor, from the first');
  // two paydays on, day by day as the bank reports them: the live number, the pay earned, the clock and In and out are
  // the control's, so a payday of two deposits starts the pay earned again once, at the whole amount
  const grow = (inParts) => {
    const st = build(inParts);
    refresh(st, NOW);
    const figures = [];
    for (let k = 1; k <= 29; k++) {
      const day = addDays(TODAY, k);
      const t = NOW + k * DAY;
      if ((k + 6) % 14 === 0) {
        row(st, day, inParts ? 160000 : 210000, PAYROLL);
        if (inParts) row(st, day, 50000, PAYROLL, { n: 2 });
      }
      refresh(st, t);
      const one = streamOf(st);
      const [line] = makeLedger(st, t).position().receivables;
      figures.push([day, live(st, t), line.since, line.daily, ...clockOf(st, t), one.anchor, one.amount, ...readIo(st, one.id, t, 30), ...readIo(st, one.id, t, 90)].join(' '));
    }
    return figures;
  };
  const inTwo = grow(true);
  assert.deepEqual(inTwo, grow(false), 'each of the next 29 days reads as the same pay in one deposit');
  assert.equal(new Set(inTwo.map((line) => line.split(' ')[2])).size, 3, 'over three paydays');
  // a new payroll paid this way: no pay before its third payday, pay from it with both deposits of all three
  const young = build(true, { latest: 0, back: 100, to: addDays(TODAY, -56) });
  for (const back of [56, 42, 28, 14, 0]) {
    const t = NOW - back * DAY;
    if (back < 56) { row(young, addDays(TODAY, -back), 160000, PAYROLL); row(young, addDays(TODAY, -back), 50000, PAYROLL, { n: 2 }); }
    refresh(young, t);
    assert.ok(isPay(young, txOf(young, PAYROLL), t), back + ' days back: pay');
    assert.ok(young.txs.filter((tx) => tx.raw === PAYROLL).every((tx) => kindOf(young, tx, t) === 'payday'), back + ' days back: every deposit a payday');
  }
  const third = build(true, { latest: 28, back: 90 });
  third.txs = third.txs.filter((tx) => tx.raw !== PAYROLL || tx.day >= addDays(TODAY, -42));
  refresh(third, NOW - 28 * DAY);
  assert.ok(!isPay(third, txOf(third, PAYROLL), NOW - 28 * DAY), 'two paydays: no rhythm yet');
  row(third, addDays(TODAY, -14), 160000, PAYROLL);
  row(third, addDays(TODAY, -14), 50000, PAYROLL, { n: 2 });
  refresh(third, NOW - 14 * DAY);
  assert.deepEqual([streamOf(third).cadence, streamOf(third).amount, streamOf(third).accrue], ['biweekly', 210000, true], 'the third payday: pay, at both parts');
  assert.ok(third.txs.filter((tx) => tx.raw === PAYROLL).every((tx) => kindOf(third, tx, NOW - 14 * DAY) === 'payday'), 'and all six deposits its paydays');
  // a device that joins with 75 days moves the floor into the record: both read every part from there on
  const a = deviceOf(s, () => NOW);
  const joined = build(true, { back: 75 });
  refresh(joined, NOW);
  const b = deviceOf(joined, () => NOW + MIN);
  await settle([a, b], memory());
  for (const d of [a, b]) {
    refresh(d.state, NOW + 2 * MIN);
    assert.equal(floorOf(d.state), addDays(TODAY, -75));
    const since = d.state.txs.filter((tx) => tx.raw === PAYROLL && tx.day >= addDays(TODAY, -75));
    assert.equal(since.length, 10);
    assert.ok(since.every((tx) => kindOf(d.state, tx, NOW + 2 * MIN) === 'payday'), 'both parts of the five paydays since the floor');
    assert.deepEqual([streamOf(d.state).cadence, streamOf(d.state).amount, streamOf(d.state).anchor], ['biweekly', 210000, addDays(TODAY, -6)]);
  }
});

test('3b N6: the owner\'s kind of payroll (Thursday 3 periods in 4, else Friday): a $1,500 bonus, a $150 correction and an $86.40 refund on days of their own are money, and move neither the last payday nor the countdown', () => {
  // Cases 38 to 40 hold one each; here all three sit in the last 30 days (a Tuesday 13 days ago, a Tuesday 27 days ago,
  // a Monday 7 days ago), none on a landing day and none like a paycheck paid late. The control reads ±$0 with 2/2
  // and 7/6, so the change is their money: $1,500 + $150 + $86.40 = $1,736.40 at 30 and 90 days
  const s = bankRecord();
  thursdayPayroll(s);
  const extras = [[-13, 150000], [-27, 15000], [-7, 8640]];
  for (const [ago, cents] of extras) row(s, addDays(TODAY, ago), cents, PAYROLL);
  refresh(s, NOW);
  const st = streamOf(s);
  assert.deepEqual(readIo(s, st.id, NOW, 30), [2, 2, 173640], '30 days: their money');
  assert.deepEqual(readIo(s, st.id, NOW, 90), [7, 6, 173640], '90 days: their money');
  assert.equal(st.cadence, 'biweekly', 'every 14 days');
  assert.equal(st.anchor, addDays(TODAY, -4), 'the last payday is Thursday\'s paycheck');
  assert.equal(earnedSince(s, st.id), addDays(TODAY, -4), 'the pay earned runs from it');
  assert.deepEqual(clockOf(s), [addDays(TODAY, 10), null], 'the countdown on the next Thursday');
  for (const [ago, cents] of extras) assert.equal(kindOf(s, txOf(s, PAYROLL, addDays(TODAY, ago))), 'money', cents + ': the rule reads it as money');
  // filed to a Steady pay source, the row that holds them and All earned read the same
  const job = makeInlet(s, { name: 'Day job', kind: 'steady' }, NOW, nid());
  assert.ok(fileQueueItem(s, { intoKey: merchantKeyOf(txOf(s, PAYROLL).mkey) }, job, NOW + MIN));
  for (const days of [30, 90]) {
    const sec = moneyInBySource(s, NOW, days);
    assert.equal(sec.rows.find((r) => r.id === job).change, 173640, days + ': Day job holds them as money');
    assert.equal(sec.earned.change, 173640, days + ': All earned');
  }
});

test('3b N7 (P9): three extras in the newest 13 deposits never end the pay stream: a bonus, a correction and a refund', () => {
  // $2,100 every 14 days, the latest 6 days ago; a $5,000 bonus 10 days ago, a $150 correction 45 days ago, an $80
  // refund 73 days ago, each on a day of its own. 30 days: the bonus now, the correction before: +$4,850 beside 2/2.
  // 90 days: all three now: +$5,230 beside 6/7 (the paycheck fewer left out at $2,100)
  const s = bankRecord();
  payroll(s);
  for (const [ago, cents] of [[-10, 500000], [-45, 15000], [-73, 8000]]) row(s, addDays(TODAY, ago), cents, PAYROLL);
  refresh(s, NOW);
  const st = streamOf(s);
  assert.equal(st.cadence, 'biweekly', 'the cadence is read on the paydays');
  assert.equal(st.accrue, true, 'it accrues');
  assert.equal(st.amount, 210000, 'take-home is the paycheck');
  assert.equal(st.anchor, addDays(TODAY, -6), 'the last payday is the last paycheck');
  assert.ok(isPay(s, txOf(s, PAYROLL)), 'a pay stream');
  assert.deepEqual(clockOf(s), [addDays(TODAY, 8), null], 'the next payday on its rhythm');
  assert.deepEqual(readIo(s, st.id, NOW, 30), [2, 2, 485000], '30 days');
  assert.deepEqual(readIo(s, st.id, NOW, 90), [6, 7, 523000], '90 days');
  // the steadiness reads the payday deposits: a fourth and a fifth extra among the newest 13 deposits (9 and 8 of 13
  // within 15% of the paycheck, under 3 in 4) still leave a steady payroll that accrues
  for (const more of [[[-100, 120000]], [[-100, 120000], [-31, 30000]]]) {
    const r = bankRecord();
    payroll(r);
    for (const [ago, cents] of [[-10, 500000], [-45, 15000], [-73, 8000], ...more]) row(r, addDays(TODAY, ago), cents, PAYROLL);
    refresh(r, NOW);
    const one = streamOf(r);
    assert.deepEqual([one.cadence, one.accrue, one.amount, one.anchor], ['biweekly', true, 210000, addDays(TODAY, -6)], (3 + more.length) + ' extras in the newest 13: steady on its paydays');
    assert.deepEqual(clockOf(r), [addDays(TODAY, 8), null], (3 + more.length) + ' extras: the next payday');
  }
  // and so does the take-home: two bonuses after the newest paycheck ($4,000 and $5,000: the median of the newest three
  // deposits is a bonus) leave it the paycheck, and the last payday the paycheck's day
  const b = bankRecord();
  payroll(b);
  row(b, addDays(TODAY, -4), 400000, PAYROLL);
  row(b, addDays(TODAY, -2), 500000, PAYROLL);
  refresh(b, NOW);
  assert.deepEqual([streamOf(b).amount, streamOf(b).anchor, streamOf(b).accrue], [210000, addDays(TODAY, -6), true], 'two bonuses after the newest paycheck: take-home and the last payday are the paycheck\'s');
  assert.deepEqual(clockOf(b), [addDays(TODAY, 8), null], 'two bonuses after the newest paycheck: the countdown');
  assert.equal(inAndOut(b, NOW, 30).in.change, 900000, 'and both are money: +$9,000');
});

test('3b N9: a pay split between two accounts carries each stream\'s account, and a second payroll begun 40 days ago is new pay at 90 days and like with like at 30', () => {
  // $1,600 into checking and $500 into savings every 14 days, the latest 2 days ago, 300 days deep; a second payroll of
  // $1,500 12, 26 and 40 days ago. 30 days: the split 2 paydays against 3 in each account (the payday fewer left out at
  // $1,600 and at $500), the second payroll 2 against 1 (its extra one left out at $1,500): $7,200 against $7,800, plus
  // $2,100, less $1,500: ±$0. 90 days: the split 7 against 6 in each account, the second payroll 3 against none, 258 days
  // after the floor: new pay, nothing left out: $19,200 against $12,600, less $2,100: +$4,500
  const SECOND = 'HARBOR LIGHT CAFE PAYROLL PPD ID: 7781';
  const s = bankRecord();
  payroll(s, { latest: 2, cents: 160000 });
  payroll(s, { latest: 2, cents: 50000, account: 'acc_sav' });
  for (const ago of [12, 26, 40]) row(s, addDays(TODAY, -ago), 150000, SECOND);
  refresh(s, NOW);
  const chk = txOf(s, PAYROLL, null, 'acc_chk').streamId;
  const sav = txOf(s, PAYROLL, null, 'acc_sav').streamId;
  const second = txOf(s, SECOND).streamId;
  assert.ok(chk && sav && chk !== sav, 'the split pay is two streams, one an account');
  const entry = (io, id) => io.paydays.streams.find((x) => x.id === id);
  const io30 = inAndOut(s, NOW, 30);
  assert.deepEqual(entry(io30, chk), { id: chk, name: entry(io30, chk).name, now: 2, before: 3, extra: -1, left: -160000, accountId: 'acc_chk' }, '30 days: the checking stream, with its account');
  assert.deepEqual(entry(io30, sav), { id: sav, name: entry(io30, chk).name, now: 2, before: 3, extra: -1, left: -50000, accountId: 'acc_sav' }, '30 days: the savings stream, the same name, with its account');
  assert.deepEqual(entry(io30, second), { id: second, name: entry(io30, second).name, now: 2, before: 1, extra: 1, left: 150000 }, '30 days: the second payroll paid before: like with like, no account, not new');
  assert.equal(io30.in.change, 0, '30 days: ±$0');
  assert.deepEqual([io30.paydays.now, io30.paydays.before, io30.paydays.left], [6, 7, -60000], '30 days: the counts and what is left out');
  const io90 = inAndOut(s, NOW, 90);
  assert.deepEqual([entry(io90, chk).accountId, entry(io90, sav).accountId, entry(io90, chk).now, entry(io90, chk).before, entry(io90, sav).now, entry(io90, sav).before], ['acc_chk', 'acc_sav', 7, 6, 7, 6], '90 days: the split, each with its account');
  assert.deepEqual(entry(io90, second), { id: second, name: entry(io90, second).name, now: 3, before: 0, extra: 3, left: 0, fresh: true }, '90 days: the second payroll is new pay, nothing left out');
  assert.equal(io90.in.change, 450000, '90 days: +$4,500, the new pay\'s three paychecks');
  // the same payroll into one account only: no stream carries an account
  const one = bankRecord();
  payroll(one, { latest: 2 });
  refresh(one, NOW);
  assert.ok(inAndOut(one, NOW, 90).paydays.streams.every((x) => !('accountId' in x) && !('fresh' in x)), 'one account, paid since the floor: neither key');
  // a weekly payroll of $700 begun 23 days ago on a record 100 days deep: new pay at 30 days (4 paydays against none,
  // 77 days after the floor, nothing left out: +$2,800); at 90 days the floor lies inside the window before: no change
  const young = bankRecord();
  row(young, addDays(TODAY, -100), -500, 'CORNER MARKET 0042', { account: 'acc_card' });   // the record's first day
  for (const ago of [2, 9, 16, 23]) row(young, addDays(TODAY, -ago), 70000, SECOND);
  refresh(young, NOW);
  const io = inAndOut(young, NOW, 30);
  assert.deepEqual(io.paydays.streams.map((x) => [x.now, x.before, x.extra, x.left, x.fresh]), [[4, 0, 4, 0, true]], 'a job begun 23 days ago: new pay at 30 days');
  assert.equal(io.in.change, 280000, 'its four paychecks are the change');
  assert.deepEqual([inAndOut(young, NOW, 90).in.change, inAndOut(young, NOW, 90).paydays.before], [null, null], '90 days: the record does not cover the window before');
  // the rule itself: the first payday on or after the floor inside the period, at least 1.6 of the stream's periods
  // after the floor (a stream first paid sooner after the floor may have paid before it)
  const read = (firstPayday) => ({ firstPayday });
  const monthly = { cadence: 'monthly' };   // 1.6 periods: 48.7 days
  assert.equal(isNewPay(monthly, read('2026-03-19'), '2026-01-30', '2026-03-10'), false, '48 days after the floor: it may have paid before the floor');
  assert.equal(isNewPay(monthly, read('2026-03-20'), '2026-01-30', '2026-03-10'), true, '49 days after the floor, inside the period: new');
  assert.equal(isNewPay(monthly, read('2026-03-20'), '2026-01-30', '2026-03-21'), false, 'first paid before the period: not new');
  assert.equal(isNewPay({ cadence: 'biweekly' }, read('2026-02-21'), '2026-01-30', '2026-02-01'), false, 'every 14 days, 22 days after the floor (under 22.4)');
  assert.equal(isNewPay({ cadence: 'biweekly' }, read('2026-02-22'), '2026-01-30', '2026-02-01'), true, 'every 14 days, 23 days after the floor');
  assert.equal(isNewPay(monthly, undefined, '2026-01-30', '2026-03-10'), false, 'a stream the rule did not read');
  assert.equal(isNewPay(monthly, read('2026-03-20'), null, '2026-03-10'), false, 'no floor known');
});

/* ---- payrolls read through the app, day by day */

test('3b a weekly payroll paid on Mondays, a bank-holiday Monday the Friday before, is pay every day of a real calendar year: detection, the ledger, In and out and the glance file', () => {
  // No other deposit at all: eight bank-holiday Mondays between 2025-05 and 2026-11, each paid 3 days early. Two of them
  // among the newest 13 paychecks leave 8 gaps in 12 within a week's 6 to 8 days: a fit on the paydays' days ends the
  // pay (it did for the build before the rule, on about 3 days in 10), and an every-14-days reading of the same deposits
  // calls half the paychecks money. The countdown stays on Mondays: a holiday's paycheck pays the Monday it came early for
  const EARLY = { '2025-05-26': '2025-05-23', '2025-09-01': '2025-08-29', '2025-10-13': '2025-10-10', '2026-01-19': '2026-01-16', '2026-02-16': '2026-02-13',
    '2026-05-25': '2026-05-22', '2026-09-07': '2026-09-04', '2026-10-12': '2026-10-09' };
  const paydays = [];
  for (let monday = '2025-05-12'; monday <= '2026-11-16'; monday = addDays(monday, 7)) paydays.push({ monday, day: EARLY[monday] || monday });
  const s = bankRecord();
  row(s, '2025-05-12', -500, 'CORNER MARKET 0042', { account: 'acc_card' });   // the record's first day, and the floor
  const from = '2025-11-16';
  for (const { day } of paydays) if (day < from) row(s, day, 98400, PAYROLL);
  let days = 0;
  let early = 0;
  for (let today = from; today <= '2026-11-16'; today = addDays(today, 1)) {
    const [y, m, d] = today.split('-').map(Number);
    const t = at(y, m, d);
    for (const { day } of paydays) if (day === today) row(s, day, 98400, PAYROLL);
    refresh(s, t);
    const posted = paydays.filter(({ day }) => day <= today);
    const last = posted[posted.length - 1];
    // detection: one stream, weekly, accruing at the paycheck, its anchor the last payday
    assert.equal(s.streams.length, 1);
    const [stream] = s.streams;
    assert.deepEqual([stream.cadence, stream.accrue, stream.active, stream.amount, stream.anchor], ['weekly', true, true, 98400, last.day], 'detection on ' + today);
    // the ledger: a pay stream, every paycheck a payday, the pay earned from the last, the countdown on the Monday after
    // the one the last paycheck paid, and never a paycheck awaited
    const L = makeLedger(s, t);
    assert.deepEqual(L.payStreams().map((x) => x.id), [stream.id], 'pay on ' + today);
    assert.deepEqual([...L.paydays().get(stream.id).paydays].sort(), s.txs.filter((tx) => tx.raw === PAYROLL).map((tx) => tx.id).sort(), 'every paycheck a payday on ' + today);
    assert.equal(earnedSince(s, stream.id, t), last.day, 'the pay earned on ' + today);
    const next = addDays(last.monday, 7);
    assert.deepEqual(clockOf(s, t), [next, null], 'the countdown on ' + today);
    // In and out: as many paydays as paychecks in each window, and equal paychecks compared like with like: ±$0
    for (const n of [30, 90]) {
      const held = (a, b) => posted.filter(({ day }) => day >= addDays(today, a) && day <= addDays(today, b)).length;
      assert.deepEqual(readIo(s, stream.id, t, n), [held(1 - n, 0), held(1 - 2 * n, -n), 0], 'In and out, ' + n + ' days, on ' + today);
    }
    // the glance file (3.12): the next payday and the 3 after it, a week apart
    assert.deepEqual(exportGlance(s, t, 'device-invented-01').payday, { next, later: [7, 14, 21].map((k) => addDays(next, k)), awaited: null }, 'the glance file on ' + today);
    days += 1;
    if (last.day !== last.monday) early += 1;
  }
  assert.deepEqual([days, early], [366, 50], 'every day of the year, 50 of them after one of five paychecks paid early, up to the next, 10 days on');
});

test('3b a new monthly salary paid on the 25th is monthly from its third paycheck: its take-home is one paycheck a month and its next payday a month on', () => {
  // Friday 04-24 for Saturday the 25th, Friday 05-22 for Memorial Day, Thursday 06-25: 28 and 34 days apart, which fit no
  // cadence by themselves (no pay before the rule until the fourth). The search tried twice a month on the one day of the
  // month there is, counted its slots half a month apart, and read this salary at twice its take-home, paid every two weeks
  const s = bankRecord();
  row(s, '2026-04-10', -500, 'CORNER MARKET 0042', { account: 'acc_card' });
  for (const day of ['2026-04-24', '2026-05-22']) row(s, day, 318000, PAYROLL);
  refresh(s, at(2026, 6, 24));
  assert.ok(!isPay(s, txOf(s, PAYROLL), at(2026, 6, 24)), 'two paychecks: no pay yet');
  row(s, '2026-06-25', 318000, PAYROLL);
  for (const [m, d, next] of [[6, 25, '2026-07-25'], [7, 8, '2026-07-25'], [7, 24, '2026-07-25']]) {
    const t = at(2026, m, d);
    refresh(s, t);
    const stream = streamOf(s);
    assert.deepEqual([stream.cadence, stream.amount, stream.accrue, stream.anchor], ['monthly', 318000, true, '2026-06-25'], 'detection on ' + m + '/' + d);
    const L = makeLedger(s, t);
    const [line] = L.position().receivables;
    assert.equal(line.daily, Math.round(318000 / (365.25 / 12)), 'a month of pay earned is one paycheck');
    assert.deepEqual(clockOf(s, t), [next, null], 'the next payday a month after the last');
    assert.deepEqual(exportGlance(s, t, 'device-invented-01').payday.later, ['2026-08-25', '2026-09-25', '2026-10-25'], 'and a month apart after it');
  }
});

test('3b an hourly payroll whose schedule moves a week stays pay: its last payday, its countdown and In and out follow the new days', () => {
  // every 14 days, $896 to $2,394 by the hours worked, then 21 days between two paychecks and every 14 days again. Read on
  // each of the 90 days after the move: as f414276 reads it (every deposit a payday), every figure on the paychecks. The
  // rule held an hourly paycheck late in its period to a salary's 15%: these were money, the last payday stayed the one
  // before the move, and after 1.6 periods the payroll read as stopped with a paycheck every 14 days
  const hours = [118, 64, 152, 90, 171, 73, 139, 101, 160, 82, 127, 66, 148, 95, 131, 78];
  const paychecks = [];
  let day = addDays(TODAY, -400);
  for (let k = 0; day <= TODAY; k++) { paychecks.push([day, hours[k % 16] * 1400]); day = addDays(day, k === 21 ? 21 : 14); }
  const moved = paychecks[22][0];
  assert.equal(moved, addDays(TODAY, -85));
  const s = bankRecord();
  for (const [d, cents] of paychecks) if (d < moved) row(s, d, cents, PAYROLL);
  for (let k = 0; k <= 85; k++) {
    const today = addDays(moved, k);
    const t = NOW - (85 - k) * DAY;
    for (const [d, cents] of paychecks) if (d === today) row(s, d, cents, PAYROLL);
    refresh(s, t);
    const stream = streamOf(s);
    const posted = paychecks.filter(([d]) => d <= today);
    const last = posted[posted.length - 1][0];
    assert.ok(isPay(s, txOf(s, PAYROLL), t), 'pay on ' + today);
    assert.deepEqual([stream.cadence, stream.active, stream.anchor], ['biweekly', true, last], 'detection on ' + today);
    assert.deepEqual(makeLedger(s, t).position().lapsedPay, [], 'not a pay that stopped, on ' + today);
    assert.deepEqual(clockOf(s, t), [addDays(last, 14), null], 'the countdown on ' + today);
    for (const n of [30, 90]) {
      const within = (a, b) => posted.filter(([d]) => d >= addDays(today, a) && d <= addDays(today, b));
      const cents = (list) => list.reduce((sum, [, c]) => sum + c, 0);
      const [now, was] = [within(1 - n, 0), within(1 - 2 * n, -n)];
      assert.deepEqual(readIo(s, stream.id, t, n), [now.length, was.length, cents(now) - cents(was) - Math.round((now.length - was.length) * (cents(now) / now.length))], n + ' days on ' + today);
    }
  }
});

/**
 * One payer's labelled deposits ([day, dollars, whether it is a paycheck]) read through the app on every day from `from`,
 * as the bank posts them, on a record that begins on `floor`: every paycheck a payday and every other deposit money, the
 * last paycheck the pay's last day, and In and out's change over 30 and 90 days the one of those labels. With no paycheck
 * among them the payer is no pay, and its deposits all count as they came. `stopped`: the pay has ended by then: it is
 * no pay any more, so its deposits count as they came, and the app names its last paycheck's day while the stream is active.
 */
function readsDaily(name, { floor, deposits, from, cadence = null, stopped = false, raw = PAYROLL }) {
  const s = bankRecord();
  row(s, floor, -1200, 'CORNER GROCER');
  const all = deposits.map(([day, dollars, paycheck]) => ({ day, cents: Math.round(dollars * 100), paycheck })).sort((a, b) => (a.day < b.day ? -1 : 1));
  const sum = (list) => list.reduce((total, d) => total + d.cents, 0);
  let posted = [];
  for (let today = from; today <= TODAY; today = addDays(today, 1)) {
    const t = NOW - Math.abs(diffDays(today, TODAY)) * DAY;
    const at = name + ', on ' + today;
    for (const d of all.slice(posted.length)) if (d.day <= today) { row(s, d.day, d.cents, raw); posted = [...posted, d]; }
    refresh(s, t);
    const pay = posted.filter((d) => d.paycheck);
    const stream = streamOf(s, raw);
    const position = makeLedger(s, t).position();
    if (cadence === null) {
      assert.deepEqual(makeLedger(s, t).payStreams(), [], at + ': no pay');
    } else {
      const last = pay[pay.length - 1].day;
      assert.deepEqual([stream.cadence, stream.anchor], [cadence, last], at + ': its rhythm and its last payday');
      assert.equal(makeLedger(s, t).payStreams().length, stopped ? 0 : 1, at + ': whether it is pay');
      assert.deepEqual(position.lapsedPay.map((one) => one.since), stopped && stream.active ? [last] : [], at + ': whether it has stopped');
      const money = s.txs.filter((tx) => tx.raw === raw && kindOf(s, tx, t) === 'money').map((tx) => tx.day + ' ' + tx.amount).sort();
      assert.deepEqual(money, posted.filter((d) => !d.paycheck).map((d) => d.day + ' ' + d.cents).sort(), at + ': the deposits that are money');
    }
    for (const days of [30, 90]) {
      if (addDays(today, 1 - 2 * days) < floor) continue;
      const within = (list, a, b) => list.filter((d) => d.day >= addDays(today, a) && d.day <= addDays(today, b));
      const [now, was] = [within(posted, 1 - days, 0), within(posted, 1 - 2 * days, -days)];
      const [paidNow, paidWas] = [within(pay, 1 - days, 0), within(pay, 1 - 2 * days, -days)];
      const level = paidNow.length ? sum(paidNow) / paidNow.length : paidWas.length ? sum(paidWas) / paidWas.length : 0;
      const leftOut = stopped ? 0 : Math.round((paidNow.length - paidWas.length) * level);
      assert.equal(inAndOut(s, t, days).in.change, sum(now) - sum(was) - leftOut, at + ': money in over ' + days + ' days');
    }
  }
}

/** `count` paychecks of `dollars` every `step` days from a day on, labelled for readsDaily. */
const paychecks = (from, step, count, dollars) => Array.from({ length: count }, (_, k) => [addDays(from, k * step), dollars, true]);

test('3b a new payer of no rhythm is no pay in the app, in its first weeks and through its first year', () => {
  const visits = [['2026-09-01', 249.26], ['2026-09-02', 287.24], ['2026-09-10', 178.81], ['2026-09-17', 274], ['2026-09-22', 86.55], ['2026-09-28', 286.54], ['2026-10-05', 230.38], ['2026-10-07', 150]];
  readsDaily('8 deposits in 5 weeks', { floor: '2026-01-20', deposits: visits, from: '2026-10-07' });
  const twice = [];
  for (let k = 0; k < 42; k++) for (const day of [addDays('2026-02-03', 7 * k), addDays('2026-02-06', 7 * k)]) if (day <= TODAY && !(day > addDays('2026-02-03', 7 * k) && [2, 7, 11, 16, 22, 27, 33].includes(k))) twice.push([day, 120]);
  readsDaily('$120 every Tuesday and most Fridays', { floor: '2026-01-20', deposits: twice, from: '2026-08-01' });
});

test('3b a steady payroll whose days move a week stays pay in the app: with three weeks\' pay first, with a raise, or after 5 paychecks on record', () => {
  readsDaily('$3,150 for three weeks', { floor: '2025-12-20', deposits: [...paychecks('2026-01-08', 14, 16, 2100), ['2026-08-27', 3150, true], ...paychecks('2026-09-10', 14, 5, 2100)], from: '2026-08-27', cadence: 'biweekly' });
  readsDaily('a 20% raise', { floor: '2025-12-20', deposits: [...paychecks('2026-01-08', 14, 14, 2100), ...paychecks('2026-07-30', 14, 8, 2520)], from: '2026-07-30', cadence: 'biweekly' });
  readsDaily('5 paychecks before the move', { floor: '2026-03-30', deposits: [...paychecks('2026-04-02', 14, 5, 2100), ...paychecks('2026-06-18', 14, 11, 2100)], from: '2026-07-02', cadence: 'biweekly' });
});

test('3b a weekly paycheck 4 days late is a payday in the app, that day and after the next one', () => {
  const fridays = paychecks('2026-01-02', 7, 46, 1000).map(([day, ...rest]) => [day === '2026-08-07' ? '2026-08-11' : day, ...rest]);
  readsDaily('$1,000 every Friday', { floor: '2025-12-20', deposits: fridays, from: '2026-08-11', cadence: 'weekly' });
});

test('3b a paycheck paid a week early, or a working day early before a long weekend, is a payday in the app from the day it lands', () => {
  const early = paychecks('2026-01-08', 14, 23, 2480).map(([day, ...rest]) => [day === '2026-08-06' ? '2026-07-30' : day, ...rest]);
  readsDaily('$2,480 every 14 days, once a week early', { floor: '2025-12-20', deposits: early, from: '2026-07-30', cadence: 'biweekly' });
  // the 25th of May is a holiday Monday: paid the Thursday before, and stopped for no day of June
  const monthly = ['01-23', '02-25', '03-25', '04-24', '05-21', '06-25', '07-24', '08-25', '09-25', '10-23'].map((day) => ['2026-' + day, 3767, true]);
  readsDaily('$3,767 on the 25th', { floor: '2025-12-20', deposits: monthly, from: '2026-05-21', cadence: 'monthly' });
  // the same with four paychecks on record: one early among so few ends nothing
  readsDaily('$3,767 on the 25th, since February', { floor: '2026-02-21', deposits: monthly.slice(1), from: '2026-05-21', cadence: 'monthly' });
  // a week early with a bonus in it: a payday once its own period is over
  const bonus = early.map(([day, dollars, paycheck]) => [day, day === '2026-07-30' ? dollars + 500 : dollars, paycheck]);
  readsDaily('$2,480 every 14 days, once a week early with a bonus', { floor: '2025-12-20', deposits: bonus, from: '2026-08-10', cadence: 'biweekly' });
});

test('3b a payroll that ended stays ended in the app: the last payout is money on every day it can land', () => {
  const pay = paychecks('2026-01-02', 14, 17, 2100);
  assert.equal(pay[16][0], '2026-08-14');
  for (const after of [28, 31, 45, 56]) readsDaily('$5,000 ' + after + ' days after the last paycheck', { floor: '2025-12-20', deposits: [...pay, [addDays('2026-08-14', after), 5000]], from: addDays('2026-08-14', after), cadence: 'biweekly', stopped: true });
});

test('3b a payer that deposits often on no rhythm is no pay beside a payroll: no payday of it, nothing left out of In and out, as before the rule', () => {
  // card payouts every weekday ($80 to $300) and cash-outs on 3 days in 7 ($50 to $250), beside $2,100 every 14 days. The
  // search for a cadence read a weekly pay in the payouts and a twice-a-month one in the cash-outs, and left most of
  // their money out of In and out's change, or put it back, as paydays more or fewer. Read on every day of the last 30
  const s = bankRecord();
  payroll(s);
  let x = 20261116;
  const draw = () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
  const others = [];
  for (let k = 300; k >= 0; k--) {
    const day = addDays(TODAY, -k);
    if (![0, 6].includes(new Date(day + 'T12:00:00Z').getUTCDay())) others.push([day, 8000 + Math.round(draw() * 22000), PAYOUTS]);
    if (draw() < 3 / 7) others.push([day, 5000 + Math.round(draw() * 20000), CASHOUT]);
  }
  for (const [day, cents, raw] of others) if (day <= addDays(TODAY, -30)) row(s, day, cents, raw);
  for (let k = 30; k >= 0; k--) {
    const today = addDays(TODAY, -k);
    const t = NOW - k * DAY;
    if (k < 30) for (const [day, cents, raw] of others) if (day === today) row(s, day, cents, raw);
    // the payroll's own rows of the days to come are not on the record yet
    const held = clone(s);
    held.txs = held.txs.filter((tx) => tx.day <= today);
    refresh(held, t);
    assert.deepEqual(payNames(held, t), ['Northwind Tooling Payroll|acc_chk'], 'the payroll, and nothing else, is pay on ' + today);
    assert.ok(held.streams.every((one) => one.cadence === null || one.name === 'Northwind Tooling Payroll'), 'no cadence read in the others on ' + today);
    const money = (raw, a, b) => held.txs.filter((tx) => tx.raw === raw && tx.day >= addDays(today, a) && tx.day <= addDays(today, b)).reduce((n, tx) => n + tx.amount, 0);
    for (const n of [30, 90]) {
      const io = inAndOut(held, t, n);
      const plain = [PAYOUTS, CASHOUT].reduce((sum, raw) => sum + money(raw, 1 - n, 0) - money(raw, 1 - 2 * n, -n), 0);
      assert.equal(io.in.change, plain, n + ' days on ' + today + ': their money, whole');
    }
  }
});

test('3b detection reads every payer from the shared floor: a deeper device reads a payer with fewer than 3 days of deposits since the floor as the shallower one does, and a deposit before the floor moves no reading', async () => {
  // a payroll into checking every 14 days and into savings every 28. Alone, the 300-day device reads both as pay. Beside
  // a device of 45 days the shared floor is 45 days back: the savings deposits since then are two (3 and 31 days ago),
  // fewer than 3 days of deposits, so there is no rhythm to read and no pay stream of them on either device, until the
  // third (PAYDAYS-3B section 12, risk 7); the checking payroll, 4 paychecks since the floor, is pay on both
  const record = (days) => {
    const s = bankRecord();
    for (let d = addDays(TODAY, -3); d >= addDays(TODAY, -days); d = addDays(d, -14)) row(s, d, 180000, PAYROLL);
    for (let d = addDays(TODAY, -3); d >= addDays(TODAY, -days); d = addDays(d, -28)) row(s, d, 30000, PAYROLL, { account: 'acc_sav' });
    refresh(s, NOW);
    return s;
  };
  const streamsOf = (s, t = NOW) => s.streams.map((x) => [x.accountId, x.cadence, x.anchor, x.amount, x.accrue].join(' ')).sort();
  const alone = record(300);
  assert.deepEqual(payNames(alone), ['Northwind Tooling Payroll|acc_chk', 'Northwind Tooling Payroll|acc_sav'], 'alone, the deeper device reads both as pay');
  assert.equal(alone.streams.find((x) => x.accountId === 'acc_sav').cadence, 'monthly', 'alone: the savings payroll, every 28 days');
  const a = deviceOf(record(300), () => NOW);
  const b = deviceOf(record(45), () => NOW + MIN);
  await settle([a, b], memory());
  for (const d of [a, b]) refresh(d.state, NOW + 2 * MIN);
  assert.deepEqual(streamsOf(a.state), streamsOf(b.state), 'after sharing, both devices read the same streams, field for field');
  assert.deepEqual(payNames(a.state, NOW + 2 * MIN), ['Northwind Tooling Payroll|acc_chk'], 'the deeper device: the checking payroll only');
  assert.deepEqual(payNames(b.state, NOW + 2 * MIN), ['Northwind Tooling Payroll|acc_chk'], 'the shallower device: the same');
  assert.equal(a.state.streams.find((x) => x.accountId === 'acc_sav').cadence, null, 'two days of deposits since the floor: no rhythm yet');
  // the deeper device's deposits before the floor stay linked and stay its own: no reading holds them, and its ledger
  // keeps each as a payday for its own history
  const old = a.state.txs.filter((tx) => tx.raw === PAYROLL && tx.accountId === 'acc_chk' && tx.day < addDays(TODAY, -45));
  const reads = makeLedger(a.state, NOW + 2 * MIN).paydays();
  assert.ok(old.length > 15 && old.every((tx) => tx.streamId != null && !reads.get(tx.streamId).paydays.has(tx.id)), 'no reading reaches before the floor');
  assert.equal(reads.get(old[0].streamId).firstPayday, addDays(TODAY, -45), 'the first payday read is the first since the floor');
  // the savings payroll's third deposit since the floor: pay again, on both
  for (const d of [a, b]) {
    row(d.state, addDays(TODAY, 25), 30000, PAYROLL, { account: 'acc_sav' });
    row(d.state, addDays(TODAY, 11), 180000, PAYROLL);
    row(d.state, addDays(TODAY, 25), 180000, PAYROLL);
    refresh(d.state, NOW + 25 * DAY);
  }
  assert.deepEqual(streamsOf(a.state), streamsOf(b.state), '25 days on: the same streams on both');
  assert.deepEqual(payNames(a.state, NOW + 25 * DAY), ['Northwind Tooling Payroll|acc_chk', 'Northwind Tooling Payroll|acc_sav'], '25 days on: the third deposit since the floor makes it pay again');
});

test('3b detection reads a deposit again when its amount changes under the same id (a row that posts at another amount)', () => {
  // the payroll's next paycheck lands 2 days early at its usual $2,150: the payday at once (O1), the last payday today
  const s = fixture(12);
  const early = row(s, TODAY, 215000, PAYROLL, { n: 5 });
  refresh(s, NOW);
  assert.equal(streamOf(s).anchor, TODAY, 'the usual paycheck, paid early: the last payday');
  assert.equal(kindOf(s, early), 'payday');
  // the same row then reads $1,600 (not the usual paycheck): it waits as money, and detection and the ledger say so at once
  early.amount = 160000;
  refresh(s, NOW + MIN);
  assert.equal(streamOf(s).anchor, addDays(TODAY, -12), 'at $1,600 it waits: the last payday is the paycheck before');
  assert.equal(kindOf(s, early, NOW + MIN), 'money');
  early.amount = 215000;
  refresh(s, NOW + 2 * MIN);
  assert.equal(streamOf(s).anchor, TODAY, 'and back');
});

/** The `js/` of an earlier build, from `git archive`, in a folder of its own; null without git or that build. */
function buildAt(commit) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  let dir = null;
  try {
    dir = mkdtempSync(join(tmpdir(), 'networth-' + commit + '-'));
    const tar = execFileSync('git', ['archive', '--format=tar', commit, 'js'], { cwd: root, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    writeFileSync(join(dir, 'old.tar'), tar);
    execFileSync('tar', ['-xf', join(dir, 'old.tar'), '-C', dir]);
    return dir;
  } catch {
    if (dir) rmSync(dir, { recursive: true, force: true });
    return null;
  }
}

test('3b outside the rule\'s reach the ledger reads as before the rule (cba56d2\'s own ledger): a deeper device\'s days before the shared floor, and a ledger made for a day earlier than the record\'s newest deposits', async (t) => {
  const dir = buildAt('cba56d2');
  if (!dir) { t.skip('no git, or a copy without that build'); return; }
  try {
    const before = await import(pathToFileURL(join(dir, 'js', 'model', 'ledger.js')).href);
    // a plain payroll of $1,800 every 14 days: a device of 300 days beside one of 45, so the shared floor is 45 days back
    const make = (back) => { const s = bankRecord(); payroll(s, { latest: 3, back, cents: 180000 }); refresh(s, NOW); return s; };
    const a = deviceOf(make(300), () => NOW);
    const b = deviceOf(make(45), () => NOW + MIN);
    await settle([a, b], memory());
    const now = NOW + 2 * MIN;
    const s = a.state;
    refresh(s, now);
    assert.equal(floorOf(s), addDays(TODAY, -45), 'the shared floor is the shallower device\'s first day');
    const reads = makeLedger(s, now).paydays();
    const paychecks = s.txs.filter((tx) => tx.raw === PAYROLL);
    assert.deepEqual(paychecks.filter((tx) => reads.get(tx.streamId).paydays.has(tx.id)).map((tx) => tx.day).sort(), [-45, -31, -17, -3].map((k) => addDays(TODAY, k)), 'the rule reads the four paychecks since the floor');
    // the deeper device's own history before the floor: each of those days closes as it did before the rule (every
    // deposit there a payday, the pay earned starting again on each)
    // less each day's stock prices, which came after that build and are 0 here: this record holds no brokerage
    const closesOf = (L) => JSON.stringify(L.closes(addDays(TODAY, -250), addDays(TODAY, -50)).map(({ market, ...close }) => { assert.ok(!market); return close; }));
    assert.equal(closesOf(makeLedger(s, now)), closesOf(before.makeLedger(s, now)), 'the 200 days before the floor close as before the rule');
    assert.ok(closesOf(makeLedger(s, now)).length > 5000, 'the closes were read');
    // a ledger made for an earlier day holds deposits dated after its own day: no reading has them, and its clock and
    // its live number read as before the rule
    // less the later paydays the glance file lists (3.12), which came after that build
    const clockThen = (L) => { const { laterPaydays, ...clock } = L.clock(); return clock; };
    const reading = (L) => JSON.stringify([clockThen(L), L.position().live, L.payStreams().map((x) => x.id), L.position().receivables]);
    for (const ago of [1, 4, 5, 10, 18, 20, 33, 40]) {
      const then = now - ago * DAY;
      assert.equal(reading(makeLedger(s, then)), reading(before.makeLedger(s, then)), ago + ' days back: the clock, the live number and the pay earned as before the rule');
    }
    // where the newest paycheck came a day late: the ledger made for the day it was due holds it (dated the day after) as
    // a payday, and so counts down to the payday after it, as before the rule
    const late = bankRecord();
    payroll(late, { latest: 17, back: 300, cents: 180000 });
    row(late, addDays(TODAY, -2), 180000, PAYROLL);
    refresh(late, NOW);
    const due = NOW - 3 * DAY;
    assert.equal(reading(makeLedger(late, due)), reading(before.makeLedger(late, due)), 'the day a late paycheck was due: as before the rule');
    assert.equal(makeLedger(late, due).clock().nextPayday, addDays(TODAY, 11), 'and it counts down to the payday after it');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('3b the ledgers of earlier days read the rule once each: the ones the sweep detector makes at every refresh, one for each of 13 past weeks, leave today\'s reading and their own kept', () => {
  const s = fixture(6);
  row(s, addDays(TODAY, -3), 15000, PAYROLL, { n: 7 });   // a correction, so the rule has something to read as money
  refresh(s, NOW);
  const id = txOf(s, PAYROLL).streamId;
  const readOn = (t) => makeLedger(s, t).paydays().get(id);
  const today = readOn(NOW);
  assert.equal(readOn(NOW), today, 'two ledgers of one day share the reading');
  const weeks = Array.from({ length: 13 }, (_, k) => NOW - 7 * (k + 1) * DAY);
  const first = weeks.map((t) => { makeLedger(s, t).position(); return readOn(t); });
  assert.equal(new Set(first).size, 13, 'a reading for each earlier game day, as of that day');
  assert.ok(first.every((read) => read !== today && read.paydays.size < today.paydays.size), 'each holds the paydays up to its own day');
  // the next refresh makes the same ledgers: every reading is the one already made, and today's is still kept
  assert.deepEqual(weeks.map((t) => readOn(t) === first[weeks.indexOf(t)]), weeks.map(() => true), 'the earlier days\' readings are kept');
  assert.equal(readOn(NOW), today, 'and today\'s after them');
  assert.equal(kindOf(s, txOf(s, PAYROLL, addDays(TODAY, -3))), 'money');
});

test('3b N10: the cost of the rule: detection on a 3-year record within 3 ms of the build before it (cba56d2), and the money page\'s figures within 3 ms; on a new game day, when the rule reads every payer again, its cost stays bounded', async (t) => {
  const dir = buildAt('cba56d2');
  if (!dir) { t.skip('no git, or a copy without that build'); return; }
  try {
    const before = {};
    for (const name of ['detect', 'ledger', 'flows', 'inlets']) before[name] = await import(pathToFileURL(join(dir, 'js', 'model', name + '.js')).href);
    const mine = { detect: { refresh }, ledger: { makeLedger }, flows: { inAndOut }, inlets: { moneyInBySource, depositQueue } };
    // three years: a weekly payroll (156 paychecks) with a bonus and a correction among its newest deposits, so the
    // rule reads it on every cadence; a payroll every 14 days into savings, one twice a month, a monthly stipend, a
    // weekly client; twelve senders who pay now and then on no rhythm (the rule reads each of them on every cadence
    // too, and finds none); three card purchases a day
    const s = bankRecord();
    const back = 3 * 365;
    for (let k = 1; k <= back; k += 7) row(s, addDays(TODAY, -k), 105000, PAYROLL);
    row(s, addDays(TODAY, -10), 500000, PAYROLL, { n: 2 });
    row(s, addDays(TODAY, -45), 15000, PAYROLL, { n: 2 });
    for (let k = 3; k <= back; k += 14) row(s, addDays(TODAY, -k), 62000, 'HARBOR LIGHT CAFE PAYROLL PPD ID: 7781', { account: 'acc_sav' });
    for (const day of halfMonths(addDays(TODAY, -back), TODAY)) row(s, day, 182500, 'LANTERN MILL PAYROLL PPD ID: 3141');
    for (let k = 20; k <= back; k += 30) row(s, addDays(TODAY, -k), 40000, 'NORTHWIND TOOLING STIPEND PPD ID: 4456');
    for (let k = 2; k <= back; k += 7) row(s, addDays(TODAY, -k), 9500 * (1 + (k % 3)), 'WREN ATTLEE DESIGN PPD ID: 6612');
    for (let c = 0; c < 12; c++) {
      for (let k = 1 + c, n = 0; k <= back; k += 4 + ((n * 7 + c * 3) % 19), n++) row(s, addDays(TODAY, -k), 6000 + ((n * 37 + c * 11) % 9) * 1500, 'ORCHARD LANE STUDIO ' + 'ABCDEFGHIJKL'[c] + ' PPD ID: 55' + (10 + c));
    }
    const shops = ['GREENLEAF MARKET #12', 'CORNER CAFE 18', 'METRO TRANSIT FARE', 'HARBOR HARDWARE', 'PINE PHARMACY 3', 'RIVERSIDE BOOKS', 'NORTHSIDE DELI'];
    for (let k = 0; k <= back; k++) for (let j = 0; j < 3; j++) row(s, addDays(TODAY, -k), -(300 + ((k * 131 + j * 977) % 9000)), shops[(k * 7 + j * 3) % shops.length], { account: 'acc_card', n: j });
    refresh(s, NOW);
    assert.ok(s.txs.length > 4500 && s.streams.length >= 17 && makeLedger(s, NOW).payStreams().length >= 4, 'a 3-year record: ' + s.txs.length + ' rows, ' + s.streams.length + ' payers');
    assert.equal(kindOf(s, txOf(s, PAYROLL, addDays(TODAY, -10))), 'money', 'the bonus is read as money, so the rule\'s cadence search runs');
    const json = JSON.stringify(s);
    // the money page's figures for one period, as one render reads them: one ledger, In and out, the sources, the queue
    const page = (M, state, now, days) => {
      const ledger = M.ledger.makeLedger(state, now);
      const io = M.flows.inAndOut(state, now, days, { ledger });
      M.inlets.moneyInBySource(state, now, days, { io, ledger });
      M.inlets.depositQueue(state, now, { ledger });
    };
    const timed = (fn) => { const t0 = performance.now(); fn(); return performance.now() - t0; };
    // every run reads a fresh copy of the record. On the same game day the rule's readings are kept from the run
    // before (detection's by payer and account, the ledger's by stream), as they are between the refreshes and the
    // renders of one day in the app: within 3 ms of the build before. On a new game day each run nothing is kept, as on
    // a day's first refresh and its first render: the rule reads every payer again (about 13 ms more on this record, the
    // payers of no rhythm costing most), which is only held under a bound here, so that it cannot grow unseen
    let day = 0;
    const work = {
      detection: [3, (M) => { const copy = JSON.parse(json); return timed(() => M.detect.refresh(copy, NOW)); }],
      'the money page, 30 days': [3, (M) => timed(() => page(M, s, NOW, 30))],
      'the money page, 90 days': [3, (M) => timed(() => page(M, s, NOW, 90))],
      'the money page, 365 days': [3, (M) => timed(() => page(M, s, NOW, 365))],
      'detection on a new game day': [20, (M) => { const copy = JSON.parse(json); const now = NOW + (day += 1) * DAY; return timed(() => M.detect.refresh(copy, now)); }],
      'the money page on a new game day, 30 days': [20, (M) => { const now = NOW + (day += 1) * DAY; return timed(() => page(M, s, now, 30)); }],
    };
    // the two builds in turn, the best of each: a busy machine adds time to a run and never takes any away, so more runs
    // only bring each best nearer its build's own cost
    for (const [name, [within, run]] of Object.entries(work)) {
      const best = { mine: Infinity, before: Infinity };
      let rounds = 0;
      for (run(mine), run(before); rounds < 4 && !(best.mine - best.before <= within); rounds++) {
        for (let k = 0; k < 9; k++) {
          best.mine = Math.min(best.mine, run(mine));
          best.before = Math.min(best.before, run(before));
        }
      }
      t.diagnostic(name + ': ' + best.mine.toFixed(1) + ' ms, the build before ' + best.before.toFixed(1) + ' ms (the best of ' + 9 * rounds + ' runs each, in turn)');
      assert.ok(best.mine - best.before <= within, name + ': ' + best.mine.toFixed(2) + ' ms against ' + best.before.toFixed(2) + ' ms before the rule, within ' + within + ' ms');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
