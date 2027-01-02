import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountNotes, coachNotes, monthReview } from '../js/model/assess.js';
import { makeLedger } from '../js/model/ledger.js';
import { defaultState, makeAccount, makeTx } from '../js/model/schema.js';
import { mergeFeed } from '../js/model/merge.js';
import { historyRequests, normalizeSimplefin } from '../js/model/feed.js';
import { refresh } from '../js/model/detect.js';
import { heardDays } from '../js/model/book.js';
import { cardsNow } from '../js/model/cards.js';
import { cardFor } from '../js/model/alerts.js';
import { exportGlance } from '../js/model/glance.js';
import { exportWrap } from '../js/model/wrap.js';
import { addDays } from '../js/model/dates.js';

/* An account whose balance stops, and one its bank link no longer carries. Every bank, name and figure is invented. */

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
/** Thursday 18 June 2026, 2:30 PM, local time. */
const NOW = new Date(2026, 5, 18, 14, 30).getTime();
const copy = (x) => JSON.parse(JSON.stringify(x));

const row = (extId, amount, day, more = {}) => ({ extId, amount, posted: Date.UTC(2026, 5, day, 16) / 1000, at: null, pending: false, description: 'EXAMPLE CAFE', payee: '', memo: '', mcc: '5814', ...more });
const entry = (extId, connId, institution, name, balance, asOf, txs = []) => ({ extId, connId, institution, name, currency: 'USD', balance, available: null, asOf, txs });
const checking = (at, txs) => entry('A1', 'C1', 'Example Bank', 'Everyday Checking', 100000, at, txs);
const card = (asOf, txs, more = {}) => ({ ...entry('B1', 'C2', 'Other Bank', 'Rewards Card', -50000, asOf, txs), ...more });
const feed = (at, accounts, more = {}) => ({
  src: 'simplefin', fetchedAt: at, fromMs: at - 30 * DAY, toMs: at, errors: [], accounts,
  listed: accounts.map((a) => a.extId), connections: [...new Set(accounts.map((a) => a.connId))], unread: false, ...more,
});
function read(state, at, accounts, more) {
  mergeFeed(state, feed(at, accounts, more), at);
  refresh(state, at);
  state.sync.completed = true;
  return state;
}
const named = (state, name) => state.accounts.find((a) => a.name === name);
const cardOf = (state) => named(state, 'Rewards Card');
/** The Board's notes about single accounts, then the coach's: what the owner sees. */
const notes = (state, at) => [...accountNotes(state, at), ...coachNotes(state, at, { limit: 20 })];
const KEYS = /^(quiet|leaving|gone|back|bank-problem|stale)/;
const keys = (state, at) => notes(state, at).map((n) => n.key).filter((k) => KEYS.test(k)).map((k) => k.split(':')[0]);
const noteOf = (state, at, kind) => notes(state, at).find((n) => n.key.split(':')[0] === kind) || null;

/** Checking and a card with a cafe charge on Jun 2; the card's balance stops on Jun 4, checking goes on. */
function record({ start = '2026-05-20', cardAsOf = new Date(2026, 5, 4, 9).getTime(), at = NOW } = {}) {
  const state = defaultState(NOW - 60 * DAY);
  state.meta.origin = 'bank';
  state.settings.smoothing = false;
  const first = new Date(2026, 5, 4, 12).getTime();
  read(state, first, [checking(first, [row('T1', -1200, 1)]), card(cardAsOf < first ? cardAsOf : first, [row('U1', -900, 2)])]);
  state.meta.matchStart = start;
  state.habits = [{ from: start, work: 1000, off: 1000, winWork: 500, winOff: 500, basis: 'measured', window: 14, backtest: null }];
  read(state, at, [checking(at, [row('T2', -2200, 10)]), card(cardAsOf)]);
  return state;
}

/* ------------------------------------------------------------------ the quiet note */

