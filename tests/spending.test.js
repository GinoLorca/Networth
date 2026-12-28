/**
 * Expenses in two halves: a payment the owner ticks counts once, whatever way it left (the bank's own row, a row they pointed
 * at, cash taken out, or none the bank shows), a month that lacks one says so, and a flexible plan is held against the
 * spending without ever being spending. What the owner said travels, past a device on an older build. Every name and figure
 * here is invented.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { checkDoc, defaultState } from '../js/model/schema.js';
import { mergeFeed } from '../js/model/merge.js';
import { refresh } from '../js/model/detect.js';
import { makeLedger } from '../js/model/ledger.js';
import { seedCorrections } from '../js/model/corrections.js';
import { noteTarget, seedFlows } from '../js/model/flowsection.js';
import { readSharedFile, roundShared } from '../js/model/share.js';
import { addByHand, editByHand, tickByHand } from '../js/model/byhand.js';
import { inAndOut, whereItWent } from '../js/model/flows.js';
import { monthExpenses, usualEvery, usualOf } from '../js/model/expenses.js';
import { billCategory } from '../js/model/handpaid.js';
import { exportSpending, keepPaid, kindSaid, mergeSpending, planFor, planIn, readSpending, restampSpending, setBill, setKind, setPaid, setPlan } from '../js/model/spending.js';

const DAY_MS = 86400000;
const root = fileURLToPath(new URL('..', import.meta.url));
const at = (month, day, hour = 12) => new Date(2026, month - 1, day, hour).getTime();
const NOW = at(11, 18, 15); // Wednesday 18 November 2026
const TODAY = '2026-11-18';
const dateOnly = (day) => { const [y, m, d] = day.split('-').map(Number); return Date.UTC(y, m - 1, d) / 1000; };
let n = 0;
const row = (amount, day, description, more = {}) => ({ extId: 'R' + (++n), amount, posted: dateOnly(day), at: null, pending: false, description, payee: '', memo: '', mcc: null, ...more });
const feed = (txs, now = NOW) => ({
  src: 'simplefin', fetchedAt: now, fromMs: now - 200 * DAY_MS, toMs: now, errors: [],
  accounts: [{ extId: 'ACT-CHK-7', connId: 'CON-1', institution: 'Example Bank', name: 'Main Checking', currency: 'USD', balance: 512300, available: 512300, asOf: now - 3600000, txs }],
});
function record(txs = [], now = NOW) {
  const state = defaultState(now - 200 * DAY_MS);
  mergeFeed(state, feed([row(-900, '2026-08-03', 'QUARRY CAFE 0042'), ...txs], now), now);
  refresh(state, now);
  return state;
}
/** A payment the owner sends, on the list since October. */
const pay = (state, name, amount, dueDay, since = '2026-10-01') => addByHand(state, { name, amount, dueDay }, since, at(10, 1));
const settled = (m, key) => rowsOf(m).get(key).bills.filter((one) => one.state !== 'late');
const tick = (state, entry, day, when) => assert.ok(tickByHand(state, entry.id, day, true, when));
const rowsOf = (m) => new Map(m.groups.flatMap((group) => group.rows).map((one) => [one.key, one]));
const cents = (m, key) => (rowsOf(m).get(key) || { cents: 0 }).cents;
const month = (state, day, now = NOW) => monthExpenses(state, now, { day });
/** Every page that counts spending says the same for the month. */
function agree(state, now = NOW) {
  const ledger = makeLedger(state, now);
  const m = monthExpenses(state, now, { ledger });
  assert.equal(m.total, m.groups.reduce((x, one) => x + one.cents, 0));
  assert.equal(m.total - m.back, m.days.reduce((x, one) => x + one.cents, 0));
  assert.equal(whereItWent(state, now, 30, { ledger }).total, ledger.spendRows('2026-10-20', '2026-11-18').reduce((x, tx) => x + (tx.flow === 'in' ? -1 : 1) * tx.amount, 0));
  assert.equal(whereItWent(state, now, 30, { ledger }).total, inAndOut(state, now, 30, { ledger }).out.cents);
  return m;
}

