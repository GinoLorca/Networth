/**
 * The payday rule's module (js/model/payrule.js): the cadence fit it took over from detection, one stream's reading
 * and the readings of a record's streams, on its own (tests/paydays.test.js reads it through the app). Every payer,
 * amount and day here is invented.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { addDays, dow } from '../js/model/dates.js';
import { fitCadence, readStream, streamPaydays, usualInterval } from '../js/model/payrule.js';

const TODAY = '2026-11-16'; // a Monday
const FLOOR = '2025-11-01';
const ago = (n) => addDays(TODAY, -n);
const row = (id, day, amount) => ({ id, day, amount });
const PAY_MINIMUM = (cadence) => (['weekly', 'biweekly', 'semimonthly', 'monthly'].includes(cadence) ? 3 : null);

/** Paychecks every `step` days, the newest `latest` days ago; `amount` in cents, or a function of the paycheck's index. */
function payroll(key, { latest = 4, step = 14, count = 12, amount = 210000 } = {}) {
  const rows = [];
  for (let k = 0; k < count; k++) rows.push(row(key + k, ago(latest + k * step), typeof amount === 'function' ? amount(k) : amount));
  return rows;
}
const read = (rows, today = TODAY, floor = FLOOR) => readStream(rows, { floor, today });
const moneyOf = (rows, reading) => rows.filter((r) => !reading.paydays.has(r.id)).map((r) => r.id).sort();

test('the rule imports dates and the cadence table only, so detection, the ledger, flows and inlets may all import it', () => {
  const source = readFileSync(new URL('../js/model/payrule.js', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/^import\s*\{([^}]*)\}\s*from\s*'([^']+)';/gm)].map((m) => [m[2], m[1].trim()]);
  assert.deepEqual(imports.map(([from]) => from).sort(), ['./dates.js', './schema.js']);
  assert.equal(imports.find(([from]) => from === './schema.js')[1], 'CADENCES');
  assert.equal(/\bimport\s*\(/.test(source), false, 'no import at run time either');
});

test('fitCadence, moved from detection: the cadence the newest occurrences fit, by the windows and the usual interval', () => {
  const every = (step, count) => Array.from({ length: count }, (_, k) => ago((count - 1 - k) * step));
  assert.deepEqual(fitCadence(every(7, 4), () => 4), { cadence: 'weekly', regularity: 1, minimum: 4 });
  // every 14 days is inside two windows (every 2 weeks, twice a month): the one nearest the usual interval wins
  assert.deepEqual(fitCadence(every(14, 3), PAY_MINIMUM), { cadence: 'biweekly', regularity: 1, minimum: 3 });
  assert.equal(fitCadence(['2026-08-15', '2026-08-31', '2026-09-15', '2026-09-30', '2026-10-15'], PAY_MINIMUM).cadence, 'semimonthly');
  assert.equal(fitCadence(every(30, 5), PAY_MINIMUM).cadence, 'monthly');
  // too few occurrences, a cadence ruled out, no interval at all
  assert.equal(fitCadence(every(14, 2), PAY_MINIMUM), null);
  assert.equal(fitCadence(every(91, 6), PAY_MINIMUM), null, 'quarterly is no pay cadence');
  assert.equal(fitCadence(every(91, 6), () => 2).cadence, 'quarterly');
  assert.equal(fitCadence(['2026-11-02'], PAY_MINIMUM), null);
  assert.equal(fitCadence([], PAY_MINIMUM), null);
  // one skipped week in thirteen still fits: three intervals in four are enough, and the break is no part of the rhythm
  const skipped = every(7, 14).filter((_, k) => k !== 6);
  assert.deepEqual(fitCadence(skipped, PAY_MINIMUM), { cadence: 'weekly', regularity: 11 / 12, minimum: 3 });
  assert.equal(usualInterval([14, 14, 28, 14]), 14);
  assert.equal(usualInterval([7, 8, 6, 7]), 7);
});

test('a young stream has no rhythm: with fewer than 3 days of deposits every deposit is a payday', () => {
  const rows = [row('a', ago(18), 210000), row('b', ago(4), 210000), row('c', ago(4), 50000)];
  const reading = read(rows);
  assert.deepEqual([...reading.paydays].sort(), ['a', 'b', 'c']);
  assert.deepEqual([reading.cadence, reading.fit, reading.rhythm], [null, null, null]);
  assert.deepEqual([reading.firstPayday, reading.lastPayday], [ago(18), ago(4)]);
  const none = read([]);
  assert.deepEqual([none.paydays.size, none.cadence, none.lastPayday, none.firstPayday], [0, null, null, null]);
  assert.equal(readStream(rows, { floor: FLOOR, today: 'soon' }).paydays.size, 0, 'no game day, nothing read');
  assert.equal(readStream(null, { floor: FLOOR, today: TODAY }).paydays.size, 0);
});

test('a regular payroll: every deposit a payday, the cadence its days fit, the first and the last payday', () => {
  const rows = payroll('p');
  const reading = read(rows);
  assert.deepEqual(moneyOf(rows, reading), []);
  assert.equal(reading.paydays.size, 12);
  assert.equal(reading.cadence, 'biweekly');
  assert.deepEqual(reading.fit, { cadence: 'biweekly', regularity: 1, minimum: 3 });
  assert.deepEqual([reading.firstPayday, reading.lastPayday], [ago(4 + 11 * 14), ago(4)]);
  assert.deepEqual(reading.rhythm, { cadence: 'biweekly', step: 14, from: null, next: addDays(TODAY, 10), usual: 210000 });
  // the order of the rows is nothing to the reading
  assert.deepEqual([...read([...rows].reverse()).paydays].sort(), [...reading.paydays].sort());
});

test('a bonus, a correction or a refund on a day of its own is money, and so is a bonus beside the paycheck on payday', () => {
  const rows = [
    ...payroll('p'),
    row('bonus', ago(9), 500000),
    row('correction', ago(25), 15000),
    row('refund', ago(40), 8000),
    row('onpayday', ago(18), 150000),
  ];
  const reading = read(rows);
  assert.deepEqual(moneyOf(rows, reading), ['bonus', 'correction', 'onpayday', 'refund']);
  // three extras among the newest 13 deposits end nothing: the paydays keep their cadence and the last payday its day
  assert.equal(reading.cadence, 'biweekly');
  assert.equal(reading.lastPayday, ago(4));
  assert.equal(reading.rhythm.next, addDays(TODAY, 10));
  // a paycheck of another size on its usual day is the payday whatever it brings: a short one, one with a bonus in it
  const odd = payroll('q', { amount: (k) => (k === 0 ? 60000 : k === 3 ? 710000 : 210000) });
  assert.deepEqual(moneyOf(odd, read(odd)), []);
});

test('a salary paid early for a holiday counts the day it lands; an hourly paycheck paid early waits for its usual day to pass', () => {
  // paid every 14 days, the next one due in 2 days: this period's paycheck lands today
  const salary = [row('early', TODAY, 210000), ...payroll('p', { latest: 12 })];
  assert.deepEqual(moneyOf(salary, read(salary)), [], 'within 15% of a steady paycheck: the payday at once');
  assert.equal(read(salary).lastPayday, TODAY);
  const hours = [118000, 64000, 152000, 90000, 171000, 73000, 139000, 101000, 160000, 82000, 127000, 66000];
  const hourly = [row('early', TODAY, 110000), ...payroll('h', { latest: 12, amount: (k) => hours[k] })];
  assert.deepEqual(moneyOf(hourly, read(hourly)), ['early'], 'money until the usual day has passed');
  assert.equal(read(hourly).lastPayday, ago(12));
  assert.deepEqual(moneyOf(hourly, read(hourly, addDays(TODAY, 2))), ['early'], 'still money on the usual day');
  assert.deepEqual(moneyOf(hourly, read(hourly, addDays(TODAY, 3))), [], 'the payday from the day after');
  // a bonus of another size on that early day never stands in for the paycheck, before or after it posts
  const bonus = [row('bonus', TODAY, 500000), ...payroll('p', { latest: 12 })];
  for (const day of [TODAY, addDays(TODAY, 1), addDays(TODAY, 2)]) assert.deepEqual(moneyOf(bonus, read(bonus, day)), ['bonus']);
  const posted = [...bonus, row('paycheck', addDays(TODAY, 2), 210000)];
  assert.deepEqual(moneyOf(posted, read(posted, addDays(TODAY, 2))), ['bonus']);
});

test('the rule reads from the shared floor to the game day, and from nothing before or after', () => {
  const rows = [...payroll('p', { count: 20 }), row('bonus', ago(9), 500000)];
  const floor = ago(130);
  const deep = read(rows, TODAY, floor);
  const shallow = read(rows.filter((r) => r.day >= floor), TODAY, floor);
  assert.deepEqual([...deep.paydays].sort(), [...shallow.paydays].sort(), 'a row before the floor changes no reading');
  assert.equal(rows.filter((r) => r.day < floor).some((r) => deep.paydays.has(r.id)), false, 'and is not read');
  assert.equal(deep.firstPayday, rows.filter((r) => r.day >= floor && r.id !== 'bonus').map((r) => r.day).sort()[0]);
  // a row dated after the game day is not read either
  const before = read(rows, ago(5));
  assert.equal(before.lastPayday, ago(18));
  assert.equal(before.paydays.has('p0'), false);
  // with no floor every row is read
  assert.equal(readStream(rows, { floor: null, today: TODAY }).paydays.size, 20);
});

