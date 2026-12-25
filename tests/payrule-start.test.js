/**
 * The payday rule at the start of a record (js/model/payrule.js). A reading must not depend on how little lies between
 * the shared floor and a deposit: a device that joins with three months of bank history moves the floor for every
 * device. The first 13 paydays read have fewer than 13 before them, so a slot there that holds two or more deposits is
 * read again with its memory made up from the paydays after it, and of two rhythms the one that leaves paychecks unread
 * does not win. Every payer, amount and day here is invented.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { addDays, dow } from '../js/model/dates.js';
import { readStream } from '../js/model/payrule.js';

const TODAY = '2026-11-16'; // a Monday
const DEEP = 750;
const PAY = 215000;
const ago = (n) => addDays(TODAY, -n);
const row = (id, day, amount) => ({ id, day, amount });
const read = (rows, back, today = TODAY) => readStream(rows, { floor: addDays(TODAY, -back), today });
const since = (rows, back) => rows.filter((r) => r.day >= addDays(TODAY, -back));

/**
 * A payroll every 14 days whose official payday is a Friday and which lands the Thursday before 3 times in 4: the
 * newest official Friday is 2026-11-13, and every fourth paycheck (the newest one first) lands on the Friday itself.
 */
function thursdayPayroll(count = 54) {
  const rows = [];
  for (let k = 0; k < count; k++) {
    const friday = addDays('2026-11-13', -14 * k);
    rows.push(row('pay' + String(k).padStart(2, '0'), k % 4 === 0 ? friday : addDays(friday, -1), PAY));
  }
  return rows;
}

test('the fixture: Thursdays and Fridays, 14 days apart by the official day', () => {
  const days = thursdayPayroll(8).map((r) => r.day);
  assert.deepEqual(days.slice(0, 5), ['2026-11-13', '2026-10-29', '2026-10-15', '2026-10-01', '2026-09-18']);
  assert.deepEqual(days.slice(0, 5).map(dow), [5, 4, 4, 4, 5]);
});

test('a payroll every 14 days with a refund, a bonus and a correction reads the same under floors 60 to 180 days back as under a deep one', () => {
  const paychecks = thursdayPayroll();
  const extras = [
    row('refund', '2026-09-17', 8640), // the Thursday of a period paid on its Friday, and the 60-day floor's own day
    row('bonus', '2026-10-21', 120000), // between two paydays
    row('correction', '2026-11-11', 15000), // two days before the newest paycheck
  ];
  const rows = [...paychecks, ...extras];
  const deep = read(rows, DEEP);
  assert.equal(deep.cadence, 'biweekly');
  assert.equal(deep.lastPayday, '2026-11-13');
  for (const back of [60, 75, 90, 102, 120, 150, 180]) {
    const reading = read(rows, back);
    const where = 'floor ' + back + ' days back';
    assert.equal(reading.cadence, 'biweekly', where);
    assert.equal(reading.rhythm.cadence, 'biweekly', where);
    assert.equal(reading.lastPayday, deep.lastPayday, where);
    for (const r of since(paychecks, back)) assert.equal(reading.paydays.has(r.id), true, where + ': the paycheck of ' + r.day);
    for (const r of since(extras, back)) assert.equal(reading.paydays.has(r.id), false, where + ': the ' + r.id);
  }
});

test('three refunds since a floor 102 days back do not turn a pay every 14 days into twice a month', () => {
  const paychecks = ['2026-08-06', '2026-08-20', '2026-09-03', '2026-09-18', '2026-10-02', '2026-10-15', '2026-10-30', '2026-11-13']
    .map((day, k) => row('pay' + k, day, PAY));
  const refunds = [row('refund1', '2026-08-24', 21450), row('refund2', '2026-10-17', 16320), row('refund3', '2026-11-03', 2980)];
  const older = thursdayPayroll(40).map((r, k) => row('old' + k, addDays(r.day, -112), PAY)).filter((r) => r.day < '2026-08-01');
  for (const back of [102, DEEP]) {
    const reading = read([...older, ...paychecks, ...refunds], back);
    assert.equal(reading.cadence, 'biweekly', 'floor ' + back);
    assert.equal(reading.rhythm.cadence, 'biweekly', 'floor ' + back);
    assert.equal(reading.lastPayday, '2026-11-13', 'floor ' + back);
    for (const r of paychecks) assert.equal(reading.paydays.has(r.id), true, 'floor ' + back + ': the paycheck of ' + r.day);
    for (const r of refunds) assert.equal(reading.paydays.has(r.id), false, 'floor ' + back + ': ' + r.id);
  }
});

test('one bonus since a floor 60 days back does not turn a pay every 14 days into twice a month', () => {
  const paychecks = ['2026-09-17', '2026-10-02', '2026-10-16', '2026-10-29', '2026-11-12'].map((day, k) => row('pay' + k, day, PAY));
  const bonus = row('bonus', '2026-11-02', 171000);
  const reading = read([...paychecks, bonus], 60);
  assert.equal(reading.cadence, 'biweekly');
  assert.equal(reading.rhythm.cadence, 'biweekly');
  assert.equal(reading.lastPayday, '2026-11-12');
  for (const r of paychecks) assert.equal(reading.paydays.has(r.id), true, 'the paycheck of ' + r.day);
  assert.equal(reading.paydays.has('bonus'), false);
});

