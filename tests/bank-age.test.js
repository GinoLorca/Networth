import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeLedger } from '../js/model/ledger.js';
import { accountNotes } from '../js/model/assess.js';
import { defaultState } from '../js/model/schema.js';
import { mergeFeed } from '../js/model/merge.js';
import { refresh } from '../js/model/detect.js';
import { exportGlance } from '../js/model/glance.js';
import { exportWrap } from '../js/model/wrap.js';
import { makeDerived } from '../js/derive.js';
import { behindWords, syncStatus } from '../js/views/bank-age.js';

/* The line in the masthead that says how old the bank data is. Every bank, name and figure is invented. */

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
/** Thursday 18 June 2026, 2:30 PM, local time. */
const NOW = new Date(2026, 5, 18, 14, 30).getTime();
const MORNING = new Date(2026, 5, 18, 6, 12).getTime();
const day = (d, h = 9) => new Date(2026, 5, d, h).getTime();

const entry = (extId, institution, name, balance, asOf) => ({ extId, connId: 'C-' + extId, institution, name, currency: 'USD', balance, available: null, asOf, txs: [] });
const CHECKING = (asOf) => entry('A1', 'Example Bank', 'Everyday Checking', 100000, asOf);
const CARD = (asOf, name = 'Rewards Card') => entry('B1', 'Other Bank', name, -50000, asOf);
const STORE = (asOf) => entry('D1', 'Third Bank', 'Store Card', -7000, asOf);

/** A record as one good reading at `readAt` left it. */
function record(accounts, readAt = MORNING) {
  const state = defaultState(NOW - 60 * DAY);
  state.meta.origin = 'bank';
  mergeFeed(state, {
    src: 'simplefin', fetchedAt: readAt, fromMs: readAt - 30 * DAY, toMs: readAt, errors: [], accounts,
    listed: accounts.map((a) => a.extId), connections: accounts.map((a) => a.connId), unread: false,
  }, readAt);
  refresh(state, readAt);
  state.sync.completed = true;
  state.sync.lastOk = readAt;
  return state;
}
const context = (state, sync = {}) => {
  const d = makeDerived(state, NOW, { words: 'finance' });
  return { state, now: NOW, today: d.today, words: 'finance', d, sync: { linked: true, status: 'ok', lastOk: state.sync.lastOk, ...sync } };
};
const line = (state, sync) => { const { state: mark, lead, rest } = syncStatus(context(state, sync)); return [mark, (lead + rest).replace(/\u00a0/g, ' ')]; };

test('every account reports: the line is the oldest balance, as before', () => {
  assert.deepEqual(line(record([CHECKING(MORNING), CARD(MORNING)])), ['fresh', 'Bank data from 6:12 AM']);
  assert.deepEqual(line(record([CHECKING(MORNING), CARD(day(17))])), ['aging', 'Bank data from yesterday, 9:00 AM']);
});

test('one account stopped: it is named with its own day, and the others keep theirs', () => {
  const state = record([CHECKING(MORNING), CARD(day(4))]);
  assert.deepEqual(line(state), ['fresh', 'Bank data from 6:12 AM · Rewards Card from Jun 4']);
  assert.deepEqual(line(record([CHECKING(day(17)), CARD(day(4))])), ['aging', 'Bank data from yesterday, 9:00 AM · Rewards Card from Jun 4']);
  assert.deepEqual(line(state, { status: 'error' }), ['fresh', 'Bank data from 6:12 AM · Rewards Card from Jun 4 · the last check did not go through']);
  // whichever it is: checking may be the one that stopped
  assert.deepEqual(line(record([CHECKING(day(4)), CARD(MORNING)])), ['fresh', 'Bank data from 6:12 AM · Everyday Checking from Jun 4']);
});

test('the name is the owner’s, else the kind and last four digits, and a long one is cut', () => {
  const state = record([CHECKING(MORNING), CARD(day(4), 'Example Platinum Rewards Visa 4321')]);
  assert.equal(behindWords(context(state)).replace(/\u00a0/g, ' '), 'Credit card ··4321 from Jun 4');
  state.accounts.find((a) => a.balance < 0).nick = 'The card for the car and the groceries';
  assert.equal(behindWords(context(state)).replace(/\u00a0/g, ' '), 'The card for the car and th… from Jun 4');
});

test('two stopped: they are counted, and the oldest stands first', () => {
  const state = record([CHECKING(MORNING), CARD(day(4)), STORE(day(2))]);
  assert.deepEqual(line(state), ['fresh', 'Bank data from 6:12 AM · 2 accounts older']);
  assert.deepEqual(makeLedger(state, NOW).position().stopped.map((one) => one.at), [day(2), day(4)]);
});

test('when it is all old, the line still says so', () => {
  // the bank link answers, and no balance has moved
  const still = record([CHECKING(day(8)), CARD(day(4))]);
  assert.deepEqual(line(still), ['old', 'Bank data 14 days old']);
  assert.deepEqual(makeLedger(still, NOW).position().stopped, []);
  // nothing has been read for ten days: the accounts are as old as the reading
  assert.deepEqual(line(record([CHECKING(day(8)), CARD(day(8))], day(8))), ['old', 'Bank data 10 days old']);
  // nothing read for ten days, and one had stopped before that
  assert.deepEqual(line(record([CHECKING(day(8)), CARD(new Date(2026, 4, 20, 9).getTime())], day(8))), ['old', 'Bank data 10 days old · Rewards Card from May 20']);
});

test('the line and the Board’s note keep one rule: an account is named exactly when it is quiet', () => {
  for (const back of [6, 7, 8]) {
    const state = record([CHECKING(MORNING), CARD(MORNING - back * DAY - HOUR)]);
    const quiet = accountNotes(state, NOW).some((note) => note.key === 'quiet');
    assert.equal(quiet, back >= 7, back + ' days');
    assert.equal(behindWords(context(state)) !== '', quiet, back + ' days');
  }
});

test('an account left out, or no everyday account, is not spoken of', () => {
  const hidden = record([CHECKING(MORNING), CARD(day(4))]);
  hidden.accounts.find((a) => a.balance < 0).hidden = true;
  assert.deepEqual(line(hidden), ['fresh', 'Bank data from 6:12 AM']);
  const slow = record([CHECKING(MORNING), CARD(day(4))]);
  slow.accounts.find((a) => a.balance < 0).everyday = false;
  assert.deepEqual(line(slow), ['fresh', 'Bank data from 6:12 AM']);
});

test('what goes to the other devices is still the oldest balance', () => {
  const state = record([CHECKING(MORNING), CARD(day(4))]);
  const position = makeLedger(state, NOW).position();
  assert.deepEqual([position.dataAt, position.feedAt], [day(4), MORNING]);
  assert.equal(Date.parse(exportGlance(state, NOW, 'den').dataAt), day(4));
  assert.equal(Date.parse(exportWrap(state, NOW, 'den').dataAt), day(4));
});

test('the other states of the mark are as they were', () => {
  const state = record([CHECKING(MORNING), CARD(day(4))]);
  assert.deepEqual(line(state, { status: 'relink' }), ['reconnect', 'Reconnect the bank']);
  assert.deepEqual(line(state, { busy: true, step: 'Reading the bank' }), ['syncing', 'Reading the bank…']);
  assert.deepEqual(line(state, { lastOk: null }), ['old', 'Waiting for the first sync']);
  assert.equal(syncStatus({ ...context(state), demo: true }).state, 'sample');
});
