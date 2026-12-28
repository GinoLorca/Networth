/**
 * Expenses: what a month and one of its days cost. Every sum is the one the rest of the app shows, a bill is counted once,
 * card payments and transfers never, and what the figures leave out is said. Laundry is a category of its own and reaches
 * a device on an older build. Every merchant and figure here is invented.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CATEGORIES, checkDoc, defaultState, klassOf } from '../js/model/schema.js';
import { addProvisional, mergeFeed } from '../js/model/merge.js';
import { refresh } from '../js/model/detect.js';
import { classify, learnRule } from '../js/model/classify.js';
import { makeLedger } from '../js/model/ledger.js';
import { noteMove, seedCorrections } from '../js/model/corrections.js';
import { seedFlows } from '../js/model/flowsection.js';
import { roundShared } from '../js/model/share.js';
import { addByHand } from '../js/model/byhand.js';
import { buildDemoState } from '../js/model/demo.js';
import { whereItWent } from '../js/model/flows.js';
import { addDays } from '../js/model/dates.js';
import { BUNDLES, dayExpenses, groupOf, monthExpenses } from '../js/model/expenses.js';

const DAY_MS = 86400000;
const root = fileURLToPath(new URL('..', import.meta.url));
const NOW = new Date(2026, 10, 18, 15, 0).getTime(); // Wednesday 18 November 2026
const dateOnly = (day) => { const [y, m, d] = day.split('-').map(Number); return Date.UTC(y, m - 1, d) / 1000; };
let n = 0;
const row = (amount, day, description, more = {}) => ({ extId: 'R' + (++n), amount, posted: dateOnly(day), at: null, pending: false, description, payee: '', memo: '', mcc: null, ...more });
const feed = (txs, card = []) => ({
  src: 'simplefin', fetchedAt: NOW, fromMs: NOW - 200 * DAY_MS, toMs: NOW, errors: [],
  accounts: [
    { extId: 'ACT-CHK-7', connId: 'CON-1', institution: 'Example Bank', name: 'Main Checking', currency: 'USD', balance: 512300, available: 512300, asOf: NOW - 3600000, txs },
    { extId: 'ACT-CRD-1', connId: 'CON-1', institution: 'Example Bank', name: 'Example Visa Credit Card', currency: 'USD', balance: -40000, available: 100000, asOf: NOW - 3600000, txs: card },
  ],
});
function record(txs, card) {
  const state = defaultState(NOW - 200 * DAY_MS);
  mergeFeed(state, feed([row(-900, '2026-08-03', 'QUARRY CAFE 0042'), ...txs], card), NOW);
  refresh(state, NOW);
  return state;
}
const rowsOf = (m) => new Map(m.groups.flatMap((group) => group.rows).map((one) => [one.key, one]));
const group = (m, key) => m.groups.find((one) => one.key === key);
const sum = (list, pick) => list.reduce((x, one) => x + pick(one), 0);

/* ---------------------------------------------------------------- the figures */

test('the sample, every month and many days: rows, groups, days and the rest of the app all add up to one figure', () => {
  const now = new Date(2026, 5, 18, 20, 30).getTime();
  const state = buildDemoState(now, { moneyIn: true });
  const ledger = makeLedger(state, now);
  const months = new Set();
  for (let i = 0; i < 120; i += 3) {
    const day = addDays(ledger.today, -i);
    const m = monthExpenses(state, now, { ledger, day });
    if (m.day !== day) continue; // before the record
    months.add(m.ym);
    assert.equal(m.total, sum(ledger.spendingByCategory(m.from, m.to), (one) => one.amount), day + ': the month is the ledger\'s');
    assert.equal(m.total, sum(m.groups, (one) => one.cents));
    assert.equal(m.dayCents, sum(m.groups, (one) => one.day));
    assert.equal(m.dayCents, dayExpenses(ledger, day).cents);
    for (const one of m.groups) assert.equal(one.cents, sum(one.rows, (x) => x.cents));
    for (const one of rowsOf(m).values()) assert.equal(one.cents, sum(one.parts, (part) => part.cents));
    assert.equal(sum(m.days, (one) => one.cents), m.total - m.back, day + ': the days add up');
    assert.equal(sum(m.groups.flatMap((g) => g.rows), (x) => x.txs.length), ledger.spendRows(m.from, m.to).length, 'every purchase is in one row');
    for (const one of m.groups.flatMap((g) => g.rows)) for (const tx of one.txs) assert.ok(['spend', 'refund'].includes(tx.kind));
    if (!m.current) assert.deepEqual([m.due, m.full], [[], m.total]);
  }
  assert.ok(months.size >= 3);
});