test('pay by the calendar: days of the month, a weekend day paid the Friday before or on the day, or a pay every 15 days', () => {
  // twice a month, the 15th and the last day, a Saturday or a Sunday paid the Friday before
  const semi = [];
  for (let month = 2; month <= 11; month++) {
    const ym = '2026-' + String(month).padStart(2, '0');
    const last = new Date(Date.UTC(2026, month, 0)).getUTCDate();
    for (const dom of [15, last]) {
      let day = ym + '-' + String(dom).padStart(2, '0');
      if (dow(day) === 6) day = addDays(day, -1);
      else if (dow(day) === 0) day = addDays(day, -2);
      if (day <= '2026-11-13') semi.push(row('s' + semi.length, day, 182500));
    }
  }
  // read on Friday the 13th, the day November's first paycheck lands (the 15th is a Sunday)
  const friday = read(semi, '2026-11-13', '2026-02-01');
  assert.deepEqual(moneyOf(semi, friday), []);
  assert.deepEqual([friday.cadence, friday.lastPayday], ['semimonthly', '2026-11-13']);
  assert.deepEqual([friday.rhythm.step, friday.rhythm.next], [null, '2026-11-30']);
  // monthly on the 20th, whatever the weekday: the calendar's own day stays the usual day
  const monthly = Array.from({ length: 11 }, (_, k) => row('m' + k, new Date(Date.UTC(2025, 11 + k, 20)).toISOString().slice(0, 10), 420000));
  const onTheDay = read(monthly, TODAY, '2025-12-01');
  assert.deepEqual(moneyOf(monthly, onTheDay), []);
  assert.deepEqual([onTheDay.cadence, onTheDay.lastPayday, onTheDay.rhythm.next], ['monthly', '2026-10-20', '2026-11-20']);
  // a bonus four days before that payday is money, on the day it lands and after the paycheck
  const withBonus = [...monthly, row('bonus', TODAY, 500000)];
  assert.deepEqual(moneyOf(withBonus, read(withBonus, TODAY, '2025-12-01')), ['bonus']);
  assert.equal(read(withBonus, TODAY, '2025-12-01').rhythm.next, '2026-11-20', 'and the usual day stays the 20th');
  const posted = [...withBonus, row('m11', '2026-11-20', 420000)];
  assert.deepEqual(moneyOf(posted, read(posted, '2026-11-21', '2025-12-01')), ['bonus']);
  assert.equal(read(posted, '2026-11-21', '2025-12-01').lastPayday, '2026-11-20');
  // a pay every 15 days fits the twice-a-month window, and is read on its own step
  const fifteen = payroll('f', { latest: 11, step: 15, count: 14, amount: 150400 });
  const stepped = read(fifteen);
  assert.deepEqual(moneyOf(fifteen, stepped), []);
  assert.deepEqual([stepped.cadence, stepped.rhythm.step, stepped.rhythm.next], ['semimonthly', 15, addDays(TODAY, 4)]);
});

test('streamPaydays: each stream\'s linked bank deposits from the floor, read once and kept until they change', () => {
  const tx = (id, streamId, day, amount, more = {}) => ({ id, streamId, day, amount, source: 'bank', kind: 'income', flow: 'in', matchId: null, ...more });
  const first = payroll('p').map((r) => tx(r.id, 'stream-a', r.day, r.amount));
  const second = payroll('q', { step: 7, latest: 7, amount: 64000 }).map((r) => tx(r.id, 'stream-b', r.day, r.amount));
  const state = {
    txs: [
      ...first,
      tx('bonus', 'stream-a', ago(9), 500000),
      tx('old', 'stream-a', '2025-10-20', 210000),
      ...second,
      tx('pending', 'stream-b', TODAY, 64000, { pending: true }),
      tx('unlinked', null, ago(3), 9900),
      tx('tapped', 'stream-a', ago(2), 210000, { source: 'manual' }),
      tx('superseded', 'stream-a', ago(2), 210000, { matchId: 'other' }),
      tx('refunded', 'stream-a', ago(2), 4000, { kind: 'refund' }),
      tx('spent', 'stream-a', ago(2), 4000, { kind: 'spend', flow: 'out' }),
      tx('tomorrow', 'stream-a', addDays(TODAY, 1), 210000),
      null,
    ],
  };
  const readings = streamPaydays(state, TODAY, FLOOR);
  assert.deepEqual([...readings.keys()].sort(), ['stream-a', 'stream-b']);
  const a = readings.get('stream-a');
  assert.deepEqual([...a.paydays].sort(), first.map((r) => r.id).sort(), 'the paychecks; the bonus is money');
  assert.equal(['old', 'tapped', 'superseded', 'refunded', 'spent', 'tomorrow'].some((id) => a.paydays.has(id)), false);
  assert.deepEqual([a.cadence, a.lastPayday], ['biweekly', ago(4)]);
  const b = readings.get('stream-b');
  assert.equal(b.paydays.has('pending'), true, 'a pending deposit is read, as detection reads it: this week\'s payday');
  assert.deepEqual([b.cadence, b.paydays.size, b.lastPayday], ['weekly', 13, TODAY]);
  // the same record on the same day: the readings kept
  const again = streamPaydays(state, TODAY, FLOOR);
  assert.equal(again.get('stream-a'), a);
  assert.equal(again.get('stream-b'), b);
  // a deposit's amount, the game day or the floor changes its stream's reading and no other's
  state.txs.find((t) => t && t.id === 'bonus').amount = 210000;
  const changed = streamPaydays(state, TODAY, FLOOR);
  assert.notEqual(changed.get('stream-a'), a);
  assert.equal(changed.get('stream-b'), b);
  assert.notEqual(streamPaydays(state, addDays(TODAY, 1), FLOOR).get('stream-b'), b);
  assert.deepEqual([...streamPaydays(state, addDays(TODAY, 1), FLOOR).get('stream-b').paydays].sort(), [...b.paydays].sort());
  // the readings of several game days are kept side by side (one refresh makes ledgers of today and of up to 13 earlier
  // weeks): each day's reading is made once, and read again after the others; past 16 a stream's oldest goes
  const days = Array.from({ length: 14 }, (_, k) => addDays(TODAY, -7 * k));
  const made = days.map((day) => streamPaydays(state, day, FLOOR).get('stream-b'));
  assert.equal(new Set(made).size, 14, 'a reading a game day');
  assert.deepEqual(days.map((day) => streamPaydays(state, day, FLOOR).get('stream-b') === made[days.indexOf(day)]), days.map(() => true), 'each kept through the 13 others');
  assert.equal(streamPaydays(state, TODAY, FLOOR).get('stream-b'), made[0], 'and today\'s after them');
  for (let k = 20; k < 40; k++) streamPaydays(state, addDays(TODAY, -k), FLOOR);
  assert.notEqual(streamPaydays(state, days[5], FLOOR).get('stream-b'), made[5], 'after 20 other game days a reading is made again');
  assert.deepEqual([...streamPaydays(state, days[5], FLOOR).get('stream-b').paydays].sort(), [...made[5].paydays].sort(), 'the same reading, made again');
  // a later floor reads fewer rows; with no floor every linked deposit is read (the lone old one is money)
  assert.equal(streamPaydays(state, TODAY, ago(60)).get('stream-a').firstPayday, ago(60));
  assert.equal(streamPaydays(state, TODAY, ago(60)).get('stream-a').paydays.size, 5);
  const whole = streamPaydays(state, TODAY, null).get('stream-a');
  assert.deepEqual([whole.firstPayday, whole.paydays.size, whole.paydays.has('old')], [ago(158), 12, false]);
  // nothing to read
  assert.equal(streamPaydays(null, TODAY, FLOOR).size, 0);
  assert.equal(streamPaydays({ txs: [] }, TODAY, FLOOR).size, 0);
  assert.equal(streamPaydays(state, 'soon', FLOOR).size, 0);
});

/* ------------------------------------------------- the rhythm of paychecks moved inside their slots; a payday in parts */

/** A payroll every `step` days from `first` to `until`; `moved` maps a usual day to the day that paycheck was paid instead. */
function dated(key, first, step, until, amount, moved = {}) {
  const rows = [];
  for (let day = first, k = 0; day <= until; day = addDays(day, step), k++) rows.push(row(key + k, moved[day] || day, amount));
  return rows;
}
/** The record as it stood on `day`: the rows posted by then. */
const postedBy = (rows, day) => rows.filter((r) => r.day <= day);
/** Every day from `from` to `to`. */
function daysFrom(from, to) {
  const days = [];
  for (let day = from; day <= to; day = addDays(day, 1)) days.push(day);
  return days;
}
/** On every read day the payroll is pay on `cadence`, every paycheck posted by then a payday and the newest the last payday. */
function staysPay(rows, cadence, from, to) {
  for (const day of daysFrom(from, to)) {
    const posted = postedBy(rows, day);
    const reading = read(posted, day, rows[0].day);
    assert.equal(reading.cadence, cadence, 'the cadence read on ' + day);
    assert.notEqual(reading.rhythm, null, 'pay on ' + day);
    assert.deepEqual(moneyOf(posted, reading), [], 'every paycheck a payday on ' + day);
    assert.equal(reading.lastPayday, posted[posted.length - 1].day, 'the last payday on ' + day);
  }
}

test('a weekly Monday payroll whose bank-holiday Mondays are paid the Friday before stays weekly, on every day of a year', () => {
  // seven bank-holiday Mondays in the span, each paid 3 days early; no other deposit at all
  const rows = dated('m', '2025-06-02', 7, '2026-11-16', 98400, {
    '2025-09-01': '2025-08-29', '2025-10-13': '2025-10-10', '2026-01-19': '2026-01-16', '2026-02-16': '2026-02-13',
    '2026-05-25': '2026-05-22', '2026-09-07': '2026-09-04', '2026-10-12': '2026-10-09',
  });
  staysPay(rows, 'weekly', '2025-10-01', '2026-11-16');
});

test('a weekly Friday payroll paid on the Wednesday in three holiday weeks stays weekly, on every day of a year', () => {
  // one holiday week, then two a week apart a month later: three paychecks 2 days early among the newest 13
  const rows = dated('f', '2025-06-06', 7, '2026-11-13', 98400, { '2025-11-28': '2025-11-26', '2025-12-26': '2025-12-24', '2026-01-02': '2025-12-31' });
  staysPay(rows, 'weekly', '2025-10-01', '2026-11-16');
});

test('a new weekly job with five paychecks, one of them 3 days early, is pay and weekly', () => {
  // Fridays; the fourth paycheck comes on the Tuesday
  const rows = [row('a', ago(31), 88000), row('b', ago(24), 88000), row('c', ago(17), 88000), row('early', ago(13), 88000), row('e', ago(3), 88000)];
  const reading = read(rows);
  assert.equal(reading.cadence, 'weekly');
  assert.notEqual(reading.rhythm, null);
  assert.deepEqual(moneyOf(rows, reading), []);
  assert.deepEqual([reading.firstPayday, reading.lastPayday, reading.rhythm.next], [ago(31), ago(3), addDays(TODAY, 4)]);
});

test('a payroll paid in two deposits every payday counts both from its first payday, under a deep floor and one that begins mid-record', () => {
  const rows = [];
  for (let k = 0; k < 16; k++) rows.push(row('net' + k, ago(4 + k * 14), 131500), row('more' + k, ago(4 + k * 14), 76500));
  for (const floor of [FLOOR, ago(120), ago(75)]) {
    const since = rows.filter((r) => r.day >= floor);
    const reading = read(rows, TODAY, floor);
    assert.deepEqual(moneyOf(since, reading), [], 'both deposits of every payday since ' + floor);
    assert.equal(reading.paydays.size, since.length);
    assert.equal(reading.cadence, 'biweekly');
    assert.deepEqual([reading.firstPayday, reading.lastPayday], [since.map((r) => r.day).sort()[0], ago(4)]);
  }
  // a new payroll paid this way: nothing turns to money the day its third payday posts, or after
  const young = rows.filter((r) => r.day >= ago(40));
  assert.equal(young.length, 6);
  for (const day of [ago(32), ago(18), ago(5), ago(4), TODAY]) {
    const posted = postedBy(young, day);
    assert.deepEqual(moneyOf(posted, read(posted, day)), [], 'read on ' + day);
  }
  assert.equal(read(young).cadence, 'biweekly');
});