test('quiet: a card whose balance has stopped is named, with its day, what counts and what to do', () => {
  const note = noteOf(record(), NOW, 'quiet');
  assert.equal(note.text, 'No new balance from Rewards Card since Jun 4. Net worth counts it as it stood then. Check that bank at SimpleFIN Bridge. If the account is closed, remove it there or choose “Leave it out” here.');
  assert.equal(note.cta.action, 'app.sheet');
  assert.equal(note.cta.data.sheet, 'account');
  assert.deepEqual(keys(record(), NOW), ['quiet']);
  for (const words of ['chess', 'finance']) assert.equal(accountNotes(record(), NOW, { words })[0].text, note.text);
});

test('quiet: checking, by the name the owner gave it; and two at once in one note', () => {
  const state = record();
  named(state, 'Everyday Checking').nick = 'House money';
  named(state, 'Everyday Checking').asOf = NOW - 9 * DAY;
  const two = noteOf(state, NOW, 'quiet');
  assert.match(two.text, /^2 accounts have sent no new balance: Rewards Card since Jun 4 and House money since Jun 9\. Net worth counts them as they stood then\. Check them at SimpleFIN Bridge\. If one is closed, remove it there or choose “Leave it out” here\.$/);
  assert.equal(two.cta.data.id, cardOf(state).id, 'it opens the one that stopped first');
  // the longest names the note prints still leave room for what to do
  for (const a of state.accounts) a.nick = 'An account with a very long name indeed';
  assert.match(noteOf(state, NOW, 'quiet').text, /“Leave it out” here\.$/);
  for (const a of state.accounts) a.nick = a.name === 'Rewards Card' ? '' : 'House money';
  cardOf(state).asOf = NOW;
  assert.match(noteOf(state, NOW, 'quiet').text, /^No new balance from House money since Jun 9\./);
});

test('quiet: never at 7 days or under (a holiday weekend is 6), and past them; measured against the last good reading', () => {
  const state = record();
  cardOf(state).asOf = state.sync.lastOk - 7 * DAY;
  assert.equal(noteOf(state, NOW, 'quiet'), null);
  cardOf(state).asOf = state.sync.lastOk - 7 * DAY - 1;
  assert.ok(noteOf(state, NOW, 'quiet'));
  // from the morning of the Wednesday before a Thursday holiday to the next Tuesday morning
  cardOf(state).asOf = new Date(2026, 10, 25, 6).getTime();
  state.sync.lastOk = new Date(2026, 11, 1, 9).getTime();
  named(state, 'Everyday Checking').asOf = state.sync.lastOk;
  assert.equal(noteOf(state, state.sync.lastOk, 'quiet'), null);
  // the whole feed is old: that is the stale note's, not one account's
  const old = record();
  cardOf(old).asOf = NOW;
  assert.deepEqual(keys(old, NOW + 20 * DAY), ['stale']);
});

test('quiet: silent when the provider reports that connection or account, and not for a problem elsewhere', () => {
  const state = record();
  state.sync.problems = [{ connId: 'C2', accountId: '', name: 'Other Bank', message: 'Sign in again' }];
  assert.deepEqual(keys(state, NOW), ['bank-problem']);
  state.sync.problems = [{ connId: '', accountId: 'B1', name: 'Other Bank', message: 'Sign in again' }];
  assert.deepEqual(keys(state, NOW), ['bank-problem']);
  state.sync.problems = [{ connId: 'C1', accountId: '', name: 'Example Bank', message: 'Sign in again' }];
  assert.deepEqual(keys(state, NOW), ['quiet', 'bank-problem']);
  for (const status of ['relink', 'error']) { state.sync.status = status; assert.deepEqual(keys(state, NOW), [], 'the link itself speaks'); }
});

test('quiet: never for an account left out, kept by hand, or not an everyday one; gone once it updates; never rests', () => {
  const state = record();
  state.accounts.push(makeAccount({ id: 'hand', type: 'checking', name: 'Jar', balance: 500, asOf: NOW - 90 * DAY }));
  state.meta.notesSeen = { quiet: addDays('2026-06-18', -9) };
  assert.ok(noteOf(state, NOW, 'quiet'), 'it stays while the days wait');
  const out = copy(state);
  cardOf(out).hidden = true;
  assert.equal(noteOf(out, NOW, 'quiet'), null);
  const saving = copy(state);
  cardOf(saving).everyday = false;
  assert.equal(noteOf(saving, NOW, 'quiet'), null);
  read(state, NOW + HOUR, [checking(NOW + HOUR), card(NOW + HOUR)]);
  assert.deepEqual(keys(state, NOW + HOUR), []);
});

