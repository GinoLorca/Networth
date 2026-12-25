/**
 * js/model/detect.js, a payee with several lines, one of them taken out of the Book by the owner or none (tellApart):
 * whose each of the payee's charges is, whatever the lines cost and whichever of them moves. Every name and figure is
 * invented.
 */
process.env.TZ = 'America/New_York';

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { defaultState, makeAccount, makeTx } from '../js/model/schema.js';
import { detectRecurring } from '../js/model/detect.js';

const DAY_MS = 24 * 3600000;
const at = (year, month, day) => new Date(year, month - 1, day, 12).getTime();

function newState() {
  const state = defaultState(at(2026, 6, 28));
  state.accounts.push(makeAccount({ id: 'acc_card', name: 'Card', type: 'credit_card', balance: 30000, source: 'bank', basis: 'bank', asOf: at(2026, 6, 28) }));
  return state;
}

function charge(state, day, amount) {
  const tx = makeTx({ id: 'tx_' + state.txs.length, accountId: 'acc_card', day, postedDay: day, amount, flow: 'out', kind: 'spend', merchant: 'Pixel Forge', mkey: 'pixel forge', category: 'software' });
  state.txs.push(tx);
  return tx;
}

/**
 * One payee's two lines on one card, charged from January to June: the one the owner took out of the Book on June 28, and
 * the one left in it. Then what the payee charges from July on, read every third day to the end of October. `rows` are
 * [month, day, cents]; `then` says what is charged from July on and `more` what is besides, a third line's among it. With
 * `both`, none is taken out.
 */
function twoOfOnePayee({ left, out, then, more = [], both = false }) {
  const state = newState();
  const day = (month, d) => '2026-' + String(month).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  const rows = [];
  for (let month = 1; month <= 6; month++) rows.push([month, left[1], left[0]], [month, out[1], out[0]]);
  for (let month = 7; month <= 10; month++) for (const [cents, d] of then) rows.push([month, d, cents]);
  rows.push(...more);
  const reads = [];
  let line = null;
  let gone = null;
  for (let now = at(2026, 6, 28); now < at(2026, 11, 1); now += 3 * DAY_MS) {
    const today = new Date(now).toISOString().slice(0, 10);
    for (const row of rows) if (!row.seen && day(row[0], row[1]) <= today) row.seen = charge(state, day(row[0], row[1]), row[2]);
    detectRecurring(state, now);
    if (!line) {
      line = state.recurring.find((entry) => entry.amount === left[0]);
      gone = state.recurring.find((entry) => entry.amount === out[0]);
      if (!both) Object.assign(gone, { active: false, locks: ['active'] });
    }
    const inBook = state.recurring.filter((entry) => entry.active);
    reads.push([today, inBook.includes(line), inBook.filter((entry) => entry !== line).map((entry) => entry.amount)]);
  }
  const heldBy = (entry) => rows.filter((row) => row.seen.recurringId === entry.id).map((row) => [row[0], row[1], row[2]]);
  return { state, line, gone, reads, held: heldBy(line), outHeld: heldBy(gone) };
}

test('of a payee\'s two lines, one taken out of the Book: the other keeps its own charges, its price or the other\'s moved, and the one taken out stays out', () => {
  for (const [label, left, out, then, end] of [
    ['nothing moves', [1499, 5], [1999, 20], [[1499, 5], [1999, 20]], [1499, 5]],
    ['its price moves nearer to the one taken out', [1499, 5], [1999, 20], [[1799, 5], [1999, 20]], [1799, 5]],
    ['its price moves past it', [1499, 5], [1799, 20], [[1999, 5], [1799, 20]], [1999, 5]],
    ['its price becomes the very same', [1499, 5], [1999, 20], [[1999, 5], [1999, 20]], [1999, 5]],
    ['the very same, and the one taken out is charged no more', [1499, 5], [1999, 20], [[1999, 5]], [1999, 5]],
    ['a plan twice the price', [999, 5], [1999, 20], [[1899, 5], [1999, 20]], [1899, 5]],
    ['its price falls within 10% of the one taken out', [5776, 15], [4500, 1], [[4332, 15], [4500, 1]], [4332, 15]],
    ['the one taken out changes price', [1499, 5], [1999, 20], [[1499, 5], [2399, 20]], [1499, 5]],
    ['it falls to near the other\'s', [1499, 5], [1999, 20], [[1499, 5], [1549, 20]], [1499, 5]],
    ['it falls to the very price of the other', [1499, 5], [1999, 20], [[1499, 5], [1499, 20]], [1499, 5]],
    ['the same, the one taken out first in the month', [1499, 20], [1999, 5], [[1499, 20], [1499, 5]], [1499, 20]],
    ['both move', [1499, 5], [1999, 20], [[1699, 5], [2199, 20]], [1699, 5]],
    ['two days apart, one price moved', [1499, 5], [1999, 7], [[1799, 5], [1999, 7]], [1799, 5]],
  ]) {
    const { state, line, reads, held, outHeld } = twoOfOnePayee({ left, out, then });
    assert.deepEqual(reads.filter(([, there, others]) => !there || others.length), [], label + ': in the Book at every read, and alone');
    assert.deepEqual([line.amount, line.anchor], [end[0], '2026-10-' + String(end[1]).padStart(2, '0')], label);
    assert.deepEqual(held.map((row) => row[1]), Array(10).fill(left[1]), label + ': its ten charges and no other');
    assert.deepEqual([outHeld.length, state.recurring.length], [0, 2], label);
  }
});