test('a payroll that starts paying in two deposits later keeps the second deposit of its first 3 such paydays as money', () => {
  // fourteen paydays, the newest five with a second deposit
  const rows = [...payroll('p', { count: 14 }), ...[0, 1, 2, 3, 4].map((k) => row('second' + k, ago(4 + k * 14), 76500))];
  const reading = read(rows);
  assert.deepEqual(moneyOf(rows, reading), ['second2', 'second3', 'second4'], 'the fourth and the fifth are part of their paydays');
  assert.equal(reading.cadence, 'biweekly');
});

test('a bonus beside the paycheck on 2 of the first 6 paydays stays money', () => {
  // fourteen paydays; a bonus on the same day as the paycheck of two of them
  const rows = [...payroll('p', { count: 14 }), row('bonus1', ago(4 + 6 * 14), 50000), row('bonus2', ago(4 + 4 * 14), 65000)];
  assert.deepEqual(moneyOf(rows, read(rows)), ['bonus1', 'bonus2']);
  // under a floor that begins mid-record they are on the fourth and the sixth payday read: two of the first 6
  const floor = ago(4 + 9 * 14);
  const since = rows.filter((r) => r.day >= floor);
  assert.equal(new Set(since.map((r) => r.day)).size, 10);
  assert.deepEqual(moneyOf(since, read(rows, TODAY, floor)), ['bonus1', 'bonus2']);
  // and so they are read the day the second one posts, the sixth payday since that floor
  const sixth = ago(4 + 4 * 14);
  assert.deepEqual(moneyOf(postedBy(since, sixth), read(postedBy(rows, sixth), sixth, floor)), ['bonus1', 'bonus2']);
});

test('parts, later: a second deposit read as money turns to part of its payday the day the third two-deposit payday posts, and never back', () => {
  // one deposit on paydays 1 to 3, two from the 4th; eight paydays so far
  const dayOf = (n) => ago(4 + (8 - n) * 14);
  const rows = [...payroll('p', { count: 8 }), ...[4, 5, 6, 7, 8].map((n) => row('second' + n, dayOf(n), 76500))];
  const moneyOn = (day) => moneyOf(postedBy(rows, day), read(postedBy(rows, day), day));
  assert.deepEqual(moneyOn(dayOf(4)), ['second4']);
  assert.deepEqual(moneyOn(dayOf(5)), ['second4', 'second5']);
  assert.deepEqual(moneyOn(addDays(dayOf(6), -1)), ['second4', 'second5'], 'still money the day before');
  for (const day of daysFrom(dayOf(6), TODAY)) assert.deepEqual(moneyOn(day), [], 'part of their paydays on ' + day);
});

/* ------------------------------------------------------------------------------- the guard, and pay by the calendar */

/** Rows from the 'MM-DD' days of `year`, in order: a day with a star is an extra; `amountOf(k, extra)` is the row's amount in cents. */
function listed(year, days, amountOf) {
  return days.trim().split(/\s+/).map((token, k) => {
    const extra = token.endsWith('*');
    return row((extra ? 'extra' : 'pay') + year + String(k).padStart(2, '0'), year + '-' + token.replace('*', ''), amountOf(k, extra));
  });
}
const extrasOf = (rows) => rows.filter((r) => r.id.startsWith('extra')).map((r) => r.id).sort();

/** Twice a month on the days `doms` (0 is the last day), a Saturday or a Sunday paid the Friday before, from `from` to `to`. */
function twiceAMonth(key, from, to, doms, amount) {
  const rows = [];
  let [year, month] = from.split('-').map(Number);
  for (; year + '-' + String(month).padStart(2, '0') <= to.slice(0, 7); month === 12 ? ((month = 1), (year += 1)) : (month += 1)) {
    for (const dom of doms) {
      const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
      let day = year + '-' + String(month).padStart(2, '0') + '-' + String(dom || last).padStart(2, '0');
      if (dow(day) === 6) day = addDays(day, -1);
      else if (dow(day) === 0) day = addDays(day, -2);
      if (day >= from && day <= to) rows.push(row(key + rows.length, day, amount));
    }
  }
  return rows;
}

test('deposits on any days fill weekly slots: a young twice-a-month record with 4 extras in 6 weeks does not read as weekly', () => {
  // three paychecks on the 15th and the 1st, four extras between them; the fourth paycheck on the last day of October
  const amounts = [214000, 31000, 214000, 12500, 214000, 9000, 405000, 214000, 214000];
  const rows = listed('2026', '09-15 09-26* 10-01 10-10* 10-15 10-26* 10-27* 10-31 11-13', (k) => amounts[k]);
  for (const day of daysFrom('2026-09-15', '2026-11-16')) {
    const reading = read(postedBy(rows, day), day, '2026-09-01');
    assert.notEqual(reading.cadence, 'weekly', 'read on ' + day);
    assert.notEqual(reading.cadence, 'biweekly', 'read on ' + day);
  }
  // counted on the usual days of weekly slots these paydays would fit; fewer than 3 in 4 are within a day of them
  const reading = read(postedBy(rows, '2026-11-05'), '2026-11-05', '2026-09-01');
  assert.deepEqual([reading.cadence, reading.rhythm], [null, null], 'no rhythm, as before the change');
});

test('a salary on the 1st and the 15th with one extra a week after a payday stays twice a month on every read day', () => {
  // on its day every time (a weekend the Friday before); the extra splits one gap into 7 and 7 days
  const rows = [...twiceAMonth('s', '2025-10-15', '2026-12-31', [1, 15], 258000), row('extra', '2026-07-08', 560000)];
  for (const day of daysFrom('2026-07-08', '2026-12-31')) {
    const posted = postedBy(rows, day);
    const reading = read(posted, day, '2025-10-01');
    assert.equal(reading.cadence, 'semimonthly', 'the cadence read on ' + day);
    assert.deepEqual(moneyOf(posted, reading), ['extra'], 'the extra, and only the extra, money on ' + day);
  }
});

test('a payroll on the 15th and the last day is not read a day off: every paycheck its payday, the newest one too', () => {
  // hourly, a weekend paid the Friday before, landing on its day or the day after; five extras
  const cents = [304500, 181300, 291000, 9500, 251800, 305300, 291500, 246000, 204800, 247100, 274900, 341500, 290000, 190400,
    291900, 186900, 337700, 151400, 34700, 230500, 218800, 735700, 324300, 230900, 170200];
  const rows = listed('2026', `01-16 01-31 02-14 02-22* 02-28 03-13 03-31 04-16 04-30 05-16 05-29 06-13 06-19* 06-30 07-15 08-01
    08-14 09-01 09-05* 09-15 09-30 10-07* 10-16 10-30 11-13`, (k) => cents[k]);
  for (const day of daysFrom('2026-09-15', '2026-11-16')) {
    const posted = postedBy(rows, day);
    const reading = read(posted, day, '2026-01-13');
    assert.equal(reading.cadence, 'semimonthly', 'the cadence read on ' + day);
    assert.deepEqual(moneyOf(posted, reading), extrasOf(posted), 'the extras, and only the extras, money on ' + day);
    assert.equal(reading.lastPayday, posted.filter((r) => r.id.startsWith('pay')).pop().day, 'the last payday on ' + day);
  }
});

const DAY_BEFORE_2025 = '09-14 09-30 10-14 10-30 11-13 11-30 12-14 12-31';
const DAY_BEFORE_2026 = `01-14 01-29 02-12 02-26 03-12 03-31 04-14 04-30 05-14 05-31 06-12 06-30 07-14 07-30 08-13 08-31
  09-14 09-30 10-14 10-29 11-12`;

test('a twice-a-month payroll paid the day before, with one holiday paycheck, stays pay', () => {
  // the 1st and the 15th, paid the day before; the paycheck of mid June comes 3 days early. By the end of August its
  // newest 13 paydays are 12 to 19 days apart, fewer than 3 in 4 of them inside the twice-a-month window, and the
  // stream had no rhythm for a month: the paydays are counted on the usual days of their slots (ownFit)
  const rows = [...listed('2025', DAY_BEFORE_2025, () => 164200), ...listed('2026', DAY_BEFORE_2026, () => 164200)];
  for (const day of daysFrom('2026-06-12', '2026-11-16')) {
    const posted = postedBy(rows, day);
    const reading = read(posted, day, '2025-09-01');
    assert.equal(reading.cadence, 'semimonthly', 'the cadence read on ' + day);
    assert.notEqual(reading.rhythm, null, 'pay on ' + day);
    assert.deepEqual(moneyOf(posted, reading), [], 'every paycheck a payday on ' + day);
  }
});

test('the same payroll read from a floor 6 months back stays pay, whatever days of the month its schedule is read on', () => {
  // from 12 days of deposits the schedule read is the 1st and the 14th (the early paycheck fits it as a Sunday paid the
  // Friday before). Its usual days are 11 to 19 days apart, so counted on those the paydays fit twice a month at 7 gaps
  // in 11, the stream read as monthly for two weeks with two paychecks as money, then had no rhythm for a month: by
  // the calendar the paydays are counted on their slots, a period apart
  const rows = listed('2026', DAY_BEFORE_2026, () => 164200);
  for (const day of daysFrom('2026-06-12', '2026-11-16')) {
    const posted = postedBy(rows, day);
    const reading = read(posted, day, '2026-01-01');
    assert.equal(reading.cadence, 'semimonthly', 'the cadence read on ' + day);
    assert.deepEqual(moneyOf(posted, reading), [], 'every paycheck a payday on ' + day);
  }
});