/* ------------------------------------------------------ what proves an account gone */

const without = (state, at, more) => read(state, at, [checking(at)], more);

test('gone: its bank removed at the provider, two sound readings a day apart settle it', () => {
  const state = record();
  without(state, NOW + HOUR);
  assert.equal(cardOf(state).gone, null);
  assert.deepEqual(keys(state, NOW + HOUR), ['leaving']);
  assert.equal(noteOf(state, NOW + HOUR, 'leaving').text, 'The bank link did not carry Rewards Card at the last reading. If it stays missing, net worth stops counting it within a day. You need to do nothing.');
  for (const h of [5, 9, 24]) without(state, NOW + h * HOUR);
  assert.equal(cardOf(state).gone, null, 'readings of one day may repeat one answer');
  assert.equal(makeLedger(state, NOW + 24 * HOUR).position().bank, 50000);
  without(state, NOW + 25 * HOUR);
  assert.deepEqual(cardOf(state).gone, { at: NOW + 25 * HOUR });
});

test('gone: the note says how long it can take at most, and names no day that can pass with the balance still counted', () => {
  const state = record();
  without(state, NOW + HOUR);
  without(state, NOW + 24 * HOUR);
  const says = (at) => noteOf(state, at, 'leaving').text;
  assert.match(says(NOW + 24 * HOUR), /If it stays missing, net worth stops counting it within a day\./, 'the day named has come, and its hour has not');
  assert.match(says(NOW + 26 * HOUR), /If it is missing at the next one too, net worth stops counting it\./);
  without(state, NOW + 27 * HOUR);
  assert.ok(cardOf(state).gone);
  // its connection still listed, on an everyday account whose balance had stopped: three days
  const quiet = record();
  for (const d of [8, 9]) read(quiet, NOW + d * DAY, [checking(NOW + d * DAY), card(NOW)]);
  without(quiet, NOW + 9.5 * DAY, { connections: ['C1', 'C2'] });
  const left = (at) => noteOf(quiet, at, 'leaving').text.match(/If it stays missing, net worth stops counting it within (a day|\d days)\./)[1];
  assert.deepEqual([9.5, 10.6, 12.4].map((d) => left(NOW + d * DAY)), ['3 days', '2 days', 'a day']);
  // its connection went last, two days after the account: the three days of the first still end it
  const late = record();
  without(late, NOW + HOUR, { connections: ['C1', 'C2'] });
  without(late, NOW + 60 * HOUR);
  assert.match(noteOf(late, NOW + 60 * HOUR, 'leaving').text, /If it stays missing, net worth stops counting it within a day\./);
  without(late, NOW + 74 * HOUR);
  assert.ok(cardOf(late).gone);
});

test('gone: with its connection still listed, or none listed, three days', () => {
  for (const connections of [['C1', 'C2'], []]) {
    const state = record();
    for (const d of [0.1, 1.2, 2.2, 3]) without(state, NOW + d * DAY, { connections });
    assert.equal(cardOf(state).gone, null);
    without(state, NOW + 3.1 * DAY, { connections });
    assert.ok(cardOf(state).gone);
  }
});