test('one more charge of a payee is not the new price of its line in the Book when another was taken out', () => {
  // at the price taken out, on any day of August, and at one between the two; the line's own is of the 9th
  for (const cents of [5200, 4850]) for (let d = 1; d <= 28; d++) {
    const { state, line, reads } = twoOfOnePayee({ left: [4500, 9], out: [5200, 21], then: [[4500, 9], [5200, 21]], more: [[8, d, cents]] });
    assert.deepEqual(reads.filter(([, there, others]) => !there || others.length), [], cents + ' on Aug ' + d);
    assert.deepEqual([line.amount, line.anchor, state.recurring.length], [4500, '2026-10-09', 2], cents + ' on Aug ' + d);
  }
  // a third line of the payee is found beside it, and a line that missed a month comes back
  const third = twoOfOnePayee({ left: [1499, 5], out: [1999, 20], then: [[1499, 5], [1999, 20], [3900, 12]] });
  assert.deepEqual(third.reads.at(-1).slice(1), [true, [3900]]);
  assert.deepEqual([third.line.amount, third.reads.every(([, there]) => there)], [1499, true]);
  const missed = twoOfOnePayee({ left: [1499, 5], out: [1999, 7], then: [[1999, 7]], more: [[9, 5, 1499], [10, 5, 1499]] });
  assert.deepEqual([missed.line.active, missed.line.amount, missed.line.anchor, missed.state.recurring.length], [true, 1499, '2026-10-05', 2]);
});

test('of a payee\'s two lines in the Book, the one whose price changes stays in it at every bank check', () => {
  for (const [left, beside] of [[[1599, 4], [6200, 11]], [[1599, 4], [1839, 21]], [[1599, 4], [5580, 5]], [[4500, 4], [499, 21]]]) {
    for (const share of [0.55, 0.75, 1.13, 1.2, 1.3, 1.9]) {
      const cents = Math.round(left[0] * share);
      const label = left.join(' on the ') + ' to ' + cents + ', beside ' + beside.join(' on the ');
      const { state, line, gone, reads, held } = twoOfOnePayee({ left, out: beside, then: [[cents, left[1]], beside], both: true });
      assert.deepEqual(reads.filter(([, there, others]) => !there || others.join() !== String(beside[0])), [], label + ': both in the Book, no other');
      assert.deepEqual([line.amount, line.anchor, gone.amount, state.recurring.length], [cents, '2026-10-0' + left[1], beside[0], 2], label);
      assert.deepEqual(held.map((row) => row[1]), Array(10).fill(left[1]), label + ': its ten charges');
    }
  }
});

