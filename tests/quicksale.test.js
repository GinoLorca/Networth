/**
 * What an asset would bring in a fast sale: the owner types the amount and the share is worked out, or the other
 * way round (model/quicksale.js), in the account sheet and on the record. Every figure here is invented.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { amountOf, follow, settle, shareOf, shareText } from '../js/model/quicksale.js';

const helper = fileURLToPath(new URL('./helpers/quicksale-save.mjs', import.meta.url));
const run = JSON.parse(execFileSync(process.execPath, [helper], { encoding: 'utf8' }));

test('a share is an amount out of what the asset is worth, and nothing when that cannot be said', () => {
  assert.equal(shareOf(100000, 75000), 0.75);
  assert.equal(shareOf(100000, 0), 0);
  assert.equal(shareOf(100000, 100000), 1);
  for (const [worth, back] of [[0, 0], [0, 100], [100, 101], [100, -1], [null, 100], [100, null], [NaN, 1]]) assert.equal(shareOf(worth, back), null);
  assert.equal(shareText(2 / 3), '66.67');
  assert.equal(shareText(0.5), '50');
  assert.equal(shareText(0), '0');
  assert.equal(shareText(null), '');
});

test('an amount typed comes back to the cent from the share that is kept', () => {
  for (let worth = 1; worth < 4000000; worth = worth * 3 + 7) {
    for (const part of [0, 0.013, 0.31, 0.5, 0.777, 0.9999, 1]) {
      const back = Math.round(worth * part);
      const { share, over } = settle({ worth, back, share: Number(shareText(shareOf(worth, back))) / 100 });
      assert.equal(over, false);
      assert.equal(amountOf(worth, share), back, back + ' of ' + worth);
      assert.ok(Math.abs(worth - Math.round(worth * (1 - share)) - back) <= 1, 'what Material takes off leaves that amount, give or take the cent an exact half rounds to');
    }
  }
});

test('a percentage typed stays the round number it is', () => {
  for (const worth of [1, 99, 333, 820001, 123457]) {
    for (let percent = 0; percent <= 100; percent += 1) {
      const share = percent / 100;
      assert.equal(settle({ worth, back: amountOf(worth, share), share }).share, share);
    }
  }
});

test('the field typed in is never rewritten, and the last of the two typed leads', () => {
  const base = { worth: 100000, resale: '', quick: '' };
  assert.deepEqual(follow({ ...base, changed: 'resale', resale: '750.' }), { lead: 'resale', resale: '750.', quick: '75' });
  assert.deepEqual(follow({ ...base, changed: 'quick', quick: '80.' }), { lead: 'quick', resale: '800.00', quick: '80.' });
  assert.deepEqual(follow({ ...base, changed: 'value', lead: 'resale', worth: 200000, resale: '750', quick: '75' }), { lead: 'resale', resale: '750', quick: '37.5' });
  assert.deepEqual(follow({ ...base, changed: 'value', lead: 'quick', worth: 200000, resale: '800.00', quick: '80' }), { lead: 'quick', resale: '1,600.00', quick: '80' });
  assert.deepEqual(follow({ ...base, changed: 'value', worth: null, resale: '500.00', quick: '50' }), { lead: '', resale: '', quick: '50' });
  assert.deepEqual(follow({ ...base, changed: 'quick', quick: '180', resale: '5' }), { lead: 'quick', resale: '', quick: '180' }, 'no such share, so no amount');
});

test('a new asset: the amount fills the percentage in, whichever is typed first', () => {
  assert.equal(run.error, undefined);
  assert.deepEqual(run.added, { first: ['', '50'], worth: ['500.00', '50'], back: ['750', '75'], saved: { balance: 100000, quickSale: 0.75 } });
  assert.deepEqual(run.backFirst, { back: ['6,000', ''], worth: ['6,000', '75'], more: ['6,000', '60'], saved: { balance: 1000000, quickSale: 0.6 } });
  assert.deepEqual(run.share, { worth: ['500.00', '50'], share: ['800.00', '80'], more: ['1,600.00', '80'], saved: { balance: 200000, quickSale: 0.8 } });
});

test('more than it is worth, not an amount, nothing, and worth nothing', () => {
  assert.deepEqual(run.over.back, ['150', '']);
  assert.match(run.over.saved.errors.resale, /more than it is worth/);
  assert.equal(run.over.saved.added, 0, 'nothing is saved');
  assert.deepEqual([run.over.again, run.over.then], [['100', '100'], { balance: 10000, quickSale: 1 }]);
  assert.deepEqual(run.cleared, { worth: ['50.00', '50'], back: ['', ''], saved: { balance: 10000, quickSale: null } }, 'both empty counts it in full');
  assert.match(run.nothing.saved.errors.resale, /more than it is worth/);
  assert.deepEqual(run.nothing.then, { balance: 0, quickSale: null });
  assert.ok(run.wrong.saved.errors.resale);
});

test('an asset on the record: its share stands until one of the two is typed', () => {
  assert.deepEqual(run.untouched, { first: ['2,066.67', '66.67'], saved: { balance: 310000, quickSale: 2 / 3 } }, 'saving does not round the share');
  assert.deepEqual(run.newFigure, { worth: ['2,000.00', '66.67'], saved: { balance: 300000, quickSale: 2 / 3 } }, 'the amount follows a new figure');
  assert.deepEqual(run.edited, { first: ['1,550.00', '50'], back: ['2,480', '80'], saved: { balance: 310000, quickSale: 0.8 } });
  assert.deepEqual(run.unset, { first: ['', ''], saved: { balance: 310000, quickSale: null } });
  assert.deepEqual(run.wasDebt, { first: ['', ''], back: ['450', '50'], saved: { balance: 90000, quickSale: 0.5 } });
  assert.deepEqual(run.loan.fields, [true, true], 'a debt has neither');
});
