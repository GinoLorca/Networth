/**
 * How many of a thing one entry counts (model/quantity.js): in the account sheet, on the record, and what a changed
 * count does to the days before it. Every figure here is invented.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { QTY_MAX, countOf, eachOf, isEven, parseCount, totalOf } from '../js/model/quantity.js';
import { defaultState, makeAccount, checkDoc, migrate } from '../js/model/schema.js';

const helper = fileURLToPath(new URL('./helpers/quicksale-save.mjs', import.meta.url));
const run = JSON.parse(execFileSync(process.execPath, [helper], { encoding: 'utf8' }));
const q = run.qty;

test('a count is a whole number from 1 to 9,999; anything else on the record reads as one', () => {
  for (const [typed, n] of [['1', 1], [' 2 ', 2], ['1,250', 1250], ['9999', QTY_MAX], ['007', 7]]) assert.equal(parseCount(typed), n, typed);
  for (const typed of ['', '  ', '0', '-2', '1.5', '2.0', '1e3', 'two', '10000', '12,34', '1,2', null, undefined]) assert.equal(parseCount(typed), undefined, String(typed));
  for (const qty of [null, undefined, 0, -1, 1.5, '2', NaN, Infinity, 10000, {}]) assert.equal(countOf({ qty }), 1);
  assert.equal(countOf(null), 1);
  assert.equal(countOf({ qty: 2 }), 2);
});

test('the total is the worth of one times the count, or what is on the record taken to the new count', () => {
  assert.equal(totalOf({ each: 120000, n: 2, standing: 5, was: 1 }), 240000);
  assert.equal(totalOf({ each: null, n: 3, standing: 240000, was: 2 }), 360000);
  assert.equal(totalOf({ each: null, n: 2, standing: 100001, was: 2 }), 100001, 'an unchanged count never moves the total');
  assert.equal(totalOf({ each: null, n: 1, standing: null, was: 1 }), null);
  for (const each of [1, 333, 99999, 1234567]) for (const n of [1, 2, 7, 9999]) {
    assert.equal(eachOf(each * n, n), each, 'the worth of one comes back to the cent');
    assert.ok(isEven(each * n, n));
  }
  assert.equal(isEven(100001, 2), false);
});

test('a new entry of two: the figures typed are for one, the record holds both', () => {
  assert.equal(run.error, undefined);
  assert.deepEqual(q.added.first, ['1', ''], 'starts at one, and says nothing more');
  assert.equal(q.added.line, '2 × $1,200.00 = $2,400.00 in all, of which you would get back $1,200.00.');
  assert.deepEqual(q.added.pair, ['600.00', '50'], 'what comes back is for one');
  assert.match(q.added.back, /you would get back \$1,800\.00\.$/);
  const { balance, quickSale, qty, history, counted, net } = q.added.saved;
  assert.deepEqual([balance, quickSale, qty, counted, net], [240000, 0.75, 2, 240000, 240000]);
  assert.deepEqual(history, [{ day: '2026-06-16', balance: 240000, note: '', qty: 2 }]);
});

test('one of a thing is recorded exactly as before the count existed', () => {
  assert.equal(q.single.line, '');
  assert.equal(q.single.saved.qty, null);
  assert.deepEqual(q.single.saved.history, [{ day: '2026-06-16', balance: 120000, note: '' }]);
  assert.deepEqual(run.untouched.saved, { balance: 310000, quickSale: 2 / 3 });
});

test('one becomes two later: today counts both, the days before keep the one, and it is no gain of the day', () => {
  assert.deepEqual(q.second.first, ['1', '']);
  assert.equal(q.second.line, '2 × $1,200.00 = $2,400.00 in all, of which you would get back $1,800.00.');
  assert.deepEqual(q.second.pair, ['900.00', '75'], 'the amount for one and the share stand');
  const { balance, quickSale, qty, history, before, today } = q.second.saved;
  assert.deepEqual([balance, quickSale, qty], [240000, 0.75, 2]);
  assert.deepEqual(before, [120000, 120000]);
  assert.deepEqual(history, [{ day: '2026-06-01', balance: 120000, note: '' }, { day: '2026-06-16', balance: 240000, note: '', qty: 2 }]);
  assert.deepEqual(today, { reval: 120000, result: 0 });
});

test('two on the record: the form shows one, and saving it untouched moves nothing', () => {
  assert.match(q.again.markup, /2 at <span data-fig>\$1,200\.00<\/span> each/);
  assert.match(q.again.markup, /name="qty"[^>]*value="2"/);
  assert.deepEqual(q.again.pair, ['900.00', '75']);
  assert.deepEqual(q.again.saved, q.second.saved);
  assert.deepEqual([q.dearer.saved.balance, q.dearer.saved.qty], [200000, 2], 'a new figure is for one');
});

test('one of the two sold: the count goes back to one at the same worth each, and the record says so', () => {
  assert.equal(q.soldOne.line, '$1,000.00 in all, of which you would get back $750.00.');
  assert.deepEqual([q.soldOne.saved.balance, q.soldOne.saved.qty, q.soldOne.saved.quickSale], [100000, null, 0.75]);
  assert.match(q.soldOne.markup, /acct-history-note">1 at <span data-fig>\$1,000\.00<\/span> each</);
});

test('no count, none, part of one, or far too many: refused in words, and nothing is saved', () => {
  for (const [typed, { line, saved, left }] of Object.entries(q.refused)) {
    assert.equal(line, '', typed);
    assert.match(saved.errors.qty, typed === '0' ? /^If none are left/ : /^Enter how many you have/, typed);
    assert.equal(left, 120000, typed);
  }
  assert.match(q.tooMuch.saved.errors.qty, /more than Networth counts/);
  assert.deepEqual([q.many.saved.balance, q.many.saved.qty], [416250, 1250]);
});

test('a total that does not share out to the cent is kept whole, and said to be about', () => {
  assert.match(q.uneven.markup, /2 at about <span data-fig>\$500\.01<\/span> each/);
  assert.equal(q.uneven.saved.balance, 100001);
  assert.equal(q.unevenMore.saved.balance, 200002);
  assert.match(q.unevenMore.line, /^4 × about \$500\.01 = \$2,000\.02 in all/);
});

test('a kind with no count keeps the total; an unreadable count is one', () => {
  assert.equal(q.owed.field, true);
  assert.deepEqual([q.owed.saved.balance, q.owed.saved.qty], [240000, null]);
  assert.equal(q.unreadable.first, '1');
  assert.equal(q.unreadable.saved.balance, 240000);
});

test('the Balance sheet lists the total and says how many at what each', () => {
  const row = /data-id="acc_thing"[\s\S]*?<\/li>/.exec(q.row)[0];
  assert.match(row, /2 at <span data-fig>\$1,200\.00<\/span> each/);
  assert.match(row, /\$2,400\.00<\/span>\s*<\/button>/);
  assert.match(row, /75%: <span data-fig>≈ \$1,800\.00/);
});

test('a saved copy keeps the count, and a record from before it opens unchanged', () => {
  const doc = defaultState(0);
  doc.accounts.push(makeAccount({ type: 'equipment', balance: 240000, qty: 2, history: [{ day: '2026-06-16', balance: 240000, note: '', qty: 2 }] }));
  const older = makeAccount({ type: 'equipment', balance: 5000 });
  delete older.qty;
  doc.accounts.push(older);
  const copy = JSON.parse(JSON.stringify(doc));
  assert.equal(checkDoc(copy), null);
  const [kept, old] = migrate(copy).accounts;
  assert.deepEqual([kept.qty, kept.history[0].qty, old.qty, old.balance], [2, 2, null, 5000]);
});