test('a deposit the size of the paycheck two days before a Friday paycheck gives the payday back under floors 120, 150, 180 and 750 days back', () => {
  // Thursdays, with a Friday on 2026-05-29, 2026-06-12 and 2026-07-24, then 2026-10-16 and 2026-10-30
  const fridays = new Set(['2026-05-29', '2026-06-12', '2026-07-24', '2026-10-16', '2026-10-30']);
  const paychecks = [];
  for (let k = 0; k < 54; k++) {
    const friday = addDays('2026-11-13', -14 * k);
    paychecks.push(row('pay' + String(k).padStart(2, '0'), fridays.has(friday) ? friday : addDays(friday, -1), PAY));
  }
  const extra = row('extra', '2026-10-14', 213800); // a Wednesday, within 15% of the paycheck
  const rows = [...paychecks, extra];
  const friday = paychecks.find((r) => r.day === '2026-10-16');
  for (const back of [120, 150, 180, DEEP]) {
    const where = 'floor ' + back + ' days back';
    // the day it posts and the next, the deposit stands in for the paycheck (a holiday paycheck counts the day it lands)
    const before = read(rows, back, '2026-10-15');
    assert.equal(before.paydays.has('extra'), true, where + ', read on 10-15');
    assert.equal(before.lastPayday, '2026-10-14', where + ', read on 10-15');
    const now = read(rows, back);
    assert.equal(now.cadence, 'biweekly', where);
    assert.equal(now.paydays.has('extra'), false, where + ': the deposit is money');
    assert.equal(now.paydays.has(friday.id), true, where + ': the Friday paycheck is the payday');
    assert.equal(now.lastPayday, '2026-11-12', where);
    for (const r of since(paychecks, back)) assert.equal(now.paydays.has(r.id), true, where + ': the paycheck of ' + r.day);
  }
});

test('two deposits the size of the paycheck since a floor 60 days back do not turn a pay every 14 days into twice a month', () => {
  // near the 30th and the 14th: four deposits on days of the month, three paychecks left unread
  const paychecks = ['2026-09-18', '2026-10-02', '2026-10-15', '2026-10-29', '2026-11-12'].map((day, k) => row('pay' + k, day, PAY));
  const extras = [row('extra1', '2026-09-29', 223100), row('extra2', '2026-10-13', 216400)];
  const reading = read([...paychecks, ...extras], 60);
  assert.equal(reading.cadence, 'biweekly');
  assert.equal(reading.rhythm.cadence, 'biweekly');
  assert.equal(reading.lastPayday, '2026-11-12');
  assert.equal(reading.paydays.size, 5, 'one payday a period');
  for (const k of [0, 2, 3, 4]) assert.equal(reading.paydays.has('pay' + k), true, 'the paycheck of ' + paychecks[k].day);
});

test('a deposit the size of the paycheck three days before the first paycheck after the floor is not its payday', () => {
  // near the 15th and the 30th: as many deposits like a paycheck as every 14 days, on more days of its own
  const paychecks = ['2026-09-17', '2026-10-01', '2026-10-15', '2026-10-30', '2026-11-12'].map((day, k) => row('pay' + k, day, PAY));
  const extras = [row('extra1', '2026-09-14', 188400), row('extra2', '2026-10-12', 242300)];
  const reading = read([...paychecks, ...extras], 63);
  assert.equal(reading.cadence, 'biweekly');
  assert.equal(reading.lastPayday, '2026-11-12');
  for (const r of paychecks) assert.equal(reading.paydays.has(r.id), true, 'the paycheck of ' + r.day);
  for (const r of extras) assert.equal(reading.paydays.has(r.id), false, r.id);
});

test('a payroll paid in two deposits keeps both from the first payday after any floor, whichever is the larger', () => {
  // paid by the hour in two parts, 60 and 40 in 100 of it, the parts in either order of their ids
  const rows = [];
  for (let k = 0; k < 40; k++) {
    const day = addDays('2026-11-10', -14 * k);
    const whole = 150000 + 7000 * ((k * 5) % 11);
    const at = String(k).padStart(2, '0');
    rows.push(row('pay' + at + (k % 2 ? 'a' : 'b'), day, Math.round(whole * 0.6)), row('pay' + at + (k % 2 ? 'b' : 'a'), day, Math.round(whole * 0.4)));
  }
  for (const back of [60, 90, 120, 180, 240, DEEP]) {
    const reading = read(rows, back);
    assert.equal(reading.cadence, 'biweekly', 'floor ' + back);
    for (const r of since(rows, back)) assert.equal(reading.paydays.has(r.id), true, 'floor ' + back + ': ' + r.id + ' of ' + r.day);
  }
});