test('gone: no unsound answer counts, however often it comes', () => {
  const at = (d) => NOW + d * DAY;
  const days = [1, 2, 3, 4, 5, 6];
  const cases = {
    'an empty feed': (s, d) => read(s, at(d), []),
    'a problem on its connection': (s, d) => without(s, at(d), { errors: [{ code: '', message: 'Sign in again', connId: 'C2', accountId: '' }] }),
    'a problem on the account': (s, d) => without(s, at(d), { errors: [{ code: '', message: 'Unavailable', connId: '', accountId: 'B1' }] }),
    'a problem that names nobody': (s, d) => without(s, at(d), { errors: [{ code: '', message: 'Partial answer', connId: '', accountId: '' }] }),
    'an entry with no id': (s, d) => without(s, at(d), { unread: true }),
    'listed with an unreadable balance': (s, d) => without(s, at(d), { listed: ['A1', 'B1'] }),
    'a feed asked for one account': (s, d) => without(s, at(d), { only: ['A1'] }),
  };
  for (const [what, run] of Object.entries(cases)) {
    const state = record();
    for (const d of days) run(state, d);
    assert.equal(cardOf(state).gone, null, what);
    assert.equal(cardOf(state).absent, null, what);
    assert.equal(makeLedger(state, at(6)).position().bank, 50000, what);
  }
});

test('gone: a reading that carries it starts the count again; the windows of one reading are one', () => {
  const state = record();
  without(state, NOW + DAY);
  read(state, NOW + 1.5 * DAY, [checking(NOW + 1.5 * DAY), card(NOW - 14 * DAY)]);
  assert.equal(cardOf(state).absent, null);
  without(state, NOW + 2.5 * DAY);
  assert.equal(cardOf(state).gone, null);
  // so does one that lists it with a balance that cannot be read: the bank link carries it
  without(state, NOW + 2.6 * DAY, { listed: ['A1', 'B1'] });
  assert.equal(cardOf(state).absent, null);
  // two windows of one reading, days apart by the clock only in this test
  const one = record();
  for (const at of [NOW + DAY, NOW + 3 * DAY]) without(one, at, { reading: NOW + DAY });
  assert.equal(cardOf(one).absent.readings, 1);
  // an account the first window carried is present, whatever the second says
  const two = record();
  read(two, NOW + DAY, [checking(NOW + DAY), card(NOW - 14 * DAY)], { reading: NOW + DAY });
  without(two, NOW + DAY + 5000, { reading: NOW + DAY });
  assert.equal(cardOf(two).absent, null);
});

test('gone: the adapter tells an unreadable account from an absent one', () => {
  const json = { errlist: [], connections: [{ conn_id: 'C1', name: 'Example Bank' }], accounts: [
    { id: 'A1', name: 'Everyday Checking', conn_id: 'C1', balance: '1000.00' }, { id: 'B1', name: 'Rewards Card', conn_id: 'C2', balance: 'n/a' }] };
  const meta = { fetchedAt: NOW, fromMs: NOW - DAY, toMs: NOW };
  const got = normalizeSimplefin(json, meta);
  assert.deepEqual([got.accounts.length, got.listed, got.connections, got.unread], [1, ['A1', 'B1'], ['C1'], false]);
  assert.equal(normalizeSimplefin({ ...json, accounts: [...json.accounts, { name: 'No id', balance: '1.00' }] }, meta).unread, true);
  assert.equal(normalizeSimplefin({ ...json, accounts: [...json.accounts, null] }, meta).unread, true);
});

test('gone: a connection missing only at the last of the readings waits its own day', () => {
  const state = record();
  without(state, NOW + HOUR, { connections: ['C1', 'C2'] });
  without(state, NOW + 26 * HOUR);
  assert.equal(cardOf(state).gone, null);
  assert.match(noteOf(state, NOW + 26 * HOUR, 'leaving').text, /If it stays missing, net worth stops counting it within a day\./);
  without(state, NOW + 51 * HOUR);
  assert.ok(cardOf(state).gone);
});

/* ------------------------------------------------------------- what stops counting */

const LATER = NOW + 2 * DAY;
const dropped = (options) => { const s = record(options); without(s, NOW + HOUR); return without(s, LATER); };