/* ------------------------------------------------------- a ticked payment counts */

test('a payment ticked that the bank does not show counts on the day of the tick, in its own category, as an estimate; net worth and the clock stay', () => {
  const state = record([row(-4100, '2026-11-05', 'SPRUCE SUPERMARKET')]);
  const rent = pay(state, 'Workshop rent', 60000, 5);
  const before = makeLedger(state, NOW).position();
  assert.equal(month(state).total, 4100);
  tick(state, rent, '2026-11-05', at(11, 6));
  const m = agree(state);
  assert.deepEqual([m.total, cents(m, 'housing'), m.est, m.hand], [64100, 60000, true, { count: 1, cents: 60000 }]);
  assert.equal(monthExpenses(state, NOW, { day: '2026-11-06' }).dayCents, 60000);
  assert.deepEqual(settled(m, 'housing').map((one) => [one.name, one.state, one.day]), [['Workshop rent', 'ticked', '2026-11-06']]);
  assert.deepEqual(m.unposted, { count: 0, cents: 0 }, 'it is not among what the bank has yet to post');
  const after = makeLedger(state, NOW).position();
  assert.deepEqual([after.live, after.bank], [before.live, before.bank]);
  assert.deepEqual(m.asks, [], 'nothing at the bank could be it, so nothing is asked');
  assert.equal(checkDoc(state), null);
  // taken back, it is gone again
  tickByHand(state, rent.id, '2026-11-05', false, at(11, 7));
  assert.equal(month(state).total, 4100);
});

test('the bank\'s own row takes the tick\'s place, in the payment\'s category, by Zelle or as a plain transfer: never both', () => {
  for (const text of ['Zelle payment to KESTREL REALTY 23841907215', 'ONLINE TRANSFER TO KESTREL REALTY']) {
    const state = record();
    const rent = pay(state, 'Flat rent', 60000, 5);
    tick(state, rent, '2026-11-05', at(11, 5));
    assert.equal(month(state).total, 60000);
    mergeFeed(state, feed([row(-60000, '2026-11-07', text)]), NOW);
    refresh(state, NOW);
    assert.equal(state.txs.find((tx) => tx.amount === 60000).recurringId, rent.id, text);
    const m = agree(state);
    assert.deepEqual([m.total, cents(m, 'housing'), cents(m, 'other'), m.est], [60000, 60000, 0, false], text);
    assert.equal(monthExpenses(state, NOW, { day: '2026-11-07' }).dayCents, 60000, 'on the bank\'s day');
    assert.deepEqual(settled(m, 'housing').map((one) => one.state), ['paid']);
  }
});

test('cash taken out before it: asked, never guessed; the answer counts the money once and holds for the next month', () => {
  const state = record([row(-40000, '2026-10-03', 'ATM WITHDRAWAL 0044'), row(-10000, '2026-11-02', 'ATM WITHDRAWAL 0044'), row(-30000, '2026-11-04', 'ATM WITHDRAWAL 0044')]);
  const rent = pay(state, 'Flat share', 35000, 5);
  tick(state, rent, '2026-10-05', at(10, 6));
  tick(state, rent, '2026-11-05', at(11, 6));
  let m = agree(state);
  assert.deepEqual([m.total, m.asks.map((one) => [one.day, one.cash, one.rows.length])], [75000, [['2026-10-05', true, 0], ['2026-11-05', true, 0]]]);
  assert.ok(setPaid(state, rent.id, '2026-10-05', 'cash', 35000, NOW));
  m = agree(state);
  assert.deepEqual([m.total, cents(m, 'housing'), cents(m, 'cash_withdrawal'), m.asks], [40000, 35000, 5000, []]);
  assert.deepEqual([month(state, '2026-10-31').total, cents(month(state, '2026-10-31'), 'housing')], [40000, 35000]);
  // the other answer: it stands on its own
  setPaid(state, rent.id, '2026-11-05', 'own', 35000, NOW + 1);
  assert.equal(agree(state).total, 75000);
});