test('a young twice-a-month record is read on its paychecks until its extras outnumber them; then it is no pay, never read on the extras\' days', () => {
  // Three paychecks (the 15th and the 1st) in a job's first six weeks, and four extras. While the extras are no more than
  // the paychecks every day reads right. The known limit (the lead's decision: rare, it takes four extras against three
  // paychecks in a job's first six weeks): from the fourth extra, 10-27, until the job has more paychecks than extras
  // again (the fifth, 11-13), the payer is no pay stream, as it is none on any of these days for the fit on every deposit
  // day. On those days the extras gather on the 26th and the day beside it better than the paychecks on theirs, and the
  // record used to be read on them: the paychecks money, the extras paydays (accountsFor)
  const amounts = [214000, 31000, 214000, 12500, 214000, 9000, 405000, 214000, 214000];
  const rows = listed('2026', '09-15 09-26* 10-01 10-10* 10-15 10-26* 10-27* 10-31 11-13', (k) => amounts[k]);
  const on = (day) => { const posted = postedBy(rows, day); return [posted, read(posted, day, '2026-09-01')]; };
  for (const day of daysFrom('2026-10-15', '2026-10-26')) {
    const [posted, reading] = on(day);
    assert.equal(reading.cadence, 'semimonthly', 'the cadence read on ' + day);
    assert.deepEqual(moneyOf(posted, reading), extrasOf(posted), 'the extras, and only the extras, money on ' + day);
  }
  for (const day of daysFrom('2026-10-27', '2026-11-12')) {
    const [posted, reading] = on(day);
    assert.deepEqual([reading.cadence, reading.rhythm, moneyOf(posted, reading)], [null, null, []], 'no rhythm on ' + day + ': nothing read on the extras\' days');
    assert.equal(fitCadence(posted.map((r) => r.day), PAY_MINIMUM), null, 'nor by the fit on every deposit day');
  }
  for (const day of daysFrom('2026-11-13', '2026-11-16')) {
    const [posted, reading] = on(day);
    assert.deepEqual([reading.cadence, moneyOf(posted, reading), reading.lastPayday], ['semimonthly', extrasOf(posted), '2026-11-13'], 'read on its paychecks again on ' + day);
  }
});

test('a new monthly job with as many extras as paychecks is no pay, never read with an extra as its payday', () => {
  // the 1st, a weekend the Friday before: three paychecks (10-29 is paid a day early), and an extra after each. With the
  // third extra, on Monday 11-02, the schedule that gathers the most is "the 1st, a weekend paid the Monday after": the
  // extra was its payday, the paycheck of 10-29 money and the last payday 4 days late. Half of its days is not more than
  // half: no pay from that day, as for the fit on every deposit day; until then every day reads right
  const amounts = [282500, 16200, 282500, 710800, 282500, 556900];
  const rows = listed('2026', '09-01 09-20* 09-30 10-12* 10-29 11-02*', (k) => amounts[k]);
  for (const day of daysFrom('2026-10-31', '2026-11-16')) {
    const posted = postedBy(rows, day);
    const reading = read(posted, day, '2026-08-20');
    if (day < '2026-11-02') assert.deepEqual([reading.cadence, moneyOf(posted, reading), reading.lastPayday], ['monthly', extrasOf(posted), '2026-10-29'], 'read on ' + day);
    else assert.deepEqual([reading.cadence, reading.rhythm, moneyOf(posted, reading)], [null, null, []], 'no rhythm on ' + day);
  }
});

/* ---------------------------------------------------------- what the search for a cadence may find, and what it may not */

test('a monthly pay is never read as twice a month: a schedule with one day of the month has its slots a month apart', () => {
  // a new job paid on the 25th, a weekend or a bank holiday the business day before: Friday 04-24 for a Saturday, Friday
  // 05-22 for Memorial Day, then 06-25 and on. Two gaps of 28 and 34 days fit no cadence, so every cadence is tried; for
  // twice a month no two of its days of the month are 13 days apart, so that schedule has one day, a slot a month. Its
  // slots were counted half a month apart: the salary read as twice a month from its third paycheck to its fourth and
  // on, twice its take-home a month and a payday every two weeks
  const rows = ['04-24', '05-22', '06-25', '07-24', '08-25', '09-25', '10-23'].map((day, k) => row('m' + k, '2026-' + day, 318000));
  for (const day of daysFrom('2026-06-25', '2026-11-16')) {
    const posted = postedBy(rows, day);
    const reading = read(posted, day, '2026-04-10');
    assert.equal(reading.cadence, 'monthly', 'the cadence read on ' + day);
    assert.deepEqual(moneyOf(posted, reading), [], 'every paycheck a payday on ' + day);
    assert.equal(reading.lastPayday, posted[posted.length - 1].day, 'the last payday on ' + day);
  }
  // paid on the last Friday of the month: 28 or 35 days apart, by no day of the month. Not always a pay (as before the
  // rule), but never twice a month
  const fridays = [];
  for (let day = '2025-06-27'; day <= '2026-11-16'; day = addDays(day, 7)) if (addDays(day, 7).slice(5, 7) !== day.slice(5, 7)) fridays.push(row('f' + fridays.length, day, 318000));
  assert.equal(fridays.length, 17);
  for (const back of [120, 180, 300]) {
    for (const day of daysFrom('2025-11-01', '2026-11-16')) {
      const floor = addDays(day, -back);
      const since = postedBy(fridays, day).filter((r) => r.day >= floor);
      const { cadence } = read(since, day, floor);
      assert.ok(cadence === null || cadence === 'monthly', 'read on ' + day + ', ' + back + ' days deep: ' + cadence);
    }
  }
});

/** A repeatable draw in [0, 1), so an irregular payer is the same on every run. */
function draws(seed) {
  let x = seed;
  return () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; };
}

test('a payer that deposits often on no rhythm is no pay: the search for a cadence finds none that accounts for it', () => {
  // one deposit near the usual day of nearly every slot, whatever the cadence tried, and most of the money beside them:
  // each of these read as weekly, every 14 days or twice a month on nearly every day, and changed from one to another
  const payouts = []; // a card processor, every weekday
  const cashouts = []; // cash-outs on 3 days in 7, any day
  const sittings = []; // one price, on 2 days in 7
  const draw = draws(20261116);
  for (let k = 0; k < 280; k++) {
    if (![0, 6].includes(dow(ago(k)))) payouts.push(row('c' + k, ago(k), 8000 + Math.round(draw() * 22000)));
    if (draw() < 3 / 7) cashouts.push(row('v' + k, ago(k), 5000 + Math.round(draw() * 20000)));
    if (draw() < 2 / 7) sittings.push(row('s' + k, ago(k), 9500));
  }
  for (const [name, rows] of [['payouts every weekday', payouts], ['cash-outs 3 days in 7', cashouts], ['one price, 2 days in 7', sittings]]) {
    for (const day of daysFrom(ago(45), TODAY)) {
      const posted = postedBy(rows, day);
      const reading = read(posted, day);
      assert.deepEqual([reading.cadence, reading.rhythm], [null, null], name + ', read on ' + day + ': ' + JSON.stringify(reading.rhythm));
      assert.equal(reading.paydays.size, posted.length, name + ': every deposit as before the rule');
    }
  }
});

test('a payroll whose schedule moves keeps every paycheck a payday, one paid by the hour too', () => {
  // every 14 days, then a week later than its day for good (a payroll provider's change), or 4 days later: each paycheck
  // on the new days is outside every slot of the old ones, in a period that ended empty, until the usual day follows (7
  // paychecks on). A salary was told by its usual size; hours of $900 to $2,394 were held to the same 15%, so an hourly
  // payroll read up to 6 paychecks as money, its last payday the one before the move
  const hours = [118, 64, 152, 90, 171, 73, 139, 101, 160, 82, 127, 66, 148, 95, 131, 78];
  for (const [name, amountOf] of [['a salary', () => 210000], ['by the hour', (k) => hours[k % 16] * 1400]]) {
    for (const gap of [21, 18]) {
      const rows = [];
      let day = ago(420);
      for (let k = 0; day <= TODAY; k++) { rows.push(row('p' + String(k).padStart(2, '0'), day, amountOf(k))); day = addDays(day, k === 17 ? gap : 14); }
      const moved = rows[18].day;
      for (const today of daysFrom(moved, addDays(moved, 150))) {
        const posted = postedBy(rows, today);
        const reading = read(posted, today, ago(420));
        const on = name + ', ' + gap + ' days after the last on the old days, read on ' + today;
        assert.equal(reading.cadence, 'biweekly', on);
        assert.deepEqual(moneyOf(posted, reading), [], on + ': every paycheck a payday');
        assert.equal(reading.lastPayday, posted[posted.length - 1].day, on + ': the last payday');
      }
    }
  }
  // a lump unlike a paycheck in a period that ended empty is still money, for the hourly payroll as for the salary
  const hourly = payroll('h', { latest: 30, amount: (k) => hours[k] * 1400 });
  const lump = [...hourly, row('lump', ago(9), 650000)];
  assert.deepEqual(moneyOf(lump, read(lump)), ['lump']);
});

test('a payroll that also pays a small refund most weeks stays pay: money unlike a paycheck says nothing against its rhythm', () => {
  // $2,480 every 14 days, and expense refunds of $31 to $118 on 26 days of the same 280: more days of refunds than of
  // paychecks, none of them like one
  const pay = payroll('p', { count: 20, amount: 248000 });
  const paid = new Set(pay.map((r) => r.day));
  const refunds = [];
  for (let k = 7, n = 0; k < 270; k += 6 + ((n * 5) % 9), n++) if (!paid.has(ago(k))) refunds.push(row('refund' + n, ago(k), 3100 + ((n * 37) % 88) * 100));
  assert.ok(refunds.length > pay.length, refunds.length + ' refunds, ' + pay.length + ' paychecks');
  const rows = [...pay, ...refunds].sort((a, b) => (a.day < b.day ? -1 : 1));
  for (const day of daysFrom(ago(45), TODAY)) {
    const posted = postedBy(rows, day);
    const reading = read(posted, day);
    assert.equal(reading.cadence, 'biweekly', 'the cadence read on ' + day);
    assert.equal(reading.lastPayday, posted.filter((r) => r.id.startsWith('p')).pop().day, 'the last payday on ' + day);
    assert.deepEqual(moneyOf(posted, reading), posted.filter((r) => r.id.startsWith('refund')).map((r) => r.id).sort(), 'the refunds, and only the refunds, money on ' + day);
  }
});

/* ------------------------------------------------------- whole records, read day by day */