test('gone: it leaves net worth, the cards and the oldest balance, and the waiting days are entered', () => {
  const before = record();
  assert.equal(makeLedger(before, NOW).round('2026-06-10').status, 'awaiting');
  const state = dropped();
  const ledger = makeLedger(state, LATER);
  const pos = ledger.position();
  assert.deepEqual([pos.bank, pos.cards, pos.liabilities, pos.dataAt], [100000, 0, 0, LATER]);
  assert.equal(ledger.round('2026-06-10').status, 'final');
  assert.equal(ledger.round('2026-06-10').conv, 2200);
  assert.equal(cardsNow(state, LATER).length === undefined ? cardsNow(state, LATER).cards.length : cardsNow(state, LATER).length, 0);
  assert.equal(cardFor(state, null), null, 'a card alert is not filed on it');
  assert.equal(historyRequests(state, LATER).filter((r) => r.accountId === cardOf(state).id).length, 0);
  assert.equal(exportGlance(state, LATER, 'den').worth.cents, 100000);
  assert.equal(Date.parse(exportGlance(state, LATER, 'den').dataAt), LATER);
  assert.equal(Date.parse(exportWrap(state, LATER, 'den').dataAt), LATER);
});

test('gone: days already entered keep their results, and the balance that leaves is no gain and no loss', () => {
  const before = makeLedger(record(), NOW);
  const state = dropped();
  const after = makeLedger(state, LATER);
  for (let day = '2026-05-28'; day <= '2026-06-04'; day = addDays(day, 1)) {
    const [a, b] = [before.round(day), after.round(day)];
    assert.deepEqual([b.conv, b.kept, b.result], [a.conv, a.kept, a.result], day);
    assert.equal(after.closes(day, day)[0].bank, before.closes(day, day)[0].bank, day);
  }
  assert.equal(after.round('2026-06-02').conv, 900, 'its charge stays on its day');
  const [eve, step, next] = after.closes('2026-06-04', '2026-06-06');
  assert.deepEqual([eve.bank, step.bank, next.bank], [52200, 102200, 102200]);
  assert.deepEqual([step.reval, step.result, step.other, next.reval, next.result], [50000, 0, 0, 0, 0]);
  assert.deepEqual(after.departed().map(({ value, last }) => [value, last]), [[-50000, '2026-06-04']]);
  // the month says what moved, not what left the count
  const june = monthReview(state, '2026-06', LATER).netWorth;
  assert.equal(june.change, -1200 - 900 - 2200);
});

test('gone: a savings account that leaves is not a loss, and its cash is not cash any more', () => {
  const state = record({ cardAsOf: NOW });
  read(state, NOW + 1, [checking(NOW + 1), card(NOW + 1), entry('S1', 'C3', 'Third Bank', 'Rainy Day Savings', 300000, NOW - DAY)]);
  const bank = makeLedger(state, NOW + 1).position().bank;
  for (const at of [NOW + HOUR, LATER]) read(state, at, [checking(at), card(at)]);
  const ledger = makeLedger(state, LATER);
  assert.equal(ledger.position().bank, bank - 300000);
  assert.equal(ledger.position().cash, 100000);
  assert.ok(ledger.closes('2026-06-10', '2026-06-20').every((c) => Math.abs(c.result) < 5000));
  assert.match(noteOf(state, LATER, 'gone').text, /\$3,000\.00 on Jun 17\. If the money is still there, its page can count it again\.$/);
});

test('gone: said once, with what left and how to count it again', () => {
  const state = dropped();
  const note = noteOf(state, LATER, 'gone');
  assert.equal(note.text, 'The bank link no longer carries Rewards Card, so net worth stopped counting its last balance, −$500.00 on Jun 4. If you still owe it, its page can count it again.');
  assert.deepEqual(keys(state, LATER), ['gone']);
  // shown for 3 days from its first, and never again after its rest
  state.meta.notesSeen = { [note.key]: '2026-06-20' };
  const shown = [];
  for (let d = 0; d < 40; d++) { state.sync.lastOk = LATER + d * DAY; if (d === 16) state.meta.notesSeen = {}; if (keys(state, LATER + d * DAY).includes('gone')) shown.push(d); }
  assert.deepEqual(shown, [0, 1, 2]);
});