test('a row that could be it is asked about by amount or by kind of bill; the one picked is the payment, at the bank\'s amount and day', () => {
  const state = record([row(-23400, '2026-11-13', 'XQZW 7781'), row(-9150, '2026-11-15', 'LEMONADE INSURANCE CO'), row(-23400, '2026-11-14', 'UNIQLO USA 5TH AVE')]);
  const cover = pay(state, 'Car insurance', 23400, 14);
  tick(state, cover, '2026-11-14', at(11, 16));
  let m = agree(state);
  const [ask] = m.asks;
  assert.deepEqual(ask.rows.map(({ tx }) => tx.amount), [23400, 9150], 'the uncategorized one of its amount and the insurer\'s; never the shop\'s');
  assert.equal(m.total, 79350);
  setPaid(state, cover.id, '2026-11-14', ask.rows.find(({ tx }) => tx.amount === 9150).key, 23400, NOW);
  m = agree(state);
  assert.deepEqual([m.total, cents(m, 'insurance'), m.asks, m.est], [55950, 9150, [], false]);
  setPaid(state, cover.id, '2026-11-14', ask.rows.find(({ tx }) => tx.amount === 23400).key, 23400, NOW + 1);
  m = agree(state);
  assert.deepEqual([m.total, cents(m, 'insurance'), cents(m, 'other')], [55950, 32550, 0]);
  // a row this device does not hold: the tick stands on its own, once
  setPaid(state, cover.id, '2026-11-14', 'i0000000000000', 23400, NOW + 2);
  assert.deepEqual([agree(state).total, month(state).asks], [79350, []]);
});

test('a new amount changes no month already paid; a payment\'s category is its name\'s, or the owner\'s own', () => {
  const state = record();
  const rent = pay(state, 'Workshop rent', 60000, 5);
  tick(state, rent, '2026-10-05', at(10, 5));
  const before = { ...rent };
  assert.ok(editByHand(state, rent.id, { amount: 70000 }, TODAY, NOW));
  keepPaid(state, before, NOW);
  tick(state, rent, '2026-11-05', at(11, 17));
  assert.deepEqual([month(state, '2026-10-31').total, month(state).total], [60000, 70000]);
  for (const [name, category] of [['Workshop rent', 'housing'], ['Flat share', 'housing'], ['Phone', 'phone_internet'], ['Car insurance', 'insurance'], ['Aunt Example', 'other']]) assert.equal(billCategory({}, { id: 'x', name }), category, name);
  setBill(state, rent.id, 'supplies', NOW);
  assert.equal(cents(month(state), 'supplies'), 70000);
});

test('a month that may lack a payment says so: not marked, marked in another month, or from before it was followed', () => {
  const state = record([row(-4100, '2026-09-05', 'SPRUCE SUPERMARKET'), row(-4100, '2026-10-05', 'SPRUCE SUPERMARKET')]);
  const rent = pay(state, 'Workshop rent', 60000, 28);
  const share = pay(state, 'Flat share', 31500, 10);
  tick(state, rent, '2026-10-28', at(11, 6));
  const kinds = (m) => m.gaps.map((one) => [one.name, one.kind, one.day]);
  assert.deepEqual(kinds(month(state, '2026-10-31')), [['Flat share', 'none', '2026-10-10'], ['Workshop rent', 'moved', '2026-10-28']]);
  assert.deepEqual(kinds(month(state, '2026-09-30')), [['Flat share', 'before', null], ['Workshop rent', 'before', null]]);
  assert.equal(cents(month(state), 'housing'), 60000, 'it counts in the month it was marked');
  tick(state, share, '2026-10-10', at(10, 10));
  assert.deepEqual(kinds(month(state, '2026-10-31')), [['Workshop rent', 'moved', '2026-10-28']]);
});

/* ------------------------------------------------------------- the flexible plan */