test('Where it went over the days and the month agree when they cover the same days', () => {
  const now = new Date(2026, 5, 30, 20, 0).getTime(); // the last day of a month of 30
  const state = buildDemoState(now);
  const went = whereItWent(state, now, 30);
  const m = monthExpenses(state, now);
  assert.deepEqual([went.window.from, went.window.to], [m.from, m.to]);
  assert.equal(went.total, m.total);
  const part = new Map(m.groups.flatMap((g) => g.rows).flatMap((one) => one.parts).map((one) => [one.category, one.cents]));
  for (const one of went.groups.flatMap((g) => g.rows)) assert.equal(part.get(one.category), one.amount, one.category);
});

test('one figure for transportation, with its parts; laundry of its own; the rows asked for are there at $0.00', () => {
  const state = record([row(-290, '2026-11-17', 'MTA*NYCT PAYGO NEW YORK NY'), row(-1850, '2026-11-09', 'UBER *TRIP HELP.UBER.COM'), row(-1200, '2026-11-17', 'QUARRY LAUNDROMAT')]);
  const m = monthExpenses(state, NOW, { day: '2026-11-17' });
  const rows = rowsOf(m);
  assert.deepEqual([rows.get('transport').cents, rows.get('transport').day], [2140, 290]);
  assert.deepEqual(rows.get('transport').parts.map((one) => [one.category, one.cents]), [['transit', 290], ['rideshare', 1850]]);
  assert.deepEqual([rows.get('laundry').cents, rows.get('laundry').day], [1200, 1200]);
  assert.deepEqual([rows.get('groceries').cents, rows.get('recreation').cents, rows.get('food').cents], [0, 0, 0]);
  assert.equal(m.dayCents, 1490);
  for (const [key, list] of Object.entries(BUNDLES)) for (const category of list) assert.equal(groupOf(category), 'everyday', key + ': ' + category);
  for (const category of Object.keys(CATEGORIES)) assert.ok(['bills', 'everyday', 'oneoff', 'unfiled'].includes(groupOf(category)));
});

test('a card payment and a transfer are no expense; what is bought on the card is, once', () => {
  const state = record(
    [row(-15000, '2026-11-10', 'EXAMPLE VISA PAYMENT THANK YOU'), row(-30000, '2026-11-11', 'TRANSFER TO SAVINGS ...1234')],
    [row(15000, '2026-11-10', 'PAYMENT THANK YOU'), row(-4100, '2026-11-05', 'SPRUCE SUPERMARKET')]);
  const m = monthExpenses(state, NOW);
  assert.equal(m.total, 4100);
  assert.equal(rowsOf(m).get('groceries').cents, 4100);
});

test('a refund beyond the month\'s purchases is told apart, and the days still add up; uncategorized and cash are told too', () => {
  const state = record([row(-5000, '2026-10-20', 'UNIQLO USA 5TH AVE'), row(3000, '2026-11-04', 'UNIQLO USA 5TH AVE REFUND'), row(-700, '2026-11-05', 'XQZW 7781'), row(-6000, '2026-11-06', 'ATM WITHDRAWAL 0044')]);
  const m = monthExpenses(state, NOW);
  assert.equal(m.back, 3000);
  assert.equal(m.total, 6700);
  assert.equal(sum(m.days, (one) => one.cents), 3700);
  assert.equal(group(m, 'unfiled').cents, 700);
  assert.equal(m.cash, 6000);
});