test('gone: two banks removed at once are one note', () => {
  const state = record({ cardAsOf: NOW });
  read(state, NOW + 1, [checking(NOW + 1), card(NOW + 1), entry('S1', 'C3', 'Third Bank', 'Rainy Day Savings', 300000, NOW)]);
  without(state, NOW + HOUR);
  assert.match(noteOf(state, NOW + HOUR, 'leaving').text, /^The bank link did not carry Rewards Card and Rainy Day Savings at the last reading\. If they stay missing, net worth stops counting them within a day\./);
  without(state, LATER);
  assert.match(noteOf(state, LATER, 'gone').text, /no longer carries 2 accounts, .*Rewards Card −\$500\.00 and Rainy Day Savings \$3,000\.00\. To go on counting one, open its page\.$/);
});

test('keep: the owner goes on counting it, and no day waits for it', () => {
  const state = dropped();
  cardOf(state).keep = true;
  const pos = makeLedger(state, LATER).position();
  assert.deepEqual([pos.bank, pos.cards, pos.dataAt], [50000, -50000, LATER]);
  assert.deepEqual(makeLedger(state, LATER).departed(), []);
  assert.deepEqual(keys(state, LATER), []);
});

/* --------------------------------------------------- closed by moving its money out */

const move = (extId, amount, day, kind) => ({ extId, amount, day, kind });
/** The same record, where checking also holds one side of a transfer or payment the other account never reported. */
function movedFrom(state, at, { extId, amount, day, kind }) {
  read(state, at, [checking(at, [row(extId, amount, day, { description: 'ONLINE TRANSFER', mcc: '' })]), card(cardOf(state).asOf)]);
  Object.assign(state.txs.find((tx) => tx.accountId === named(state, 'Everyday Checking').id && tx.amount === Math.abs(amount)),
    { kind, category: kind === 'payment' ? 'card_payment' : 'transfer', klass: 'transfer', review: false, locks: ['kind', 'category', 'klass'] });
  return state;
}

test('moved: a card paid off and then removed is no loss on any day', () => {
  const state = movedFrom(record(), NOW + 1, move('P1', -50000, 9, 'payment'));
  without(state, NOW + HOUR);
  without(state, LATER);
  const ledger = makeLedger(state, LATER);
  assert.deepEqual(ledger.departed().map(({ value, last, moved }) => [value, last, moved]), [[-50000, '2026-06-08', true]]);
  for (const close of ledger.closes('2026-06-03', '2026-06-20')) assert.deepEqual([close.reval, close.result], [0, close.day === '2026-06-10' ? -2200 : 0], close.day);
  assert.equal(monthReview(state, '2026-06', LATER).netWorth.change, -1200 - 900 - 2200);
  assert.match(noteOf(state, LATER, 'gone').text, /−\$500\.00 on Jun 4\.$/, 'nothing is owed any more');
  assert.equal(ledger.position().bank, 100000);
});

test('moved: savings sent to checking and then removed are no gain, and cash did not move', () => {
  const build = (amount, day) => {
    const state = record({ cardAsOf: NOW });
    read(state, NOW + 1, [checking(NOW + 1), card(NOW + 1), entry('S1', 'C3', 'Third Bank', 'Rainy Day Savings', 300000, new Date(2026, 5, 8, 9).getTime())]);
    movedFrom(state, NOW + 2, move('P2', amount, day, 'transfer'));
    for (const at of [NOW + HOUR, LATER]) read(state, at, [checking(at), card(at)]);
    return state;
  };
  const state = build(300000, 12);
  const ledger = makeLedger(state, LATER);
  assert.deepEqual(ledger.departed().map(({ last, moved }) => [last, moved]), [['2026-06-11', true]]);
  assert.ok(ledger.closes('2026-06-03', '2026-06-20').every((c) => c.reval === 0 && Math.abs(c.result) <= 2200));
  const june = monthReview(state, '2026-06', LATER);
  assert.equal(june.netWorth.change, -1200 - 900 - 2200);
  assert.equal(june.cash.change, -1200 - 2200);
  assert.match(june.cash.sentence, /to \$1,000\.00\.$/);
  // another amount, or a day before its last balance, is not that money
  for (const other of [build(299999, 12), build(300000, 5)]) assert.deepEqual(makeLedger(other, LATER).departed().map((one) => one.moved), [false]);
});