test('a purchase near the billing day of a payee\'s line is not its price once the line\'s own charge is posted', () => {
  // the line of the 17th, beside another of the 5th; its own charge of August comes on the 18th, after the purchase
  const day = (month, d) => '2026-0' + month + '-' + String(d).padStart(2, '0');
  const all = (cents, d) => [...[1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((month) => [[day(month, 5), 1099], [day(month, month === 8 ? 18 : 17), 2999]]), [day(8, d), cents]]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  for (const out of [true, false]) for (const cents of [99, 499, 1299, 2199, 2599, 3399, 4999]) for (const d of [14, 15, 16, 17]) {
    const read = (state, today, from) => {
      for (const [when, amount] of all(cents, d)) if (when > from && when <= today) charge(state, when, amount);
      detectRecurring(state, new Date(today + 'T12:00:00').getTime());
      return state.recurring.filter((entry) => entry.active && entry.amount !== 1099).map((entry) => entry.amount);
    };
    const start = () => {
      const state = newState();
      read(state, '2026-08-10', '');
      if (out) Object.assign(state.recurring.find((entry) => entry.amount === 1099), { active: false, locks: ['active'] });
      return state;
    };
    const label = cents + ' on Aug ' + d + (out ? ', the other taken out' : '');
    const daily = start();
    for (let today = 11; today <= 31; today++) {
      const book = read(daily, day(8, today), day(8, today - 1));
      // until then a price within a third of its own may be its new one, as at a payee with one line; no other
      if (today >= 18 || cents < 1950 || cents > 4048) assert.deepEqual(book, [2999], label + ', read on the ' + today);
    }
    assert.deepEqual(read(daily, day(9, 20), day(8, 31)), [2999], label);
    // a device that reads all of it at once says the same
    assert.deepEqual(read(start(), day(8, 20), '2026-08-10'), [2999], label + ', read at once');
  }
});

test('a line that ended only because the bank was not read takes up its charges at the new price; one that had stopped comes back only within a tenth of one it had', () => {
  const weeks = (months, cents, d) => months.map((month) => ['2026-' + String(month).padStart(2, '0') + '-' + String(d).padStart(2, '0'), cents]);
  const state = newState();
  for (const [when, cents] of [...weeks([1, 2, 3, 4, 5, 6], 1599, 7), ...weeks([1, 2, 3, 4, 5, 6], 4500, 21)]) charge(state, when, cents);
  detectRecurring(state, at(2026, 6, 28));
  const [moved, kept] = [1599, 4500].map((cents) => state.recurring.find((entry) => entry.amount === cents));
  // the page opened in September, before the bank answers: by the calendar both have ended
  detectRecurring(state, at(2026, 9, 10));
  assert.deepEqual([moved.active, kept.active], [false, false]);
  for (const [when, cents] of [...weeks([7, 8, 9], 1919, 7), ...weeks([7, 8], 4500, 21)]) charge(state, when, cents);
  detectRecurring(state, at(2026, 9, 10));
  assert.deepEqual([moved.active, moved.amount, moved.anchor, kept.active, state.recurring.length], [true, 1919, '2026-09-07', true, 2]);
  // it stops in September; what the payee sells on its day in December, a quarter dearer, is not its charge
  charge(state, '2026-12-07', 2399);
  for (const [when, cents] of weeks([9, 10, 11], 4500, 21)) charge(state, when, cents);
  detectRecurring(state, at(2026, 12, 10));
  assert.deepEqual([moved.active, moved.amount, moved.anchor, kept.active, state.recurring.length], [false, 1919, '2026-09-07', true, 2]);
  // some cents off its price and near its day, it is the bill again; the same on another day is not
  charge(state, '2026-12-21', 4500);
  charge(state, '2026-12-22', 1899);
  detectRecurring(state, at(2026, 12, 28));
  assert.deepEqual([moved.active, moved.anchor, kept.active], [false, '2026-09-07', true]);
  charge(state, '2027-01-08', 1899);
  detectRecurring(state, at(2027, 1, 10));
  assert.deepEqual([moved.active, moved.amount, moved.anchor, kept.active, state.recurring.length], [true, 1899, '2027-01-08', true, 2]);
});

/**
 * One payee's bill of $45.00 on the 4th beside one of $62.00 on the 21st, both charged from January to August; then what
 * `then` says comes ([month, day, cents]) in place of the first bill's own charges. What the Book says of the first,
 * asked every day from September 1 to November 30: each change with its day.
 */
function newPrices(then, { out = false, lock = '', beside = 6200 } = {}) {
  const ymd = (month, d) => '2026-' + String(month).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  const months = Array.from({ length: 11 }, (_, i) => i + 1);
  const all = [...months.map((month) => [ymd(month, 21), beside]), ...months.slice(0, 8).map((month) => [ymd(month, 4), 4500]), ...then.map(([month, d, cents]) => [ymd(month, d), cents])]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const state = newState();
  const read = (from, to) => {
    for (const [day, cents] of all) if (day > from && day <= to) charge(state, day, cents);
    detectRecurring(state, new Date(to + 'T12:00:00').getTime());
  };
  read('', '2026-08-31');
  const [bill, other] = [4500, beside].map((cents) => state.recurring.find((entry) => entry.amount === cents));
  if (out) Object.assign(other, { active: false, locks: ['active'] });
  if (lock) bill.locks = [lock];
  const said = [];
  for (let day = new Date(Date.UTC(2026, 8, 1)), last = '2026-08-31'; day < Date.UTC(2026, 11, 1); day = new Date(day.getTime() + 86400000)) {
    const today = day.toISOString().slice(0, 10);
    read(last, today);
    last = today;
    const book = state.recurring.filter((entry) => entry.active && entry !== other).map((entry) => entry.amount).join('+') || 'none';
    if (!said.length || !said[said.length - 1].endsWith(' ' + book)) said.push(today.slice(5) + ' ' + book);
  }
  return said.slice(said[0] === '09-01 4500' ? 1 : 0);
}

test('what a payee\'s bill takes for its new price, and from which day', () => {
  const monthly = (d, cents) => [9, 10, 11].map((month) => [month, d, cents]);
  const gone = '09-19 none';
  for (const out of [false, true]) {
    const says = (then, want, opts = {}) => assert.deepEqual(newPrices(then, { out, ...opts }), want, JSON.stringify(then) + (out ? ', the other out' : '') + JSON.stringify(opts));
    // within a third at once, up to three days off its day
    says(monthly(4, 3200), ['09-04 3200']);
    says(monthly(7, 5900), ['09-07 5900']);
    // from half to twice once its own is late, 37 days after the last; not under half nor over twice, nor on another day
    says(monthly(4, 2300), ['09-10 2300']);
    says(monthly(4, 8900), ['09-10 8900']);
    says(monthly(4, 2200), [gone, '11-04 2200']);
    says(monthly(4, 9100), [gone, '11-04 9100']);
    // a new price and a new day at once: followed beside a bill taken out, once its own is late; else the third charge makes
    // it a bill again, and so it does where the new day comes more than a period and a half after the last charge
    says(monthly(8, 5200), out ? ['09-10 5200'] : [gone, '11-08 5200']);
    says(monthly(12, 3800), out ? ['09-12 3800'] : [gone, '11-12 3800']);
    says(monthly(28, 5200), [gone, '11-28 5200']);
    // it stopped: a purchase of another price on another day is not its charge
    says([[9, 11, 7500]], [gone]);
    // its own is posted late, and what the other one costs is charged on its day: one more charge of the other where that one
    // is out; with both in the Book it is a purchase near its price, which shows until its own is posted
    says([[9, 5, 5200], [9, 7, 4500], [10, 4, 4500], [11, 4, 4500]], out ? [] : ['09-05 5200', '09-07 4500'], { beside: 5200 });
    // a month missed, then a new price: its own at once where the owner named the bill, which detection never ends
    says([[10, 4, 5300], [11, 4, 5300]], ['10-04 5300'], { lock: 'name' });
    says([[10, 4, 5300], [11, 4, 5300]], [gone]);
    // and at its price or within a tenth of it from its first charge, on its day or another
    for (const cents of [4500, 4725, 4100]) for (const d of [4, 12]) says([[10, d, cents], [11, d, cents]], [gone, '10-' + String(d).padStart(2, '0') + ' ' + cents]);
  }
  // so a purchase within a tenth of its price is its charge once its own is late, as at every other payee: it is held on for that
  assert.deepEqual(newPrices([[9, 14, 4100]]), ['09-14 4100', '10-30 none']);
});

/**
 * One payee's bill beside another one on the same card, each as [day, cents]: read every third day from May 1, 2026, and
 * every day from August 31 to the end of April. `out` says which the owner takes out of the Book on August 31, and a third
 * bill, `gone`, is always taken out. Counted from then on: the days without the bill in the Book, the days with any other line
 * in it but `beside`, where that one was left, and the days on which the newest charge of one left in it is on another line.
 */
function besideAnother({ bill, beside, gone = [], out = '' }) {
  const state = newState();
  const all = Object.entries({ bill, beside, gone }).flatMap(([which, rows]) => rows.map((row) => [...row, which])).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const own = { bill: [], beside: [], gone: [] };
  let next = 0;
  const read = (now) => {
    const today = new Date(now).toISOString().slice(0, 10);
    for (; next < all.length && all[next][0] <= today; next++) own[all[next][2]].push(charge(state, all[next][0], all[next][1]));
    detectRecurring(state, now);
  };
  for (let now = at(2026, 5, 1); now < at(2026, 8, 31); now += 3 * DAY_MS) read(now);
  read(at(2026, 8, 31));
  const [line, other, third] = ['bill', 'beside', 'gone'].map((which) => state.recurring.find((entry) => own[which].filter((tx) => tx.recurringId === entry.id).length > 5));
  assert.ok(line && other && line !== other && third !== line && third !== other && Boolean(third) === gone.length > 0, 'a line each');
  const isOut = { bill: ['bill', 'both'].includes(out), beside: ['beside', 'both'].includes(out), gone: Boolean(third) };
  for (const [which, entry] of Object.entries({ bill: line, beside: other, gone: third })) if (isOut[which]) Object.assign(entry, { active: false, locks: ['active'] });
  const days = { without: 0, others: 0, astray: 0 };
  for (let now = at(2026, 9, 1); now < at(2027, 5, 1); now += DAY_MS) {
    read(now);
    if (!line.active) days.without += 1;
    if (state.recurring.some((entry) => entry.active && entry !== line && (entry !== other || out))) days.others += 1;
    if ([['bill', line], ['beside', other]].some(([which, entry]) => !isOut[which] && own[which][own[which].length - 1].recurringId !== entry.id)) days.astray += 1;
  }
  return { ...days, line, other, lines: state.recurring.length, held: own.bill.filter((tx) => tx.recurringId === line.id).length };
}

/** A bill of the `d`th at `cents` every month from January 2026 to `to` (13 is January 2027); `then` gives [day, cents] of the later ones. */
const billed = (cents, d, to = 16, then = null, from = to + 1) => Array.from({ length: 16 }, (_, i) => i + 1).filter((month) => month <= to || (then && month >= from)).map((month) => {
  const [day, amount] = month <= to ? [d, cents] : then;
  return [(month > 12 ? '2027-' + String(month - 12).padStart(2, '0') : '2026-' + String(month).padStart(2, '0')) + '-' + String(day).padStart(2, '0'), amount];
});

test('a bill that moves by cents and comes up to a week after its day stays in the Book beside another of its payee', () => {
  // [days after the 9th, cents over $83.00], month by month from January
  const off = [[0, 19], [1, 27], [0, 13], [2, 6], [1, 24], [0, 31], [2, 10], [1, 17], [6, 29], [2, 8], [7, 14], [1, 21], [5, 5], [7, 26], [0, 12], [6, 30]];
  const bill = billed(8300, 9).map(([day], i) => [day.slice(0, 8) + String(9 + off[i][0]).padStart(2, '0'), 8300 + off[i][1]]);
  for (const [label, beside, out] of [
    ['one that runs', billed(6200, 21), ''], ['one that runs, taken out', billed(6200, 21), 'beside'],
    ['one that ended', billed(6200, 21, 8), ''], ['one that ended, taken out', billed(6200, 21, 8), 'beside'],
  ]) {
    const { without, others, lines, held } = besideAnother({ bill, beside, out });
    assert.deepEqual({ without, others, lines, held }, { without: 0, others: 0, lines: 2, held: 16 }, label);
  }
});

test('a line taken out of the Book that has ended takes no charge of the one in it, whose day comes near its own', () => {
  // the one taken out was last charged on August 12; the other one moves from the 3rd to near that day in November
  for (const [gone, cents] of [[4500, 6000], [6200, 4800], [599, 999], [1599, 1899]]) {
    for (const [d, share] of [[12, 1], [9, 1], [17, 1], [12, 1.05], [12, 0.95], [9, 1.2], [12, 1.3]]) {
      const label = cents + ' on the ' + d + ' at ' + share + ' of its price, beside ' + gone;
      const { without, others, line, lines, held } = besideAnother({ bill: billed(cents, 3, 10, [d, Math.round(cents * share)]), beside: billed(gone, 12, 8), out: 'beside' });
      assert.deepEqual({ without, others, lines, held }, { without: 0, others: 0, lines: 2, held: 16 }, label);
      assert.deepEqual([line.amount, line.anchor], [Math.round(cents * share), '2027-04-' + String(d).padStart(2, '0')], label);
    }
    // nor when its price becomes that of the one that ended, on its own day
    for (const dead of [2, 3, 6]) {
      const { without, others, line } = besideAnother({ bill: billed(cents, 3, 10, [3, gone]), beside: billed(gone, dead, 8), out: 'beside' });
      assert.deepEqual({ without, others, amount: line.amount }, { without: 0, others: 0, amount: gone }, cents + ' to ' + gone + ', which was charged on the ' + dead);
    }
  }
  // and it stays out when it is charged again at its price beside the one that runs
  const back = besideAnother({ bill: billed(6000, 3), beside: billed(4500, 12, 8, [12, 4500], 12), out: 'beside' });
  assert.deepEqual([back.without, back.others, back.held, back.lines], [0, 0, 16, 2]);
});

test('a bill whose day moves next to that of one taken out of the Book stays in it when that one stops, that month or the next', () => {
  for (const [gone, cents] of [[6200, 4500], [6200, 5500], [6200, 6900], [1999, 1499]]) for (const last of [8, 9]) {
    for (const [from, to] of [[3, 12], [3, 9], [6, 12], [20, 13]]) for (const share of [1, 1.05]) {
      const { without, others, lines, held } = besideAnother({ bill: billed(cents, from, 8, [to, Math.round(cents * share)]), beside: billed(gone, 12, last), out: 'beside' });
      const label = cents + ' from the ' + from + ' to the ' + to + ' at ' + share + ' of its price, beside ' + gone + ' until month ' + last;
      assert.deepEqual({ without, others, lines, held }, { without: 0, others: 0, lines: 2, held: 16 }, label);
    }
  }
});

test('a bill whose day changes places with that of one taken out of the Book stays in it, and the other out', () => {
  for (const [cents, beside] of [[4500, 6200], [1499, 1999], [6900, 6200], [999, 1799]]) for (const [d, other] of [[4, 16], [20, 9]]) {
    for (const last of [8, 9]) {
      const said = besideAnother({ bill: billed(cents, d, 9, [other, cents]), beside: billed(beside, other, last, [d, beside]), out: 'beside' });
      const label = cents + ' and ' + beside + ', the ' + d + ' and the ' + other + ', the other one after month ' + last;
      assert.deepEqual([said.without, said.others, said.lines, said.held], [0, 0, 2, 16], label);
      assert.deepEqual([said.line.amount, said.line.anchor.slice(8), said.other.amount], [cents, String(other).padStart(2, '0'), beside], label);
    }
  }
});

test('a bill that goes to the price of one taken out of the Book as that one stops stays in it', () => {
  // the last one's price had come within a tenth of the other's before
  for (const [cents, gone, before = gone] of [[4500, 6200], [6900, 6200], [1499, 1999], [4500, 4700, 6200]]) for (const [d, other] of [[4, 16], [20, 9]]) for (const last of [8, 9]) {
    const beside = billed(before, other, 5, [other, gone]).slice(0, last);
    const said = besideAnother({ bill: billed(cents, d, 8, [d, gone]), beside, out: 'beside' });
    const label = cents + ' on the ' + d + ' to ' + gone + ', which was charged on the ' + other + ' until month ' + last;
    assert.deepEqual([said.without, said.others, said.lines, said.held, said.line.amount], [0, 0, 2, 16, gone], label);
  }
});

test('a bill that goes to the price of the payee\'s other one, in a month that one is not charged, stays in the Book', () => {
  for (const [cents, beside] of [[4500, 6200], [1999, 1499]]) for (const [d, other] of [[4, 16], [20, 9]]) {
    const said = besideAnother({ bill: billed(cents, d, 8, [d, beside]), beside: billed(beside, other, 8, [other, Math.round(beside * 1.05)], 10) });
    assert.deepEqual([said.without, said.held, said.line.amount], [0, 16, beside], cents + ' on the ' + d + ' to ' + beside + ', the other on the ' + other);
  }
});

test('two bills of a payee whose prices move to each other\'s in one month are told apart by their days, a third one taken out of the Book or not', () => {
  for (const gone of [[], billed(2599, 26)]) for (const [cents, beside] of [[4500, 6200], [1499, 1999]]) {
    const dearer = Math.round(cents * 1.3);
    const said = besideAnother({ bill: billed(cents, 4, 9, [4, dearer]), beside: billed(beside, 16, 9, [16, cents]), gone });
    assert.deepEqual([said.without, said.others, said.astray, said.line.amount, said.other.amount], [0, 0, 0, dearer, cents], cents + ' and ' + beside + (gone.length ? ' and one taken out' : ''));
  }
});

test('a bill that has ended takes up nothing of one taken out of the Book whose price comes near its own', () => {
  for (const [cents, gone, to] of [[4500, 6200, 4700], [4500, 6200, 4300], [1499, 1999, 1450]]) for (const month of [10, 11]) {
    const { line, others, lines, held, without } = besideAnother({ bill: billed(cents, 4, 8), beside: billed(gone, 16, month, [16, to]), out: 'beside' });
    // charged on August 4 for the last time, it ends on September 19
    assert.deepEqual({ active: line.active, amount: line.amount, without, others, lines, held }, { active: false, amount: cents, without: 224, others: 0, lines: 2, held: 8 }, gone + ' to ' + to + ' after month ' + month);
  }
});

test('a bill that has ended is not back with a charge of the payee\'s other one, whose price came near its own, on its day', () => {
  // the other one went from $26.00 to $20.00 in June, a dollar more than the bill that ends in August. In November it comes on
  // that one's day: its own billing day moved there (taken out of the Book), or it is four days early (left in it)
  const other20 = (d, day) => [...billed(2600, d, 5), ...billed(2000, d, 10, [day, 2000]).filter(([when]) => when >= '2026-06')];
  for (const { d, beside, out } of [{ d: 17, beside: other20(5, 17), out: 'beside' }, { d: 8, beside: other20(12, 8), out: '' }]) {
    const { line, other, without, others, astray, lines } = besideAnother({ bill: billed(1900, d, 8), beside, out });
    assert.deepEqual({ active: line.active, amount: line.amount, anchor: line.anchor, others, astray, lines }, { active: false, amount: 1900, anchor: '2026-08-' + String(d).padStart(2, '0'), others: 0, astray: 0, lines: 2 }, out || 'both in the Book');
    assert.ok(without > 200 && other.active === !out && other.amount === 2000);
  }
});

test('a bill that was once taken for two lines, one of them ended, is one line in the Book: the ended one is not back with its charges', () => {
  // about $83.00 between the 9th and the 11th, no two months alike, beside $19.99 on the 18th
  const bill = [[1, 9, 8575], [2, 11, 8210], [3, 10, 8475], [4, 9, 7905], [5, 10, 8390], [6, 11, 8602], [7, 9, 8120], [8, 10, 8330], [9, 9, 8051], [10, 9, 7686], [11, 9, 8696], [12, 11, 8469],
    [13, 11, 9077], [14, 9, 8684], [15, 9, 8773], [16, 11, 8360], [17, 11, 8418], [18, 10, 8199], [19, 11, 8093], [20, 10, 8038]];
  const ymd = (month, d) => (month > 12 ? '2027-' + String(month - 12).padStart(2, '0') : '2026-' + String(month).padStart(2, '0')) + '-' + String(d).padStart(2, '0');
  const rows = [...bill.map(([month, d, cents]) => [ymd(month, d), cents]), ...bill.map(([month]) => [ymd(month, 18), 1999])].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const state = newState();
  const read = (now) => {
    const today = new Date(now).toISOString().slice(0, 10);
    while (rows.length && rows[0][0] <= today) charge(state, ...rows.shift());
    detectRecurring(state, now);
  };
  for (let now = at(2026, 1, 5); now < at(2026, 12, 21); now += 3 * DAY_MS) read(now);
  const line = state.recurring.find((entry) => entry.active && entry.amount > 7000);
  // as an older build left it: the charges to October on a line that ended, the later ones on the bill's
  state.recurring.push({ ...line, id: 'rec_old', amount: 7686, anchor: '2026-10-09', active: false });
  for (const tx of state.txs) if (tx.recurringId === line.id && tx.day <= '2026-10-09') tx.recurringId = 'rec_old';
  for (let now = at(2026, 12, 21); now < at(2027, 9, 1); now += DAY_MS) {
    read(now);
    const newest = state.txs.filter((tx) => tx.amount !== 1999).pop();
    assert.deepEqual(state.recurring.filter((entry) => entry.active).map((entry) => entry.amount).sort((a, b) => a - b), [1999, newest.amount], new Date(now).toISOString().slice(0, 10));
    assert.equal(newest.recurringId, line.id);
  }
});

test('of a late bill\'s payee, only what was charged after its last charge can be its', () => {
  for (const out of ['beside', '']) {
    const state = newState();
    for (let month = 1; month <= 8; month++) { charge(state, '2026-0' + month + '-04', 4500); charge(state, '2026-0' + month + '-16', 6200); }
    const older = charge(state, '2026-07-20', 4600);
    detectRecurring(state, at(2026, 8, 31));
    if (out) Object.assign(state.recurring.find((entry) => entry.amount === 6200), { active: false, locks: ['active'] });
    const newer = charge(state, '2026-09-13', 4600);
    detectRecurring(state, at(2026, 9, 13));
    const line = state.recurring.find((entry) => entry.anchor === '2026-09-13');
    assert.ok(line && line.active, 'the late one is held on for it');
    assert.deepEqual([older.recurringId, newer.recurringId], [null, line.id]);
  }
});

test('with every bill of a payee taken out of the Book, none comes back when its price changes', () => {
  for (const share of [0.7, 0.85, 0.92, 1.05, 1.12, 1.2, 1.33]) for (const d of [4, 9]) {
    const { line, other, others, lines } = besideAnother({ bill: billed(4500, 4, 10, [d, Math.round(4500 * share)]), beside: billed(6200, 21), out: 'both' });
    assert.deepEqual([line.active, other.active, others, lines], [false, false, 0, 2], share + ' of its price on the ' + d);
  }
});

test('a second bank check on the same day changes nothing, whichever of two prices was read last', () => {
  const ymd = (month, d) => (month > 12 ? '2027-' + String(month - 12).padStart(2, '0') : '2026-' + String(month).padStart(2, '0')) + '-' + String(d).padStart(2, '0');
  const monthly = (cents, d, from, to) => Array.from({ length: to - from + 1 }, (_, i) => [ymd(from + i, d), cents]);
  for (const { rows, from, to, gone } of [
    // the bill of the 22nd went up by more than a third in April; in May a purchase near its old price comes two days before it
    { rows: [...monthly(2239, 12, 13, 17), ...monthly(1999, 14, 13, 17), ...monthly(2659, 22, 13, 15), [ymd(15, 25), 4917], [ymd(16, 22), 3590], [ymd(16, 22), 999], [ymd(17, 20), 2741], [ymd(17, 22), 3590]], from: [2027, 3, 22], to: '2027-06-09' },
    // two charges three days apart, each of which can be the new price of the bill of the 14th
    { rows: [...monthly(1999, 14, 8, 14), ...monthly(299, 20, 8, 15), [ymd(15, 14), 3198], [ymd(15, 17), 2499]], from: [2026, 11, 22], to: '2027-04-10', gone: 299 },
    // the bill of the 4th goes to the price of the other one in the month that one misses, which comes back a little dearer
    { rows: [...monthly(1999, 4, 1, 9), ...monthly(1499, 4, 10, 14), ...monthly(1499, 16, 1, 9), ...monthly(1574, 16, 11, 14)], from: [2026, 10, 1], to: '2027-02-20' },
    // the bill of the 26th comes some days late, then stops; purchases near its price and near its day are taken for its charges
    { rows: [...monthly(999, 17, 1, 11), ...monthly(1599, 26, 1, 6), [ymd(8, 1), 1599], [ymd(9, 1), 1599], [ymd(9, 27), 1599], [ymd(8, 25), 886], [ymd(11, 10), 1698], [ymd(12, 23), 1135]], from: [2026, 6, 30], to: '2027-01-10' },
  ]) {
    const state = newState();
    const face = () => state.recurring.map((entry) => [entry.amount, entry.anchor, entry.active].join(' ')).sort();
    const held = new Set();
    for (let k = 0, today = ''; today < to; k++) {
      const now = at(from[0], from[1], from[2] + 3 * k);
      today = new Date(now).toISOString().slice(0, 10);
      rows.sort((a, b) => (a[0] < b[0] ? -1 : 1)).forEach(([when, cents], i) => { if (when <= today && !held.has(i)) { held.add(i); charge(state, when, cents); } });
      detectRecurring(state, now);
      if (gone && !k) Object.assign(state.recurring.find((entry) => entry.amount === gone), { active: false, locks: ['active'] });
      const first = face();
      detectRecurring(state, now + 60000);
      assert.deepEqual(face(), first, today);
    }
  }
});

test('a bill that comes back some cents off after a month without a charge keeps its price at every bank check when a purchase follows', () => {
  // $15.99 on the 14th and $19.99 on the 21st, whose October charge never came and whose November one is $19.98: on its day,
  // or up to a week off it; on September 4 and December 4 there is a purchase at the payee
  for (const [back, gone] of [['21', 0], ['21', 1599], ['26', 0], ['26', 1599], ['15', 0], ['28', 0]]) {
    const state = newState();
    const ymd = (month, d) => '2026-' + String(month).padStart(2, '0') + '-' + d;
    const rows = [[ymd(9, '04'), 2173], [ymd(9, '21'), 2002], [ymd(11, back), 1997], [ymd(12, '04'), 2533]];
    for (let month = 1; month <= 12; month++) rows.push([ymd(month, '14'), 1599], ...(month < 9 ? [[ymd(month, '21'), 1999]] : []));
    const book = () => state.recurring.filter((entry) => entry.active).map((entry) => entry.amount + ' on ' + entry.anchor).sort();
    for (let now = at(2026, 8, 1); now < at(2026, 12, 20); now += DAY_MS) {
      const today = new Date(now).toISOString().slice(0, 10);
      while (rows.some((row) => row[0] <= today)) charge(state, ...rows.splice(rows.findIndex((row) => row[0] <= today), 1)[0]);
      detectRecurring(state, now);
      if (gone && now === at(2026, 8, 1)) Object.assign(state.recurring.find((entry) => entry.amount === gone), { active: false, locks: ['active'] });
      const first = book();
      detectRecurring(state, now + 60000);
      assert.deepEqual(book(), first, 'back on the ' + back + ', ' + today);
      if (today >= ymd(11, '28')) assert.ok(first.includes('1997 on ' + ymd(11, back)) && first.length === (gone ? 1 : 2), 'back on the ' + back + ', ' + today + ': ' + first);
    }
  }
});

/**
 * One payee's two lines on one card, charged from May to November 22; then `odd` charges ([day, cents]) come. `gone` is
 * the price of the line the owner takes out of the Book, `left` the other's. With `mixed`, the record is as a build before
 * this one left it: every charge of the payee with the line left in the Book, which reads as the newest of them. What is
 * read is the Book and the charges of that line, after each of three bank checks.
 */
function mixedThenOneOut({ bills, odd, left, gone, mixed = false }) {
  const state = newState();
  const now = at(2026, 11, 22);
  for (const [cents, d] of bills) for (let month = 5; month <= 11; month++) if (month < 11 || d <= 22) charge(state, '2026-' + String(month).padStart(2, '0') + '-' + String(d).padStart(2, '0'), cents);
  detectRecurring(state, now);
  const [line, out] = [left, gone].map((cents) => state.recurring.find((entry) => entry.amount === cents));
  for (const [day, cents] of odd) charge(state, '2026-' + day, cents);
  detectRecurring(state, now);
  detectRecurring(state, now);
  const apart = state.txs.filter((tx) => tx.recurringId === line.id).map((tx) => tx.amount);
  if (mixed) {
    for (const tx of state.txs) tx.recurringId = line.id;
    const newest = state.txs.reduce((a, b) => (b.day > a.day ? b : a));
    Object.assign(line, { amount: newest.amount, anchor: newest.day });
  }
  Object.assign(out, { active: false, locks: ['active'] });
  const reads = [];
  for (let k = 0; k < 3; k++) {
    detectRecurring(state, now);
    reads.push({
      book: state.recurring.filter((entry) => entry.active).map((entry) => entry.amount + ' on ' + entry.anchor.slice(5)),
      held: state.txs.filter((tx) => tx.recurringId === line.id).map((tx) => tx.amount + ' on ' + tx.day.slice(5)).sort(),
    });
  }
  return { apart, reads };
}

test('a payee\'s two lines whose charges one line held are told apart at the next bank check, not at the one after it', () => {
  // the series had put all fifteen with the line of the 17th, whose billing day then reads as any of theirs
  const { apart, reads } = mixedThenOneOut({ bills: [[5200, 28], [4600, 17]], odd: [['09-20', 5200], ['10-31', 4600]], left: 4600, gone: 5200, mixed: true });
  assert.deepEqual(apart, Array(8).fill(4600), 'on this build, with both in the Book, they are apart already');
  assert.deepEqual(reads[0].held, ['05-17', '06-17', '07-17', '08-17', '09-17', '10-17', '10-31', '11-17'].map((day) => '4600 on ' + day));
  assert.deepEqual(reads[0].book, ['4600 on 11-17']);
  assert.deepEqual([reads[1], reads[2]], [reads[0], reads[0]]);
  // and when the other's price had come to stand on it: one more charge at its own is its at once
  const priced = mixedThenOneOut({ bills: [[4500, 20], [5200, 15]], odd: [['10-07', 5200], ['11-22', 5200], ['09-27', 4500]], left: 4500, gone: 5200, mixed: true });
  assert.deepEqual(priced.apart, Array(8).fill(4500));
  assert.deepEqual(priced.reads[0], { book: ['4500 on 11-20'], held: ['05-20', '06-20', '07-20', '08-20', '09-20', '09-27', '10-20', '11-20'].map((day) => '4500 on ' + day) });
  assert.deepEqual([priced.reads[1], priced.reads[2]], [priced.reads[0], priced.reads[0]]);
});

test('a line that had been given the charges of the one the owner then took out of the Book is not taken for it', () => {
  // two days apart: read by all it held, the line of the 10th bills on the 8th, at the other's price as at its own
  for (const [bills, odd, left, gone, book] of [
    [[[5200, 10], [6200, 8]], [['09-26', 5200], ['09-07', 5200], ['11-02', 6200]], 5200, 6200, '5200 on 11-10'],
    [[[4600, 18], [6200, 15]], [['09-04', 6200], ['10-09', 4600]], 4600, 6200, '4600 on 11-18'],
  ]) {
    const { apart, reads } = mixedThenOneOut({ bills, odd, left, gone, mixed: true });
    assert.ok(apart.every((cents) => cents === left), 'on this build no line holds the charges of both');
    for (const read of reads) assert.deepEqual(read.book, [book]);
  }
});

test('two odd charges of a payee are no new line once one of its lines is out of the Book; a third one makes it, as at every payee with others', () => {
  const bills = [[1599, 12], [4500, 21]];
  const two = mixedThenOneOut({ bills, odd: [['09-17', 299], ['10-19', 299]], left: 4500, gone: 1599 });
  assert.deepEqual(two.reads.map((read) => read.book), Array(3).fill(['4500 on 11-21']));
  const three = mixedThenOneOut({ bills, odd: [['09-17', 299], ['10-17', 299], ['11-17', 299]], left: 4500, gone: 1599 });
  assert.deepEqual(three.reads.at(-1).book.sort(), ['299 on 11-17', '4500 on 11-21']);
});