test('a correction on the usual day gives the payday back to the paycheck beside it once three other paydays are known', () => {
  // a new payroll: Thursdays, with Fridays on 07-10 and 08-07; a correction lands on the Thursday of 07-09
  const paychecks = ['2026-06-11', '2026-06-25', '2026-07-10', '2026-07-23', '2026-08-07', '2026-08-20', '2026-09-03'].map((day, k) => row('pay' + k, day, PAY));
  const rows = [...paychecks, row('correction', '2026-07-09', 18700)];
  const on = (today) => readStream(rows, { floor: '2026-06-01', today });
  // two Thursday paydays are known: a deposit on a landing day is the payday whatever its amount
  for (const today of ['2026-07-13', '2026-07-22']) {
    assert.equal(on(today).paydays.has('correction'), true, today);
    assert.equal(on(today).paydays.has('pay2'), false, today);
  }
  // the third makes the stream steady in amount: the usual paycheck of 07-10 is the payday, and stays it
  for (const today of ['2026-07-23', '2026-08-06', '2026-08-21', '2026-10-01']) {
    assert.equal(on(today).paydays.has('correction'), false, today);
    for (const r of paychecks) if (r.day <= today) assert.equal(on(today).paydays.has(r.id), true, today + ': the paycheck of ' + r.day);
  }
  // one payday a period on every day, so a count of paydays never moves with it
  for (let today = '2026-07-13'; today <= '2026-09-14'; today = addDays(today, 1)) {
    const due = paychecks.filter((r) => r.day <= today).length;
    assert.equal(on(today).paydays.size, due, today);
    assert.equal(on(today).cadence, 'biweekly', today);
  }
});

test('a deposit alone in the slot the floor cuts is that period\'s payday: its paycheck is not in the record', () => {
  const rows = [...thursdayPayroll(), row('correction', '2026-09-19', 15000)]; // the day after the Friday paycheck of 09-18
  const cut = read(rows, 58); // the floor is the correction's own day
  assert.equal(cut.cadence, 'biweekly');
  assert.equal(cut.lastPayday, '2026-11-13');
  assert.equal(cut.paydays.has('correction'), true);
  assert.equal(read(rows, 59).paydays.has('correction'), false, 'with its paycheck in the record it is money');
});

/** mulberry32: a seeded draw in [0, 1). */
function draws(seed) {
  let x = seed >>> 0;
  return () => {
    x = (x + 0x6d2b79f5) >>> 0;
    let t = Math.imul(x ^ (x >>> 15), 1 | x);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The same payroll with the ordinary extras of a year at random: a paycheck on its Friday 1 time in 4, and in 1 period
 * in 8 a bonus, a correction (half of them on the Thursday of a period paid on its Friday) or a refund.
 */
function ordinaryRecord(seed) {
  const r = draws(seed);
  const between = (a, b) => a + Math.floor(r() * (b - a + 1));
  const rows = [];
  for (let k = 0; k < 54; k++) {
    const friday = addDays('2026-11-13', -14 * k);
    const late = r() < 0.25;
    const day = late ? friday : addDays(friday, -1);
    rows.push({ ...row('pay' + String(k).padStart(2, '0'), day, PAY), paycheck: true });
    if (r() >= 0.125) continue;
    const kind = r();
    const spot = r();
    const id = 'extra' + String(k).padStart(2, '0');
    const extra = kind < 1 / 3 ? row(id, addDays(day, between(2, 11)), between(45000, 260000))
      : kind < 2 / 3 ? row(id, late && spot < 0.5 ? addDays(friday, -1) : addDays(day, spot < 0.75 ? -2 : 3), between(3500, 35000))
        : row(id, addDays(day, between(1, 12)), between(1800, 26000));
    if (extra.day <= TODAY) rows.push({ ...extra, of: day });
  }
  return rows;
}

test('100 such records at random read the same under floors 60 to 119 days back as under a deep one', () => {
  let shared = 0;
  let cut = 0;
  for (let seed = 1; seed <= 100; seed++) {
    const rows = ordinaryRecord(seed);
    const deep = read(rows, DEEP);
    for (let back = 60; back < 120; back += 3) {
      const floor = addDays(TODAY, -back);
      const reading = read(rows, back);
      const where = 'record ' + seed + ', floor ' + back + ' days back';
      assert.equal(reading.cadence, 'biweekly', where);
      assert.equal(reading.lastPayday, deep.lastPayday, where);
      for (const r of since(rows, back)) {
        if (r.paycheck) assert.equal(reading.paydays.has(r.id), true, where + ': the paycheck of ' + r.day);
        else if (r.of >= floor) assert.equal(reading.paydays.has(r.id), false, where + ': the extra of ' + r.day);
        // its paycheck came before the floor: alone in the slot the floor cuts, it is that period's payday
        else if (reading.paydays.has(r.id)) cut += 1;
        if (!r.paycheck && r.of >= floor && rows.some((p) => p.paycheck && p.day >= floor && Math.abs(Date.parse(p.day) - Date.parse(r.day)) <= 3 * 86400000)) shared += 1;
      }
    }
  }
  assert.ok(shared >= 300, 'extras within 3 days of a paycheck, read ' + shared + ' times');
  assert.ok(cut >= 1 && cut <= 20, 'extras whose paycheck came before the floor, read as a payday ' + cut + ' times');
});