test('moved: one row answers for one account', () => {
  const state = movedFrom(record(), NOW + 1, move('P1', -50000, 9, 'payment'));
  const at = NOW + 2;
  read(state, at, [checking(at), card(cardOf(state).asOf), entry('B5', 'C2', 'Other Bank', 'Second Card', -50000, cardOf(state).asOf)]);
  without(state, NOW + HOUR);
  without(state, LATER);
  assert.deepEqual(makeLedger(state, LATER).departed().map((one) => one.moved).sort(), [false, true]);
});

/* --------------------------------------------------------- what else read the account */

test('gone: a cash account that left is in no later cash total', () => {
  const state = record({ cardAsOf: NOW });
  read(state, NOW + 1, [checking(NOW + 1), card(NOW + 1), entry('S1', 'C3', 'Third Bank', 'Rainy Day Savings', 300000, NOW - DAY)]);
  for (const at of [NOW + HOUR, LATER]) read(state, at, [checking(at), card(at)]);
  const { cash } = monthReview(state, '2026-06', LATER);
  assert.equal(cash.change, -1200 - 2200);
  assert.match(cash.sentence, /to \$1,000\.00\.$/);
});

test('gone: a day already played keeps a charge that was still pending, however long ago', () => {
  const state = record();
  read(state, NOW + 1, [checking(NOW + 1), card(cardOf(state).asOf, [row('U2', -700, 3, { pending: true })])]);
  without(state, NOW + HOUR);
  without(state, LATER);
  const conv = makeLedger(state, LATER).round('2026-06-03').conv;
  assert.equal(conv, 700);
  const late = NOW + 60 * DAY;
  without(state, late);
  assert.equal(makeLedger(state, late).round('2026-06-03').conv, conv);
});

test('gone: a line of the Book on it is heard through the banks that still answer', () => {
  const [before, after] = [record(), dropped()];
  assert.equal(heardDays(before, '2026-06-18')({ accountId: cardOf(before).id }), '2026-06-04');
  assert.equal(heardDays(after, '2026-06-20')({ accountId: cardOf(after).id }), '2026-06-20');
});

test('gone: a card alert on it takes nothing off net worth', () => {
  const state = dropped();
  const spend = { id: 'mv', source: 'manual', via: 'alert', accountId: cardOf(state).id, day: '2026-06-19', at: LATER - DAY, amount: 1500, flow: 'out', kind: 'spend', category: 'dining', klass: 'game', mkey: 'x', merchant: 'X' };
  state.txs.push(makeTx(spend));
  assert.equal(makeLedger(state, LATER).position().live, 100000);
  cardOf(state).keep = true;
  assert.equal(makeLedger(state, LATER).position().live, 50000 - 1500);
});

test('gone: a damaged record of it reads as present', () => {
  const state = record();
  Object.assign(cardOf(state), { gone: {}, absent: { cut: true, removed: true } });
  assert.equal(makeLedger(state, NOW).position().bank, 50000);
  assert.deepEqual(keys(state, NOW).filter((k) => k !== 'quiet'), []);
});

/* ---------------------------------------------------------------------- it returns */

test('back: under its old id it counts again, whatever was chosen, and the Board says so', () => {
  for (const keep of [false, true]) {
    const state = dropped();
    cardOf(state).keep = keep;
    const at = LATER + DAY;
    read(state, at, [checking(at), card(at, [], { balance: -42000 })]);
    assert.deepEqual([cardOf(state).gone, cardOf(state).absent, cardOf(state).keep], [null, null, false]);
    assert.equal(makeLedger(state, at).position().bank, 58000);
    assert.equal(noteOf(state, at, 'back').text, 'Rewards Card came back with the bank reading of Jun 21 and counts again.');
  }
});