test('a plan every 2 weeks comes to what the month really holds, two times or three; it is no spending, no bill and no cash', () => {
  const state = record([row(-4100, '2026-11-05', 'SPRUCE SUPERMARKET'), row(-2600, '2026-11-15', 'SPRUCE SUPERMARKET')]);
  const read = () => { const l = makeLedger(state, NOW); const m = monthExpenses(state, NOW, { ledger: l }); return [m.total, m.dueCents, m.full, l.position().live, l.clock().due.length, l.clock().runway]; };
  const before = read();
  assert.ok(setPlan(state, 'groceries', { cents: 9000, every: 'biweekly', from: '2026-11-06' }, TODAY, NOW));
  assert.deepEqual(read(), before);
  const { plan } = rowsOf(month(state)).get('groceries');
  assert.deepEqual([plan.cents, plan.spent, plan.left, plan.parts[0].times], [18000, 6700, 11300, 2]);
  assert.deepEqual([month(state).plan.cents, month(state).plan.left], [18000, 11300]);
  const held = planFor(state, 'groceries');
  assert.deepEqual(['2026-10', '2026-11', '2026-12', '2027-01', '2027-05'].map((ym) => (planIn(held, ym, TODAY) || { times: null }).times), [null, 2, 2, 3, 2]);
  assert.equal(rowsOf(month(state, '2026-10-31')).get('groceries').plan, null, 'no month before it was set is held to it');
  assert.equal(state.settings.targets.groceries, 19500, 'the target every other page reads: an average month');
  assert.equal(setPlan(state, 'groceries', { cents: 9000, every: 'biweekly', from: '2026-11-06' }, TODAY, NOW + 5), false, 'saved again, it changes nothing');
  assert.equal(checkDoc(state), null);
});

test('a target changed on another page is the plan, as an amount a month; cleared, both are gone', () => {
  const state = record();
  setPlan(state, 'laundry', { cents: 1000, every: 'weekly', from: '2026-11-02' }, TODAY, NOW);
  assert.equal(rowsOf(month(state)).get('laundry').plan.cents, 5000, 'five Mondays');
  noteTarget(state, 'laundry', 3000, NOW + 1);
  assert.deepEqual([planFor(state, 'laundry').every, planFor(state, 'laundry').cents], ['monthly', 3000]);
  assert.ok(setPlan(state, 'laundry', null, TODAY, NOW + 2));
  assert.deepEqual([planFor(state, 'laundry'), state.settings.targets.laundry], [null, undefined]);
  for (const bad of [{ cents: 0, every: 'weekly' }, { cents: 100, every: 'daily' }, { cents: 1.5, every: 'monthly' }]) assert.equal(setPlan(state, 'laundry', bad, TODAY, NOW), false);
});

test('past a plan the line says by how much; the usual cost is offered from what was spent, and never with too little on record', () => {
  const state = record([row(-9000, '2026-10-19', 'SPRUCE SUPERMARKET'), row(-9000, '2026-11-02', 'SPRUCE SUPERMARKET'), row(-9000, '2026-11-16', 'SPRUCE SUPERMARKET'), row(-1200, '2026-11-14', 'QUARRY LAUNDROMAT')]);
  setPlan(state, 'groceries', { cents: 15000, every: 'monthly' }, TODAY, NOW);
  assert.equal(rowsOf(month(state)).get('groceries').plan.left, -3000);
  const ledger = makeLedger(state, NOW);
  const usual = usualOf(ledger, 'groceries');
  assert.deepEqual([usual.days, usual.month], [30, Math.round(27000 / 30 * 365.25 / 12)]);
  assert.equal(usualEvery(26000, 'biweekly'), 12000);
  assert.equal(usualEvery(26000, 'monthly'), 26000);
  assert.deepEqual([usualOf(ledger, 'laundry'), usualOf(ledger, 'travel')], [null, null]);
});