/* ------------------------------------------------------------- bills to come */

test('a bill is counted once: to come before it is charged, on a card too, spent after; one past its day stays; a card payment is none', () => {
  const rent = (month) => row(-120000, '2026-' + month + '-02', 'KESTREL REALTY LLC RENT');
  const phone = (month) => row(-6500, '2026-' + month + '-24', 'VERIZON WIRELESS');
  const state = record([rent('08'), rent('09'), rent('10'), rent('11'), ...['08', '09', '10'].flatMap((mm) => [row(-15000, '2026-' + mm + '-25', 'EXAMPLE VISA PAYMENT THANK YOU')])],
    [phone('08'), phone('09'), phone('10'), ...['08', '09', '10'].map((mm) => row(15000, '2026-' + mm + '-25', 'PAYMENT THANK YOU'))]);
  let m = monthExpenses(state, NOW);
  assert.equal(group(m, 'bills').cents, 120000);
  assert.deepEqual(m.due.map((one) => [one.day, one.amount, one.overdue]), [['2026-11-24', 6500, false]], 'the phone on the card; no rent again, no card payment');
  assert.equal(m.full, 126500);
  assert.equal(makeLedger(state, NOW).clock().due.some((one) => /verizon/i.test(one.name)), false, 'the clock still reads cash alone');

  // charged two days early: spent, and no longer to come
  const later = new Date(2026, 10, 22, 15).getTime();
  mergeFeed(state, { ...feed([], [phone('11')].map((one) => ({ ...one, posted: dateOnly('2026-11-22') }))), fetchedAt: later, toMs: later }, later);
  refresh(state, later);
  m = monthExpenses(state, later);
  assert.deepEqual([group(m, 'bills').cents, m.due.length, m.full], [126500, 0, 126500]);

  // a payment the owner sends, unpaid since its day, is still to come, in this month and the next
  const own = record([]);
  addByHand(own, { name: 'Flat share', amount: 25000, dueDay: 5 }, '2026-11-01', new Date(2026, 10, 1, 12).getTime());
  assert.deepEqual(monthExpenses(own, NOW).due.map((one) => [one.name, one.day, one.overdue]), [['Flat share', '2026-11-05', true]]);
  assert.deepEqual(monthExpenses(own, NOW + 20 * DAY_MS).due.map((one) => one.day), ['2026-11-05', '2026-12-05']);
});

test('a day outside the record or ahead reads as today; the months stop at the record and at today', () => {
  const state = record([row(-500, '2026-11-05', 'QUARRY CAFE 0042')]);
  for (const day of [undefined, 'x', '2027-01-01', '2020-01-01']) assert.equal(monthExpenses(state, NOW, { day }).day, '2026-11-18');
  const first = monthExpenses(state, NOW, { day: '2026-08-31' });
  assert.deepEqual([first.prev, first.next, first.from, first.partial, first.total], [null, '2026-09-30', '2026-08-03', true, 900]);
  assert.equal(monthExpenses(state, NOW, { day: '2026-10-31' }).next, '2026-11-18');
  const empty = monthExpenses(defaultState(NOW), NOW);
  assert.deepEqual([empty.total, empty.due, empty.prev, empty.full], [0, [], null, 0]);
});

/* ------------------------------------------------------------- marking */