/** Rows from [day, dollars] pairs, by day: the paychecks (p0, p1, ...) and the extras (x0, ...), which are money. */
function rowsOf(paychecks, extras = [], words = null) {
  const made = (key) => ([day, usd], k) => ({ ...row(key + k, day, Math.round(usd * 100)), ...(words && { raw: words, fp: 'a|' + day + '|' + Math.round(usd * 100) + '|' + k }) });
  return [...paychecks.map(made('p')), ...extras.map(made('x'))].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

/** `count` paychecks of `usd`, every `step` days from a day on. */
const every = (from, step, count, usd) => Array.from({ length: count }, (_, k) => [addDays(from, k * step), usd]);

/**
 * On every day from `from` to `to`: every paycheck posted is a payday and every extra money, the last paycheck is the last
 * payday, and the pay reads as `cadence` (undefined: any, as detection fits its days).
 */
function readsRight(name, rows, { cadence, floor, from, to = TODAY }) {
  for (const day of daysFrom(from, to)) {
    const posted = postedBy(rows, day);
    const reading = read(posted, day, floor);
    const at = name + ', read on ' + day;
    if (cadence !== undefined) assert.equal(reading.cadence, cadence, at);
    assert.deepEqual(moneyOf(posted, reading), posted.filter((r) => r.id.startsWith('x')).map((r) => r.id).sort(), at + ': the extras, and only they, are money');
    assert.equal(reading.lastPayday, posted.filter((r) => r.id.startsWith('p')).pop().day, at + ': the last payday');
  }
}

/** On every day from `from` to `to`: no rhythm, every deposit a payday. */
function readsNoPay(name, rows, { floor, from, to = TODAY }) {
  for (const day of daysFrom(from, to)) {
    const posted = postedBy(rows, day);
    const reading = read(posted, day, floor);
    assert.equal(reading.cadence, null, name + ', read on ' + day);
    assert.equal(reading.paydays.size, posted.length, name + ', read on ' + day);
  }
}

test('a payer of no rhythm is no pay in its first months, though a schedule can be found that a few of its deposits keep', () => {
  // 8 transfers in 5 weeks: 6 of them on some weekly schedule or other
  const transfers = [['2026-09-01', 249.26], ['2026-09-02', 287.24], ['2026-09-10', 178.81], ['2026-09-17', 274], ['2026-09-22', 86.55], ['2026-09-28', 286.54], ['2026-10-05', 230.38], ['2026-10-07', 150]];
  readsNoPay('8 transfers, no words to read', rowsOf(transfers), { floor: '2026-01-20', from: '2026-10-07' });
  readsNoPay('8 transfers from a person', rowsOf(transfers, [], 'FROM ROBIN VALE'), { floor: '2026-01-20', from: '2026-09-10' });
  // $120 every Tuesday and most Fridays: a weekly pay on either day leaves as many of the same amount as money
  const twice = [];
  for (const [k, [day, usd]] of every('2026-02-03', 7, 42, 120).entries()) twice.push([day, usd], ...([2, 7, 11, 16, 22, 27, 33].includes(k) ? [] : [[addDays(day, 3), usd]]));
  readsNoPay('$120 twice a week', rowsOf(twice.filter(([day]) => day <= TODAY)), { floor: '2026-01-20', from: '2026-03-01' });
});

test('a new payer whose words say nothing of pay needs 6 paydays; one the bank calls payroll, 3', () => {
  const fees = [['2026-09-04', 300], ['2026-09-18', 300], ['2026-09-21', 300], ['2026-10-02', 300], ['2026-10-16', 300]];
  const last = (words) => read(rowsOf(fees, [], words), '2026-10-20', '2026-08-01');
  assert.equal(last('FROM ROBIN VALE').cadence, null, 'a person');
  const pay = last('CEDAR ROW PAYROLL');
  assert.equal(pay.cadence, 'biweekly');
  assert.deepEqual(moneyOf(rowsOf(fees), pay), ['p2'], 'the deposit between two paychecks is money');
  // one of its deposits is enough: a bank words a correction or a first paycheck in its own way
  const mixed = rowsOf(fees, [], 'CEDAR ROW LLC').map((r, k) => (k === 0 ? { ...r, raw: 'CEDAR ROW PAYROLL' } : r));
  const none = mixed.map((r) => ({ ...r, raw: 'FROM ROBIN VALE' }));
  assert.equal(read(mixed, '2026-10-20', '2026-08-01').cadence, 'biweekly');
  assert.equal(read(none, '2026-10-20', '2026-08-01').cadence, null);
});

test('a pay that went from every week to every 14 days is not refused for the weeks before', () => {
  const pay = [...every('2026-01-09', 7, 24, 1000), ...every('2026-07-03', 14, 10, 2000)];
  const rows = rowsOf(pay, [['2026-08-20', 120], ['2026-09-17', 1500], ['2026-10-14', 90], ['2026-11-11', 60]]);
  readsRight('$1,000 a week, then $2,000 every 14 days', rows, { cadence: 'biweekly', floor: '2026-01-01', from: '2026-10-23', to: '2026-11-16' });
});

test('a weekly pay whose paychecks come further apart is pay again from the second of them, before its new rhythm is read', () => {
  // read by the week it looks stopped once the paychecks are 14 days or a month apart
  const weekly = every('2026-01-09', 7, 20, 1050);
  const monthly = [['2026-06-15', 4550], ['2026-07-15', 4550], ['2026-08-14', 4550]];
  for (const after of [every('2026-06-05', 14, 12, 2100), monthly]) {
    const rows = rowsOf([...weekly, ...after]);
    for (const [day] of after.slice(1)) {
      const reading = read(postedBy(rows, day), day, '2026-01-01');
      assert.notEqual(reading.cadence, null, day);
      assert.equal(reading.lastPayday, day);
      assert.ok(after.every(([d], k) => d > day || reading.paydays.has('p' + (weekly.length + k))), 'every new paycheck is a payday on ' + day);
    }
  }
});

test('a cadence that looks steady because it leaves paychecks as money does not outrank the pay\'s own', () => {
  const pay = [['2025-10-14', 1030], ['2025-10-30', 942], ['2025-11-13', 1917], ['2025-11-30', 1536], ['2025-12-14', 1248], ['2025-12-31', 1626], ['2026-01-14', 1908], ['2026-01-29', 1833], ['2026-02-12', 1305], ['2026-02-26', 1588], ['2026-03-12', 1183], ['2026-03-31', 1853], ['2026-04-14', 1792], ['2026-04-30', 1610], ['2026-05-14', 918], ['2026-05-31', 1473], ['2026-06-14', 1512], ['2026-06-30', 1190], ['2026-07-14', 1393], ['2026-07-30', 1248], ['2026-08-13', 1381], ['2026-08-31', 1305], ['2026-09-14', 887], ['2026-09-30', 1911], ['2026-10-14', 1455], ['2026-10-29', 1103], ['2026-11-12', 1335]];
  const extras = [['2025-11-13', 3276], ['2025-12-28', 2991], ['2026-02-22', 2759], ['2026-08-24', 1295]];
  readsRight('by the hour, twice a month', rowsOf(pay, extras), { cadence: 'semimonthly', floor: '2025-10-04', from: '2026-11-12' });
});

test('a twice-a-month pay whose gaps fit every 14 days too is read for its own days when its first weeks look like an older rhythm', () => {
  const days = ['2025-10-31', '2025-11-14', '2025-12-01', '2025-12-15', '2026-01-01', '2026-01-15', '2026-01-30', '2026-02-13', '2026-02-27', '2026-03-13', '2026-04-01', '2026-04-15', '2026-05-01', '2026-05-15', '2026-06-01', '2026-06-15', '2026-07-01', '2026-07-15', '2026-07-31', '2026-08-14', '2026-09-01', '2026-09-15', '2026-10-01', '2026-10-15', '2026-10-30', '2026-11-13'];
  const extras = [['2025-11-20', 170], ['2026-01-02', 255], ['2026-03-20', 115], ['2026-08-19', 150]];
  readsRight('$1,220 on the 15th and the last working day', rowsOf(days.map((day) => [day, 1220]), extras), { cadence: 'semimonthly', floor: '2025-10-22', from: '2026-11-13' });
});

test('the next usual day is the one after the last paycheck\'s own, when it came a day early too', () => {
  const rows = payroll('p', { count: 10 }).map((r) => (r.id === 'p0' ? { ...r, day: ago(5) } : r));
  assert.deepEqual([read(rows).lastPayday, read(rows).rhythm.next], [ago(5), addDays(TODAY, 10)]);
});

test('of two deposits of one payday the nearer to the usual paycheck by ratio is the payday', () => {
  // the usual one is $3,158.50: $3,286 is $127.50 over it and $3,033 $125.50 under, but nearer by ratio (1.0404 to 1.0414)
  const pay = [['2026-01-29', 3150], ['2026-02-26', 3157], ['2026-03-30', 3286], ['2026-04-29', 3160], ['2026-05-28', 3062], ['2026-06-29', 3227], ['2026-07-30', 3213], ['2026-08-30', 3097]];
  readsRight('by the month', rowsOf(pay, [['2026-03-30', 3033]]), { cadence: 'monthly', floor: '2026-01-19', from: '2026-09-26', to: '2026-09-26' });
});

test('a pay in two deposits a payday whose days move a week with a raise stays pay on its new days', () => {
  const both = (list) => list.flatMap(([day, usd]) => [[day, usd], [day, Math.round(usd * 0.4)]]);
  const rows = rowsOf(both([...every('2026-01-08', 14, 14, 2000), ...every('2026-07-30', 14, 8, 2500)]));
  for (const day of daysFrom('2026-08-13', TODAY)) {
    const posted = postedBy(rows, day);
    const reading = read(posted, day, '2026-01-01');
    assert.deepEqual([reading.cadence, reading.lastPayday], ['biweekly', posted[posted.length - 1].day], day);
  }
});

test('streamPaydays reads a stream again when only the bank\'s words of a row change', () => {
  const fees = [['2026-09-04', 300], ['2026-09-18', 300], ['2026-09-21', 300], ['2026-10-02', 300], ['2026-10-16', 300]];
  const state = (words) => ({ txs: rowsOf(fees, [], words).map((r) => ({ ...r, streamId: 'stream-w', source: 'bank', kind: 'income', flow: 'in', matchId: null })) });
  const cadence = (s) => streamPaydays(s, '2026-10-20', '2026-08-01').get('stream-w').cadence;
  assert.equal(cadence(state('FROM ROBIN VALE')), null);
  assert.equal(cadence(state('CEDAR ROW PAYROLL')), 'biweekly', 'the row posts with the payer\'s own words');
  // two rows of one day and amount: which is the payday follows the bank's fingerprints, the ids as they were
  const twins = (one, two) => ({ txs: [...payroll('p', { count: 10 }).filter((r) => r.id !== 'p0').map((r) => ({ ...r, fp: 'a|' + r.day })), { ...row('t1', ago(4), 210000), fp: one }, { ...row('t2', ago(4), 210000), fp: two }]
    .map((r) => ({ ...r, streamId: 'stream-t', source: 'bank', kind: 'income', flow: 'in', matchId: null })) });
  const paid = (s) => ['t1', 't2'].filter((id) => streamPaydays(s, TODAY, FLOOR).get('stream-t').paydays.has(id));
  assert.deepEqual(paid(twins('a|1', 'a|2')), ['t1']);
  assert.deepEqual(paid(twins('a|2', 'a|1')), ['t2']);
});

test('a steady pay whose days move with another amount keeps every paycheck: three weeks\' pay first, or a raise', () => {
  readsRight('$3,150 for the first three weeks, then $2,100', rowsOf([...every('2026-01-08', 14, 16, 2100), ['2026-08-27', 3150], ...every('2026-09-10', 14, 5, 2100)]), { cadence: 'biweekly', floor: '2025-12-20', from: '2026-08-27' });
  readsRight('a week later with a 20% raise', rowsOf([...every('2026-01-08', 14, 14, 2100), ...every('2026-07-30', 14, 8, 2520)]), { cadence: 'biweekly', floor: '2025-12-20', from: '2026-07-30' });
});

test('a pay whose days move after 3 to 6 paychecks on record keeps every paycheck, old and new', () => {
  for (const count of [3, 4, 5, 6]) for (const gap of [18, 21, 24]) {
    const old = every('2026-04-02', 14, count, 2100);
    const moved = every(addDays(old[count - 1][0], gap), 14, 11, 2100).filter(([day]) => day <= TODAY);
    readsRight(count + ' paychecks, then ' + gap + ' days to the next', rowsOf([...old, ...moved]), { floor: '2026-03-30', from: moved[0][0] });
  }
});

test('a paycheck 4 to 6 days late is the payday of its week, in the days between two weeks and once the next one posts', () => {
  for (const late of [4, 5, 6]) {
    const fridays = every('2026-01-02', 7, 46, 1000).map(([day, usd]) => (day === '2026-08-07' ? [addDays(day, late), usd] : [day, usd]));
    readsRight('$1,000 every Friday, one ' + late + ' days late', rowsOf(fridays), { cadence: 'weekly', floor: '2025-12-20', from: addDays('2026-08-07', late) });
  }
});

test('a weekly pay keeps its rhythm when two or three of its paychecks come 4 or 5 days late in one season', () => {
  // each late one leaves a gap of 11 or 12 days before it and one of 2 or 3 after it
  for (const late of [{ '2026-08-14': 4, '2026-09-04': 5 }, { '2026-08-14': 4, '2026-08-28': 5, '2026-09-25': 4 }]) {
    const pay = every('2026-03-06', 7, 36, 1200).map(([day, usd]) => [late[day] ? addDays(day, late[day]) : day, usd]);
    readsRight('$1,200 every Friday, ' + Object.keys(late).length + ' late', rowsOf(pay), { cadence: 'weekly', floor: '2026-03-01', from: '2026-10-02', to: '2026-11-06' });
  }
});

test('a late weekly paycheck with overtime in it is the payday of its week once the next one posts', () => {
  const pay = every('2026-03-06', 7, 36, 1580).map(([day, usd]) => (day === '2026-08-14' ? ['2026-08-18', 2020] : [day, usd]));
  readsRight('$1,580 every Friday, one of $2,020 on a Tuesday', rowsOf(pay), { cadence: 'weekly', floor: '2026-03-01', from: '2026-08-21', to: '2026-11-06' });
  // every 14 days a slot has 7 free days before it: there a deposit of another amount beside the paycheck is money
  const other = every('2026-03-06', 14, 18, 2480).filter(([day]) => day !== '2026-08-07');
  readsRight('$2,480 every 14 days, one period unpaid, a bonus 2 days before the next', rowsOf(other, [['2026-08-19', 3600]]), { cadence: 'biweekly', floor: '2026-03-01', from: '2026-09-04', to: '2026-11-06' });
});

test('a twice-a-month salary with one paycheck two days early and two bonuses stays twice a month', () => {
  const days = ['2026-02-13', '2026-02-27', '2026-03-13', '2026-04-01', '2026-04-15', '2026-05-01', '2026-05-13', '2026-06-01', '2026-06-15', '2026-07-01', '2026-07-15', '2026-07-31', '2026-08-14', '2026-09-01', '2026-09-14', '2026-10-01', '2026-10-15', '2026-10-30', '2026-11-13'];
  readsRight('$2,050 twice a month', rowsOf(days.map((day) => [day, 2050]), [['2026-07-20', 5750], ['2026-10-09', 7900]]), { cadence: 'semimonthly', floor: '2026-02-10', from: '2026-09-15' });
});

test('a pay every 14 days with an extra in most of its periods is not read as weekly, under a floor 130 days back', () => {
  const extras = [['2026-07-23', 65], ['2026-08-06', 1500], ['2026-09-03', 900], ['2026-09-16', 480], ['2026-09-27', 1500], ['2026-10-16', 900], ['2026-10-29', 65], ['2026-11-12', 40]];
  readsRight('9 paychecks and 8 extras', rowsOf(every('2026-07-17', 14, 9, 2100), extras), { cadence: 'biweekly', floor: '2026-07-09', from: '2026-10-10' });
});

test('three extras the size of a paycheck in three periods running are no older rhythm: a weekly pay leaves them a period apart', () => {
  const extras = [['2026-07-20', 1150], ['2026-08-15', 1700], ['2026-08-31', 1180], ['2026-09-09', 1850], ['2026-09-21', 2175]];
  readsRight('$1,980 every 14 days', rowsOf(every('2026-07-11', 14, 10, 1980), extras), { cadence: 'biweekly', floor: '2026-07-09', from: '2026-10-03' });
});

test('a rhythm that leaves the paychecks of a raise as money is not the pay\'s, however steady the others look', () => {
  // twice a month 5 of the 11 deposits are one amount, and the 3 paychecks after the raise are money
  const pay = [['2026-07-16', 2500], ['2026-07-30', 2500], ['2026-08-13', 2500], ['2026-08-26', 2500], ['2026-09-10', 2500], ['2026-09-24', 3125], ['2026-10-07', 3125], ['2026-10-22', 3125], ['2026-11-05', 3125]];
  const extras = [['2026-07-17', 1450], ['2026-08-20', 2340], ['2026-09-28', 2490], ['2026-10-12', 1340]];
  readsRight('$2,500, then $3,125 every 14 days', rowsOf(pay, extras), { cadence: 'biweekly', floor: '2026-07-14', from: '2026-10-12' });
});

test('an extra like a paycheck waits until the days its period\'s paycheck lands on have passed', () => {
  // Thursdays, each third one a Friday; $1,500 on the Tuesday before a paycheck that posts on the Friday
  const pay = Array.from({ length: 16 }, (_, k) => [addDays('2026-01-08', 14 * k + (k % 3 === 2 ? 1 : 0)), 2100]);
  assert.equal(pay[14][0], '2026-07-24');
  const rows = rowsOf(pay, [['2026-07-21', 1500]]);
  readsRight('until the paycheck posts', rows.filter((r) => r.day < '2026-07-24'), { cadence: 'biweekly', floor: '2026-01-01', from: '2026-07-21', to: '2026-07-24' });
  readsRight('once it has', rows, { cadence: 'biweekly', floor: '2026-01-01', from: '2026-07-24', to: '2026-08-10' });
});

test('each step of the rule decides one of these records', () => {
  const days = (usd, ...list) => list.map((day) => ['2026-' + day, usd]);
  const cases = [
    ['a pay back out of step 2 days off a month, with a raise', 'monthly', '2026-04-30', ['2026-10-05'],
      [...days(1800, '05-28', '06-26'), ...days(2160, '08-02', '09-02', '10-03')]],
    ['a twice-a-month pay back after a missed payday, with a raise', 'semimonthly', '2026-07-09', ['2026-10-17'],
      [...days(1800, '07-15', '07-31', '08-14', '08-31'), ...days(2700, '09-28', '10-13')]],
    ['a pay that moved 5 days, with a raise, after 4 paychecks', 'biweekly', '2026-07-09', ['2026-10-29'],
      [...days(1800, '07-22', '08-05', '08-19', '09-02'), ...days(2700, '09-28', '10-12', '10-26')], days(1300, '10-15')],
    ['an extra two weeks after the paycheck that followed a late one', 'monthly', '2025-10-12', ['2026-09-17'],
      [['2025-10-28', 1800], ['2025-11-28', 1800], ['2025-12-26', 1800], ...days(1800, '01-28', '02-27', '03-27', '04-28', '05-28', '07-08', '07-28', '08-28')], days(2120, '09-12')],
    ['a pay cut, and an extra of the new size in an old slot', 'biweekly', '2026-04-30', ['2026-10-19'],
      [...days(2220, '05-04', '05-18', '06-01', '06-15', '06-29', '07-13', '07-27', '08-10', '08-24', '09-06'), ...days(1550, '09-22', '10-06', '10-19')],
      [...days(1340, '05-23'), ...days(350, '06-26'), ...days(2580, '07-06'), ...days(2050, '08-27'), ...days(1550, '09-04'), ...days(1600, '10-01')]],
    ['a raise after 8 paychecks, and an extra of the new size on the day of the second', 'biweekly', '2026-04-01', ['2026-10-30'],
      [...every('2026-04-06', 14, 8, 2100), ...every('2026-07-27', 14, 7, 2900)], days(2900, '04-20')],
    ['a refund in every period, then the pay moves a week and has none', 'biweekly', '2026-01-01', ['2026-11-10'],
      [...every('2026-01-05', 14, 9, 2100), ...every('2026-05-18', 14, 14, 2100)], every('2026-01-10', 14, 8, 60)],
    ['twice a month on the 5th and the 20th, then on the 15th and the 30th with a raise', 'semimonthly', '2025-10-12', ['2026-09-29'],
      [['2025-10-20', 1800], ['2025-11-05', 1800], ['2025-11-20', 1800], ['2025-12-05', 1800], ['2025-12-19', 1800],
        ...days(1800, '01-05', '01-20', '02-05', '02-20', '03-05', '03-20', '04-03', '04-20', '05-05'),
        ...days(2160, '05-30', '06-15', '06-29', '07-13', '07-30', '08-15', '08-30', '09-14', '09-28')]],
    ['a pay that moved 3 days after a missed period, its days 12 to 18 apart since', 'biweekly', '2026-01-01', ['2026-08-12'],
      [...every('2026-01-07', 14, 7, 2100), ...days(2100, '04-21', '05-18', '05-31', '06-15', '06-27', '07-15', '07-27', '08-12')]],
    ['a pay that moved a week, its third paycheck 2 days late and its fourth on time', 'biweekly', '2026-01-01', ['2026-05-05'],
      [...every('2026-01-07', 14, 5, 2100), ...days(2100, '03-25', '04-08', '04-24', '05-05')]],
    ['an unpaid week, then the paycheck and a refund two days later', 'weekly', '2026-01-01', ['2026-08-18', '2026-09-20'],
      every('2026-01-02', 7, 46, 1000).filter(([day]) => day !== '2026-08-07' && day <= '2026-11-13'), days(40, '08-16')],
    ['a paycheck 3 days late with a bonus in it', 'biweekly', '2026-01-02', ['2026-07-29', '2026-09-20'],
      every('2026-01-08', 14, 23, 2100).map(([day, usd]) => (day === '2026-07-23' ? ['2026-07-26', 2800] : [day, usd])).filter(([day]) => day <= TODAY)],
  ];
  for (const [name, cadence, floor, reads, pay, extras = []] of cases) {
    for (const day of reads) readsRight(name, rowsOf(pay, extras), { cadence, floor, from: day, to: day });
  }
  readsNoPay('9 deposits of $140, 6 to 16 days apart', rowsOf(days(140, '08-12', '08-28', '09-03', '09-10', '09-16', '09-24', '10-05', '10-19', '10-30')), { floor: '2026-01-20', from: '2026-10-30' });
});

test('each step of the rule decides one of these short records too (an extra is marked x)', () => {
  const cases = [
    ['days that move just after an extra', 'biweekly', '01-05', '04-19', '01-16:2000 01-30:2000 02-13:2000 02-27:2000 03-13:2000 03-18:1750x 03-23:2000 04-06:2000 04-19:2520x'],
    ['every week, then every 14 days', 'biweekly', '01-05', '05-01', '01-16:2000 01-23:2000 01-30:2000 02-06:2000 02-13:2000 02-20:2000 03-06:2000 03-20:2000 04-03:2000 04-17:2000 05-01:2000'],
    ['4 deposits of one size, 10 to 15 days apart', null, '01-20', '09-23', '08-11:140 08-26:140 09-05:140 09-19:140'],
    ['the first three paychecks, the middle one a day early', 'biweekly', '09-02', '10-08', '09-10:2480 09-23:2480 10-07:2480'],
    ['the first three paychecks, the last a day late, then a refund', 'biweekly', '09-02', '10-16', '09-07:2480 09-21:2480 10-06:2480 10-16:690x'],
    ['two extras like a paycheck among the first three', 'biweekly', '09-02', '10-08', '09-06:2480 09-10:2160x 09-20:2480 09-29:1790x 10-04:2480'],
    ['three refunds among the first three paychecks', 'biweekly', '09-02', '10-16', '09-06:2480 09-12:30x 09-20:2480 09-23:1030x 10-05:2480 10-08:30x'],
    ['an extra before the first paycheck on record', 'biweekly', '09-02', '10-16', '09-09:1400x 09-15:2480 09-21:40x 09-28:2480 10-10:90x 10-12:2480'],
    ['hours that halve and double, by the month', 'monthly', '08-18', '11-01', '08-31:670 10-01:1410 10-30:1000'],
    ['hours that halve and double, twice a month', 'semimonthly', '08-18', '10-08', '08-31:2360 09-13:1180 09-30:2240'],
    ['half the usual hours, paid 2 days early', 'semimonthly', '07-09', '10-08', '07-15:1530 07-30:2280 08-13:6690 08-31:2360 09-13:1180 09-30:2240'],
    ['hours by the half month and a refund', 'semimonthly', '07-09', '10-08', '07-14:3370 07-30:2400 08-13:2210 08-30:2870 09-08:260x 09-14:2910 09-29:2560'],
    ['hours by the half month, two extras like them', 'semimonthly', '08-18', '10-16', '09-01:500 09-09:100x 09-15:540 10-01:350 10-01:280x 10-15:850'],
    ['an extra the day before the first paycheck', 'semimonthly', '07-09', '10-08', '07-21:1500x 07-22:3150 08-07:3170 08-24:3940 09-08:3230 09-22:3170 10-07:2150'],
    ['hours every 14 days, one paycheck a day or two either side', 'biweekly', '08-18', '11-09', '08-30:3130 09-14:4740 09-25:4430 10-09:4850 10-25:2460 11-09:2880'],
    ['hours every 14 days, a paycheck 12 days late', 'biweekly', '04-30', '11-10', '05-08:1720 05-22:1790 06-05:2290 06-19:2130 07-03:1790 07-17:2020 07-31:1280 07-31:960x 08-14:1330 08-28:2210 09-11:1850 09-25:1840 10-09:2210 11-04:1420 11-06:1850'],
    ['a salary twice a month, a paycheck 12 days late', 'semimonthly', '04-30', '10-17', '05-01:1800 05-15:1800 06-01:1800 06-15:1800 07-01:1800 07-15:1800 07-31:1800 08-14:1800 09-01:1800 09-15:1800 10-12:1800 10-15:1800'],
    ['a raise, and extras the size of a paycheck', 'biweekly', '07-09', '11-08', '07-13:1930 07-27:1930 08-05:810x 08-10:1930 08-24:2420 09-03:2320x 09-07:2420 09-21:2420 10-05:2420 10-20:2420 11-02:2420 11-04:1870x 11-06:2620x'],
    ['a pay cut after two extras of the old size', 'biweekly', '07-09', '10-07', '07-20:1870 08-04:1870 08-18:1870 08-31:1870 09-05:2020x 09-07:2030x 09-15:1490 09-28:1490'],
    ['a pay cut, and an extra of the old size the day before', 'biweekly', '07-09', '10-27', '07-21:2040 07-30:320x 08-03:2040 08-17:2040 08-31:2040 09-14:2040 09-27:1910x 09-28:1430 10-08:2160x 10-12:1430 10-27:1430'],
    ['a pay cut after three extras of the old size', 'biweekly', '07-09', '10-11', '07-16:1970 07-29:1970 08-03:1750x 08-14:1970 08-28:1970 08-29:1640x 09-10:1970 09-21:1950x 09-24:1970 10-07:1580'],
    ['a pay cut in the 10th paycheck on record, an extra of the old amount before it', 'biweekly', '04-30', '11-04', '05-04:2220 05-18:2220 05-23:1340x 06-01:2220 06-15:2220 06-26:350x 06-29:2220 07-06:2580x 07-13:2220 07-27:2220 08-10:2220 08-24:2220 08-27:2050x 09-04:1550x 09-06:2220 09-22:1550 10-01:1600x 10-06:1550 10-19:1550 11-01:2500x 11-03:1550'],
    ['days that move with a raise, after an extra on a paycheck\'s day', 'semimonthly', '04-30', '11-10', '05-05:1800 05-20:1800 06-05:1800 06-19:1800 06-19:1590x 07-03:1800 07-20:1800 08-10:2160 08-25:2160 09-09:2160 09-23:2160 10-10:2160 10-25:2160 11-10:2160'],
    ['a contract paid twice the amount after a month off', 'semimonthly', '04-30', '11-04', '04-30:1000 05-15:1000 05-29:1000 06-15:1000 06-30:1000 07-15:1000 07-31:1000 08-14:1000 08-31:1000 10-01:2000 10-30:2000'],
    ['weekly by the hour, 6 weeks off after two long weeks', 'weekly', '07-09', '10-11', '07-09:1410 07-16:1290 07-23:1570 07-30:1600 08-06:1540 08-13:1790 08-20:1990 10-07:2010'],
    ['hours twice a month, 2 months off, back a few days later', 'semimonthly', '04-30', '09-23', '05-05:1600 05-20:2100 06-05:1960 06-19:1750 07-03:1310 09-04:1850 09-18:1750'],
    ['an extra 6 days before the first paycheck on record', 'biweekly', '09-02', '10-16', '09-09:300x 09-15:2480 09-23:160x 09-29:2480 10-13:2480'],
    ['two refunds 6 days before a paycheck', 'biweekly', '09-02', '10-24', '09-12:2480 09-25:2480 10-04:120x 10-10:2480 10-18:190x 10-24:2480'],
    ['7 deposits of any amount, some two weeks apart', null, '07-09', '10-24', '07-10:370 07-15:810 07-25:220 08-24:280 09-08:150 09-23:160 10-23:300'],
    ['13 deposits in ten weeks', null, '08-18', '11-01', '08-18:260 08-23:110 08-27:110 08-30:280 09-13:100 09-16:160 09-27:110 09-29:100 10-01:140 10-05:160 10-12:160 10-18:190 10-26:150'],
    ['a monthly salary, 3 days early or late once the payer moved its days', 'monthly', '07-09', '10-23', '07-15:1800 08-14:1800 09-19:1800 10-19:1800'],
    ['9 deposits of any amount, a few days to a month apart', null, '01-20', '10-11', '08-10:180 08-13:90 08-18:150 08-21:170 08-24:250 09-20:200 09-21:90 09-28:80 10-07:260'],
    ['3 deposits a month apart', null, '08-18', '11-09', '09-05:220 10-07:250 11-04:100'],
    ['4 deposits in a month', null, '09-17', '10-16', '09-19:280 09-29:220 10-07:240 10-13:120'],
    ['4 deposits, two of them half a month from another', null, '09-17', '10-24', '09-20:160 10-03:150 10-13:90 10-20:120'],
    ['5 deposits of one amount, two to four weeks apart', null, '01-20', '10-23', '08-08:140 08-26:140 09-22:140 10-05:140 10-22:140'],
    ['6 deposits, some two weeks apart', null, '09-17', '11-09', '09-22:140 09-27:200 10-11:100 10-25:280 10-27:170 11-04:90'],
    ['9 deposits of very different amounts in six weeks', null, '08-18', '10-08', '08-27:120 08-28:470 09-06:1900 09-07:300 09-11:320 09-14:250 09-18:20 09-27:100 10-04:1270'],
  ];
  for (const [name, cadence, floor, day, line] of cases) {
    const all = line.split(' ').map((one) => { const [on, usd] = one.split(':'); return ['2026-' + on, parseFloat(usd), usd.endsWith('x')]; });
    const rows = rowsOf(all.filter((d) => !d[2]), all.filter((d) => d[2]));
    const at = { cadence, floor: '2026-' + floor, from: '2026-' + day, to: '2026-' + day };
    if (cadence === null) readsNoPay(name, rows, at);
    else readsRight(name, rows, at);
  }
});

test('a reading is the same whatever ids a device gives the rows', () => {
  // two transfers on one day in the first weeks: nothing before them tells the paycheck, and the id is each device's own
  const list = [['2026-09-01', 190], ['2026-09-01', 95], ['2026-09-08', 190], ['2026-09-15', 190], ['2026-09-22', 95], ['2026-09-29', 95], ['2026-10-06', 95], ['2026-10-06', 190]];
  const readWith = (idOf, inOrder = (rows) => rows) => {
    const rows = list.map(([day, usd], k) => row(idOf(k), day, usd * 100));
    const reading = read(inOrder(rows), TODAY, '2026-08-25');
    return { cadence: reading.cadence, last: reading.lastPayday, money: rows.filter((r) => !reading.paydays.has(r.id)).map((r) => r.day + ' ' + r.amount).sort() };
  };
  assert.deepEqual(readWith((k) => 't' + (9 - k)), readWith((k) => 't' + k));
  assert.deepEqual(readWith((k) => 't' + k, (rows) => [...rows].reverse()), readWith((k) => 't' + k), 'nor in what order it holds them');
  // and so are two rows of one day and amount that the bank words apart: the first by its words, not by its id
  const twins = (first, second) => {
    const rows = [...payroll('p', { count: 10 }), { ...row(first, ago(4), 210000), fp: 'a|1|CEDAR ROW A' }, { ...row(second, ago(4), 210000), fp: 'a|1|CEDAR ROW B' }].filter((r) => r.id !== 'p0');
    const reading = read(rows);
    return rows.filter((r) => reading.paydays.has(r.id) && r.day === ago(4)).map((r) => r.fp);
  };
  assert.deepEqual(twins('t1', 't2'), ['a|1|CEDAR ROW A']);
  assert.deepEqual(twins('t2', 't1'), ['a|1|CEDAR ROW A']);
  // two small deposits alone in a slot that is over, neither like a paycheck: the larger is its payday, in either order
  const small = (first, second) => {
    const rows = [...payroll('p', { count: 10 }).filter((r) => r.id !== 'p1'), row(first, ago(20), 4000), row(second, ago(20), 9000)];
    const reading = read(rows);
    return rows.filter((r) => reading.paydays.has(r.id) && r.day === ago(20)).map((r) => r.amount);
  };
  assert.deepEqual(small('t1', 't2'), [9000]);
  assert.deepEqual(small('t2', 't1'), [9000]);
});

test('a stopped payroll stays stopped: a last lump is money whatever day it lands and whatever its size but the paycheck\'s own', () => {
  const pay = every(addDays('2026-08-14', -14 * 16), 14, 17, 2100);
  for (const usd of [600, 2900, 5000]) for (let after = 23; after <= 70; after++) {
    const day = addDays('2026-08-14', after);
    readsRight('$' + usd + ' ' + after + ' days after the last paycheck', rowsOf(pay, [[day, usd]]), { cadence: 'biweekly', floor: '2025-12-20', from: day, to: addDays(day, 20) });
  }
});

test('a stopped payroll stays stopped when a smaller deposit follows the last lump two weeks later', () => {
  const pay = every(addDays('2026-08-14', -14 * 16), 14, 17, 2100);
  for (const [lump, small] of [[600, 40], [2900, 120], [5000, 600]]) for (const after of [28, 31, 35, 42, 46]) for (const gap of [12, 14, 16]) {
    const day = addDays('2026-08-14', after + gap);
    const extras = [[addDays('2026-08-14', after), lump], [day, small]];
    readsRight('$' + lump + ' after ' + after + ' days, $' + small + ' ' + gap + ' days later', rowsOf(pay, extras), { cadence: 'biweekly', floor: '2025-12-20', from: day, to: addDays(day, 10) });
  }
});

test('pay that comes back after a break is pay from its first paycheck, or from the second when its amount changed', () => {
  const before = every('2026-01-08', 14, 11, 2100);
  for (const step of [25, 36, 42, 45, 53]) {
    const back = addDays(before[10][0], step);
    readsRight('back ' + step + ' days later at the same pay', rowsOf([...before, ...every(back, 14, 6, 2100)]), { floor: '2025-12-20', from: back, to: addDays(back, 75) });
    for (const [name, usd] of [['with a raise', 2650], ['at more than twice the pay', 5300], ['at less than half of it', 950]]) {
      const changed = rowsOf([...before, ...every(back, 14, 6, usd)]);
      readsRight('back ' + step + ' days later ' + name, changed, { floor: '2025-12-20', from: addDays(back, 14), to: addDays(back, 75) });
      assert.equal(read(postedBy(changed, back), back, '2025-12-20').lastPayday, before[10][0], 'one deposit of another size may be a last lump');
    }
  }
});

test('a paycheck paid 4 to 7 days before its usual day is its period\'s, from the day it lands', () => {
  const months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((m) => '2026-' + String(m).padStart(2, '0') + '-');
  const pays = {
    biweekly: every('2026-01-08', 14, 23, 2480),
    semimonthly: months.flatMap((month) => [[month + '10', 2680], [month + '25', 2680]]),
    monthly: months.map((month) => [month + '25', 3767]),
  };
  for (const [cadence, pay] of Object.entries(pays)) {
    const at = pay.findIndex(([day]) => day >= '2026-07-09');
    for (const days of [4, 5, 6, 7]) {
      const lands = addDays(pay[at][0], -days);
      const rows = rowsOf(pay.map((p, k) => (k === at ? [lands, p[1]] : p)).filter(([day]) => day <= TODAY));
      readsRight(cadence + ', ' + days + ' days early', rows, { cadence, floor: '2025-12-20', from: lands });
      const { rhythm } = read(postedBy(rows, lands), lands, '2025-12-20');
      assert.equal(rhythm.next, pay[at + 1][0], cadence + ', ' + days + ' days early: the next usual day is the period after');
    }
  }
});

test('a weekly paycheck 4 or 5 days early lands beside the one before, and is its week\'s once that is over', () => {
  for (const days of [4, 5]) {
    const lands = addDays('2026-07-10', -days);
    const rows = rowsOf(every('2026-01-02', 7, 46, 1240).map(([day, usd]) => [day === '2026-07-10' ? lands : day, usd]).filter(([day]) => day <= TODAY));
    const waits = read(postedBy(rows, lands), lands, '2025-12-20');
    assert.deepEqual([waits.cadence, waits.lastPayday], ['weekly', '2026-07-03'], days + ' days early: money while its own week is not over');
    readsRight(days + ' days early', rows, { cadence: 'weekly', floor: '2025-12-20', from: '2026-07-14' });
  }
});

test('an early paycheck gives way to its period\'s own, and not to a refund on the usual day', () => {
  const pay = every('2026-01-08', 14, 23, 2100);
  assert.equal(pay[14][0], '2026-07-23');
  const at = { cadence: 'biweekly', floor: '2025-12-20' };
  // a second deposit of a paycheck's size 6 days before the usual day: money again from the day the paycheck posts
  readsRight('the paycheck posts too', rowsOf(pay, [['2026-07-17', 2100]]), { ...at, from: '2026-07-23' });
  // the paycheck itself 6 days early, and a $60 refund on the usual day
  readsRight('a refund on the usual day', rowsOf(pay.map(([day, usd]) => [day === '2026-07-23' ? '2026-07-17' : day, usd]), [['2026-07-23', 60]]), { ...at, from: '2026-07-17' });
  // the paycheck on its usual day with a bonus in it, more than twice the usual one, after such a second deposit
  readsRight('a bonus in the paycheck', rowsOf(pay.map(([day, usd]) => [day, day === '2026-07-23' ? 4600 : usd]), [['2026-07-17', 2100]]), { ...at, from: '2026-07-23' });
  // a deposit unlike a paycheck in a period that ended empty is no paycheck
  readsRight('a small deposit before a period with none', rowsOf(pay.filter(([day]) => day !== '2026-07-23'), [['2026-07-17', 60]]), { ...at, from: '2026-08-06' });
});

test('an hourly paycheck 6 days early is its period\'s once that is over', () => {
  const pay = every('2026-01-08', 14, 23, 0).map(([day], k) => [day === '2026-07-23' ? '2026-07-17' : day, [1500, 2300, 1900, 2700, 1700][k % 5]]);
  readsRight('hourly', rowsOf(pay), { cadence: 'biweekly', floor: '2025-12-20', from: '2026-07-27' });
});

test('an early paycheck of another size is its period\'s once that is over, on a steady pay too', () => {
  const months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((m) => '2026-' + String(m).padStart(2, '0') + '-');
  const pays = {
    biweekly: every('2026-01-08', 14, 23, 2480),
    semimonthly: months.flatMap((month) => [[month + '10', 2680], [month + '25', 2680]]),
    monthly: months.map((month) => [month + '25', 3767]),
  };
  // with a bonus in it, short of some unpaid days, with leave paid out
  for (const [cadence, pay] of Object.entries(pays)) for (const share of [1.2, 0.8, 1.6]) for (const days of [4, 7]) {
    const at = pay.findIndex(([day]) => day >= '2026-07-09');
    const usual = pay[at][0];
    const rows = rowsOf(pay.map(([day, usd], k) => (k === at ? [addDays(usual, -days), usd * share] : [day, usd])).filter(([day]) => day <= TODAY));
    const name = cadence + ', ' + days + ' days early, ' + share + ' of the usual paycheck';
    assert.deepEqual(moneyOf(postedBy(rows, usual), read(postedBy(rows, usual), usual, '2025-12-20')), ['p' + at], name + ': money while its period may still bring another');
    readsRight(name, rows, { cadence, floor: '2025-12-20', from: addDays(usual, 4) });
  }
});

test('a deposit of another size never takes a slot that held one of its own, however small', () => {
  // a paycheck of $900 on its usual day after a week of leave, and $1,700 through the payroll five days before it
  const pay = every('2026-01-08', 14, 23, 2480).map(([day, usd]) => [day, day === '2026-07-09' ? 900 : usd]);
  const rows = rowsOf(pay, [['2026-07-04', 1700]]);
  readsRight('every 14 days', rows, { cadence: 'biweekly', floor: '2025-12-20', from: '2026-07-04' });
});

test('one early paycheck does not end the rhythm of a short record', () => {
  // the 25th of May is a holiday Monday: the fourth paycheck on record lands on Thursday the 21st
  const monthly = ['02-25', '03-25', '04-24', '05-21', '06-25', '07-24', '08-25', '09-25'].map((day) => ['2026-' + day, 3767]);
  readsRight('monthly', rowsOf(monthly), { cadence: 'monthly', floor: '2026-02-21', from: '2026-05-21', to: '2026-10-20' });
  // the 7th of September is a holiday Monday too: from the paycheck after it on, twice a month and not once
  const twice = rowsOf(['07-22', '08-07', '08-21', '09-03', '09-22', '10-07', '10-22', '11-06'].map((day) => ['2026-' + day, 2680]));
  readsRight('twice a month', twice, { cadence: 'semimonthly', floor: '2026-07-18', from: '2026-09-22' });
  for (const day of daysFrom('2026-09-22', '2026-10-06')) assert.equal(read(postedBy(twice, day), day, '2026-07-18').rhythm.next, '2026-10-07', 'the next payday, read on ' + day);
});

test('a small weekly paycheck keeps its week, whatever was paid beside the paycheck before', () => {
  const pay = every('2026-01-02', 7, 46, 1000).map(([day, usd]) => [day, day === '2026-07-17' ? 300 : usd]).filter(([day]) => day <= TODAY);
  readsRight('a second deposit of a paycheck\'s size the day after a paycheck', rowsOf(pay, [['2026-07-11', 1000]]), { cadence: 'weekly', floor: '2025-12-20', from: '2026-07-11' });
});