test('back: under a new id and connection it is the same account; under a new name a second one, and the old stays out', () => {
  const at = LATER + 10 * DAY;
  const same = dropped();
  read(same, at, [checking(at), entry('B9', 'C7', 'Other Bank', 'Rewards Card', -7000, at)]);
  assert.equal(same.accounts.length, 2);
  assert.equal(makeLedger(same, at).position().bank, 93000);
  assert.deepEqual(keys(same, at), ['back']);
  const other = dropped();
  read(other, at, [checking(at), entry('B9', 'C7', 'Other Bank', 'Rewards Card Two', -7000, at)]);
  assert.equal(other.accounts.length, 3);
  assert.equal(makeLedger(other, at).position().bank, 93000);
  assert.equal(makeLedger(other, at).position().dataAt, at);
});

test('back: an account left out by hand that returns under a new connection stays out, and the Board says it', () => {
  const at = LATER + 10 * DAY;
  for (const seen of [NOW, at - 1]) { // before it was settled as gone, and after
    const state = record();
    cardOf(state).hidden = true;
    if (seen !== NOW) { without(state, NOW + HOUR); without(state, LATER); assert.deepEqual(keys(state, LATER), [], 'nothing is said of one left out'); }
    read(state, at, [checking(at), entry('B9', 'C7', 'Other Bank', 'Rewards Card', -7000, at)]);
    assert.equal(cardOf(state).hidden, true);
    assert.equal(makeLedger(state, at).position().bank, 100000);
    assert.equal(noteOf(state, at, 'back').text, 'Rewards Card came back with the bank reading of Jun 30 and is still left out. To count it, turn off “Leave it out” on its page.');
    cardOf(state).hidden = false;
    assert.equal(noteOf(state, at, 'back'), null);
  }
});

test('back: an id reissued on the same connection is no return; of one left out it is said, once', () => {
  const again = (state, id, at) => read(state, at, [checking(at), entry(id, 'C2', 'Other Bank', 'Rewards Card', -50000, at)]);
  const shown = again(record({ cardAsOf: NOW }), 'B2', NOW + DAY);
  assert.deepEqual(keys(shown, NOW + DAY), []);
  const state = record({ cardAsOf: NOW });
  cardOf(state).hidden = true;
  again(state, 'B2', NOW + DAY);
  assert.match(noteOf(state, NOW + DAY, 'back').text, /is still left out\./);
  again(state, 'B3', NOW + 9 * DAY);
  assert.deepEqual([state.accounts.length, cardOf(state).back.at], [2, NOW + DAY], 'a bank that changes its ids often is not news each time');
});

/* --------------------------------------------------------------------- two devices */

test('two devices that read at different times agree in the end: net worth, every close, every round', () => {
  const start = record();
  const mac = copy(start);
  const phone = copy(start);
  const end = NOW + 12 * DAY;
  for (const h of [2, 20, 27, 60, 200]) without(mac, NOW + h * HOUR);
  for (const d of [5, 11]) without(phone, NOW + d * DAY);
  for (const s of [mac, phone]) read(s, end, [checking(end, [row('T3', -700, 28)])]);
  const [a, b] = [mac, phone].map((s) => makeLedger(s, end));
  assert.equal(a.position().bank, b.position().bank);
  assert.equal(a.position().dataAt, b.position().dataAt);
  assert.deepEqual(a.closes('2026-05-20', '2026-06-30'), b.closes('2026-05-20', '2026-06-30'));
  for (let day = '2026-05-20'; day <= '2026-06-30'; day = addDays(day, 1)) {
    const [x, y] = [a.round(day), b.round(day)];
    assert.deepEqual([x.status, x.conv, x.kept, x.result], [y.status, y.conv, y.kept, y.result], day);
  }
});

test('a record from before this version, with none of the new fields, reads as before', () => {
  const state = record();
  for (const a of state.accounts) for (const key of ['absent', 'gone', 'keep', 'back']) delete a[key];
  assert.equal(makeLedger(state, NOW).position().bank, 50000);
  assert.deepEqual(keys(state, NOW), ['quiet']);
  without(state, NOW + HOUR);
  without(state, LATER);
  assert.equal(makeLedger(state, LATER).position().bank, 100000);
});