test('an expense marked with a category from the list: the bank\'s row takes it for itself alone; a chip\'s own category does not', () => {
  const at = new Date(2026, 10, 17, 12).getTime();
  const state = record([row(-1250, '2026-11-02', 'XQZW 7781')]);
  const tx = addProvisional(state, { amount: 1250, merchant: 'Xqzw 7781', category: 'laundry', picked: true, day: '2026-11-17' }, at);
  addProvisional(state, { amount: 777, merchant: 'Fernleaf Restaurant', category: 'cafe', day: '2026-11-17' }, at);
  assert.deepEqual(tx.locks, ['category']);
  assert.equal(checkDoc(state), null);
  assert.equal(rowsOf(monthExpenses(state, NOW)).get('laundry').cents, 1250);
  mergeFeed(state, feed([row(-1250, '2026-11-17', 'XQZW 7781'), row(-777, '2026-11-17', 'FERNLEAF RESTAURANT')]), NOW);
  refresh(state, NOW);
  const rows = rowsOf(monthExpenses(state, NOW));
  assert.deepEqual([rows.get('laundry').cents, rows.get('laundry').est, rows.get('other').cents, rows.get('food').cents], [1250, false, 1250, 777]);
  assert.deepEqual(rows.get('food').parts.map((one) => one.category), ['eating_out']);
  assert.equal(state.settings.rules.length, 0);
});

/* ------------------------------------------------------------- laundry */

test('laundry: the laundromat, wash and fold and the dry cleaner go there by name or by code; a tailor and a dollar store stay', () => {
  const read = (description, mcc = null) => classify({ description, amount: 1200, flow: 'out', accountType: 'checking', mcc }, { rules: [] }).category;
  for (const name of ['SUNNY LAUNDROMAT BRONX NY', 'QUARRY WASH & FOLD', 'FERN DRY CLEANERS', 'CSC SERVICEWORKS 877', 'WASHCLUB NYC']) assert.equal(read(name), 'laundry', name);
  for (const mcc of ['7210', '7211', '7216']) assert.equal(read('XQZW 42', mcc), 'laundry');
  for (const name of ['FAMILY DOLLAR 22', 'OAK TAILOR', 'IKEA BROOKLYN NY']) assert.equal(read(name), 'household', name);
  assert.equal(klassOf('laundry'), klassOf('household'), 'a day scores as before');
});