test('fixed or flexible: a sensible half to begin with, and the owner\'s to change; every total stays', () => {
  const state = record([row(-60000, '2026-11-02', 'KESTREL REALTY LLC RENT'), row(-4100, '2026-11-05', 'SPRUCE SUPERMARKET'), row(-1700, '2026-11-08', 'NETFLIX.COM')]);
  const half = (key) => month(state).groups.find((group) => group.rows.some((one) => one.key === key)).key;
  assert.deepEqual(['housing', 'groceries', 'subscriptions', 'transport'].map(half), ['bills', 'everyday', 'bills', 'everyday']);
  const { total } = month(state);
  assert.ok(setKind(state, 'subscriptions', 'flexible', NOW) && setKind(state, 'transport', 'fixed', NOW));
  assert.deepEqual([half('subscriptions'), half('transport'), agree(state).total], ['everyday', 'bills', total]);
  assert.equal(month(state).days.reduce((x, one) => x + one.bills, 0), 60000, 'the days follow');
});

/* --------------------------------------------------------------- it travels */

test('what was said reaches the other device, an Undo too, and a device on the build before keeps it whole', async (t) => {
  let dir = null;
  let old = null;
  try {
    dir = mkdtempSync(join(tmpdir(), 'networth-old-'));
    writeFileSync(join(dir, 'old.tar'), execFileSync('git', ['archive', '--format=tar', '8aff517', 'js'], { cwd: root, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }));
    execFileSync('tar', ['-xf', join(dir, 'old.tar'), '-C', dir]);
    const parts = await Promise.all(['schema.js', 'merge.js', 'detect.js', 'corrections.js', 'flowsection.js', 'share.js'].map((file) => import(pathToFileURL(join(dir, 'js', 'model', file)).href)));
    old = Object.assign({}, ...parts);
  } catch { if (dir) rmSync(dir, { recursive: true, force: true }); t.skip('no git, or a copy without that build'); return; }
  try {
    const here = { defaultState, mergeFeed, refresh, roundShared, seedCorrections, seedFlows, checkDoc };
    const repo = { text: null, sha: null, writes: 0 };
    const transport = { read: async () => ({ text: repo.text, sha: repo.sha }), write: async (text) => { repo.text = text; repo.sha = 's' + (++repo.writes); return {}; } };
    const bank = [{ ...row(-900, '2026-08-03', 'QUARRY CAFE 0042'), extId: 'A' }, { ...row(-23400, '2026-11-13', 'XQZW 7781'), extId: 'B' }];
    const device = (app) => {
      const d = { app, state: app.defaultState(NOW - 200 * DAY_MS) };
      app.mergeFeed(d.state, feed(bank), NOW); app.refresh(d.state, NOW); app.seedCorrections(d.state); app.seedFlows(d.state, NOW);
      d.round = async (when) => { await d.app.roundShared({ state: () => d.state, stale: () => false, update: (fn) => fn(d.state) }, transport, () => when); assert.equal(d.app.checkDoc(d.state), null); };
      return d;
    };
    const [a, b, c] = [device(here), device(old), device(here)];
    const cover = pay(a.state, 'Car insurance', 23400, 14);
    tick(a.state, cover, '2026-11-14', at(11, 14));
    setPaid(a.state, cover.id, '2026-11-14', month(a.state).asks[0].rows[0].key, 23400, NOW);
    setPlan(a.state, 'laundry', { cents: 1000, every: 'weekly', from: '2026-11-02' }, TODAY, NOW);
    setKind(a.state, 'health', 'fixed', NOW);
    await a.round(NOW + 1000);
    await b.round(NOW + 2000);
    b.state.settings.words = 'chess';
    b.app.noteTarget(b.state, 'groceries', 12300, NOW + 2500);
    await b.round(NOW + 3000); // the older build writes the file
    await c.round(NOW + 4000);
    assert.deepEqual(exportSpending(c.state), exportSpending(a.state));
    const read = month(c.state);
    assert.deepEqual([read.total, cents(read, 'insurance'), read.asks, planFor(c.state, 'laundry').every, planFor(c.state, 'groceries').cents, kindSaid(c.state, 'health')], [23400, 23400, [], 'weekly', 12300, 'fixed']);
    // an Undo here is the newest word there
    const before = structuredClone(c.state);
    setKind(before, 'health', 'flexible', NOW + 5000);
    const after = structuredClone(c.state);
    assert.ok(restampSpending(before, after));
    c.state = after;
    assert.equal(kindSaid(c.state, 'health'), 'fixed');
    await a.round(NOW + 6000); await b.round(NOW + 6500); await c.round(NOW + 7000); await a.round(NOW + 8000);
    const written = repo.writes;
    await b.round(NOW + 9000); await c.round(NOW + 10000); await a.round(NOW + 11000);
    assert.equal(repo.writes, written, 'they come to rest');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the section is checked as it is read, and two copies merge the same either way', () => {
  for (const bad of [[], 'x', { 'fix:a': { v: 'fixed' } }, { 'fix:a': { v: 'fixed', at: -1 } }, { nokey: { v: 'fixed', at: 1 } }, { 'fix:a': { v: '<b>', at: 1 } }, { 'fix:a': { v: { x: { y: 1 } }, at: 1 } }, { 'fix:a': { v: 1, at: 1 } }, { 'fix:a': { v: null, at: 1, more: 1 } }]) {
    assert.equal(readSpending(bad), null, JSON.stringify(bad));
    assert.equal(readSharedFile(JSON.stringify({ v: 1, app: 'networth', savedAt: 1, byHand: {}, spending: bad })), null);
  }
  const x = { 'fix:a': { v: 'fixed', at: 5 }, 'plan:laundry': { v: { cents: 1, every: 'weekly' }, at: 3 } };
  const y = { 'fix:a': { v: null, at: 5 }, 'fix:b': { v: 'flexible', at: 1 }, 'plan:laundry': { v: { every: 'weekly', cents: 2 }, at: 3 } };
  assert.deepEqual(mergeSpending(x, y), mergeSpending(y, x));
  assert.deepEqual(mergeSpending(x, y)['fix:a'], { v: 'fixed', at: 5 });
  assert.deepEqual(mergeSpending(mergeSpending(x, y), y), mergeSpending(x, y));
});

/* ---------------------------------------------------------------- the page */

test('the page: the question, one tap and its Undo; a plan typed, or taken from the usual cost; a line to the other half; the tick on the Board', async () => {
  const out = await new Promise((resolve, reject) => execFile(process.execPath, [join(root, 'tests/helpers/spending-views.mjs')], { maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => (err ? reject(err) : resolve(JSON.parse(stdout)))));
  for (const markup of [...out.pages, out.form, out.pay]) assert.doesNotMatch(markup, /undefined|NaN|\[object|ERROR/);
  for (const page of out.pages) {
    assert.match(page, /data-action="flows\.paid"[^>]*data-how="cash"/);
    const bare = page.replace(/<span[^>]*(?:data-fig|class="[^"]*\bfig\b)[^>]*>(?:<span[^>]*>[^<]*<\/span>)?[^<]*<\/span>/g, '').replace(/<[^>]+>/g, ' ');
    assert.doesNotMatch(bare, /\$\d/, 'cover mode covers every amount');
  }
  assert.deepEqual(out.paid, { before: true, after: false, undone: true, total: out.paid.total, less: 38000 });
  assert.deepEqual(out.earlier, { button: true, listed: false, total: out.earlier.total, less: 42000, back: true }, 'an earlier month\'s tick is taken back from its line, and the payment is on the checklist again');
  assert.match(out.form, /name="every"/);
  assert.match(out.form, /data-action="flows\.ex-plan-use"/);
  assert.deepEqual(out.plan, { cents: 9000, every: 'biweekly', toast: true, shown: true, cleared: null });
  assert.equal(out.moved, 'fixed');
  assert.equal(out.refused, null);
  assert.deepEqual(out.kept, { how: null, cents: 42000 });
  assert.match(out.pay, /<select name="category"/);
});