test('a device on the build before laundry reads it as Household, never fights over it, and takes it once updated', async (t) => {
  let dir = null;
  let old = null;
  try {
    dir = mkdtempSync(join(tmpdir(), 'networth-old-'));
    writeFileSync(join(dir, 'old.tar'), execFileSync('git', ['archive', '--format=tar', '83dd3b0', 'js'], { cwd: root, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }));
    execFileSync('tar', ['-xf', join(dir, 'old.tar'), '-C', dir]);
    const parts = await Promise.all(['schema.js', 'merge.js', 'detect.js', 'classify.js', 'corrections.js', 'flowsection.js', 'share.js'].map((file) => import(pathToFileURL(join(dir, 'js', 'model', file)).href)));
    old = Object.assign({}, ...parts);
  } catch { if (dir) rmSync(dir, { recursive: true, force: true }); t.skip('no git, or a copy without that build'); return; }
  try {
    const here = { defaultState, mergeFeed, refresh, learnRule, noteMove, roundShared, seedCorrections, seedFlows, checkDoc };
    const repo = { text: null, sha: null, writes: 0 };
    const transport = { read: async () => ({ text: repo.text, sha: repo.sha }), write: async (text) => { repo.text = text; repo.sha = 's' + (++repo.writes); return {}; } };
    const bank = [{ ...row(-900, '2026-08-03', 'QUARRY CAFE 0042'), extId: 'A' }, { ...row(-1250, '2026-11-12', 'XQZW 7781'), extId: 'B' }, { ...row(-800, '2026-11-13', 'FERNLEAF RESTAURANT'), extId: 'C' }];
    const device = (app) => {
      const d = { app, state: app.defaultState(NOW - 200 * DAY_MS) };
      app.mergeFeed(d.state, feed(bank), NOW); app.refresh(d.state, NOW); app.seedCorrections(d.state); app.seedFlows(d.state, NOW);
      d.round = async (at) => { await d.app.roundShared({ state: () => d.state, stale: () => false, update: (fn) => fn(d.state) }, transport, () => at); assert.equal(d.app.checkDoc(d.state), null); };
      d.row = (id) => d.state.txs.find((tx) => tx.ext && tx.ext.id === id);
      d.file = (id, category, at, onlyThis) => { d.app.learnRule(d.state, d.row(id).id, { category }, { onlyThis }); d.app.noteMove(d.state, d.row(id).id, at); d.app.refresh(d.state, at); };
      return d;
    };
    const a = device(here);
    const b = device(old);
    await b.round(NOW);
    a.file('B', 'laundry', NOW + 1000, false);
    a.file('C', 'social', NOW + 1000, true);
    await a.round(NOW + 2000);
    await b.round(NOW + 3000);
    assert.deepEqual([b.row('B').category, b.row('C').category], ['household', 'social']);
    const writes = repo.writes;
    await a.round(NOW + 4000); await b.round(NOW + 5000); await a.round(NOW + 6000);
    assert.ok(repo.writes <= writes + 1, 'they never write in turn');
    b.file('A', 'groceries', NOW + 7000, true);
    await b.round(NOW + 8000);
    await a.round(NOW + 9000);
    assert.deepEqual([a.row('B').category, a.row('A').category], ['laundry', 'groceries'], 'a file the old build wrote loses nothing here');
    b.app = here;
    await b.round(NOW + 10000);
    assert.equal(b.row('B').category, 'laundry');
    const settled = repo.writes;
    await a.round(NOW + 11000); await b.round(NOW + 12000);
    assert.equal(repo.writes, settled);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/* ------------------------------------------------------------- the page */

let shown = null;
const views = () => shown || (shown = new Promise((resolve, reject) => execFile(process.execPath, [join(root, 'tests/helpers/expenses-views.mjs')], { maxBuffer: 64 * 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(JSON.parse(out))))));
const text = (markup) => markup.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const usd = (cents) => '$' + (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });

test('the page and the Board print the model\'s figures, in both word modes; another day and month are an address away', async () => {
  const out = await views();
  for (const words of ['chess', 'finance']) {
    const one = out[words];
    for (const markup of [one.month, one.picked, one.past, one.days, ...one.boards]) assert.doesNotMatch(markup, /undefined|NaN|\[object|ERROR/);
    const month = text(one.month);
    for (const want of [out.model.total, out.model.full, out.model.dueCents, out.model.everyday]) assert.ok(month.includes(usd(want)), words + ' ' + want);
    for (const name of ['Groceries', 'Transportation', 'Laundry', 'Recreation', 'Rent & housing', 'Mark an expense']) assert.ok(month.includes(name), name);
    for (const board of one.boards) assert.ok(text(board).includes(usd(out.model.total)) && board.includes('href="#/flows"') && board.includes('data-action="app.move"'));
    assert.match(one.picked, /href="#\/flows\?p=90&(amp;)?day=2026-06-15"/);
    assert.match(text(one.past), /May 2026/);
    assert.doesNotMatch(one.past, /exp-coming/);
    assert.match(one.days, /class="fl-cat"/);
  }
  assert.deepEqual(out.visited, ['#/flows?by=days&p=90', '#/flows?p=90']);
});

test('every amount of the section is one cover mode covers', async () => {
  const out = await views();
  const bare = out.finance.month.replace(/<span[^>]*(?:data-fig|class="[^"]*\bfig\b)[^>]*>(?:<span[^>]*>[^<]*<\/span>)?[^<]*<\/span>/g, '').replace(/<[^>]+>/g, ' ');
  assert.doesNotMatch(bare, /\$\d/);
});

test('"+ Mark an expense": Something else offers every other category, and the one chosen is recorded', async () => {
  const out = await views();
  for (const key of ['groceries', 'transit', 'laundry', 'entertainment', 'housing']) assert.ok(out.list.includes(key), key);
  assert.ok(!out.list.includes('cafe') && !out.list.includes('social'), 'a chip of its own');
  assert.equal(out.sheet.select, true);
  assert.deepEqual(out.marked, { added: 1, category: 'laundry', locks: ['category'], amount: 1250, day: '2026-06-18' });
  assert.deepEqual([out.after.total, out.after.est, out.after.laundry.est], [out.model.total + 1250, true, true]);
});
