/**
 * Finished months on every device: each puts what it counted in the shared file, by account and category, and a month reads
 * the same on all of them, however much each read of the bank itself. Nothing counts twice, a later correction stands, and no
 * purchase, merchant or day leaves a device. Every name and figure here is invented.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { checkDoc, defaultState } from '../js/model/schema.js';
import { mergeFeed } from '../js/model/merge.js';
import { refresh } from '../js/model/detect.js';
import { makeLedger } from '../js/model/ledger.js';
import { learnRule } from '../js/model/classify.js';
import { noteMove, seedCorrections } from '../js/model/corrections.js';
import { seedFlows } from '../js/model/flowsection.js';
import { readSharedFile, roundShared } from '../js/model/share.js';
import { addByHand, tickByHand } from '../js/model/byhand.js';
import { setPaid } from '../js/model/spending.js';
import { inAndOut, leaks, whereItWent } from '../js/model/flows.js';
import { monthExpenses, usualOf } from '../js/model/expenses.js';
import { exportBrief } from '../js/model/brief.js';
import { readBriefFile } from '../js/model/briefform.js';
import { briefText } from '../night/brief.mjs';
import { noteMonths } from '../js/model/monthnote.js';
import { boundMonths, countOf, elect, lastSettled, mergeMonths, monthsName, readMonths } from '../js/model/months.js';

const DAY_MS = 86400000;
const at = (month, day, hour = 12, year = 2026) => new Date(year, month - 1, day, hour).getTime();
const NOW = at(12, 27, 15);
const dateOnly = (day) => { const [y, m, d] = day.split('-').map(Number); return Date.UTC(y, m - 1, d) / 1000; };
let n = 0;
const row = (amount, day, description, more = {}) => ({ extId: 'R' + (++n), amount, posted: dateOnly(day), at: null, pending: false, description, payee: '', memo: '', mcc: null, ...more });
const CHECKING = { extId: 'ACT-CHK-7', connId: 'CON-1', institution: 'Example Bank', name: 'Main Checking' };
const CARD = { extId: 'ACT-CARD-3', connId: 'CON-2', institution: 'Other Bank', name: 'Blue Card' };
const feed = (accounts, now = NOW) => ({
  src: 'simplefin', fetchedAt: now, fromMs: now - 200 * DAY_MS, toMs: now, errors: [],
  accounts: accounts.map(([who, txs]) => ({ ...who, currency: 'USD', balance: who === CARD ? -30000 : 512300, available: null, asOf: now - 3600000, txs })),
});

const checking = [
  row(-900, '2026-08-20', 'QUARRY CAFE 0042'), row(-5200, '2026-09-09', 'SPRUCE SUPERMARKET'), row(-3000, '2026-10-06', 'ATM WITHDRAWAL 0044'), row(-4100, '2026-10-20', 'SPRUCE SUPERMARKET'),
  row(-50000, '2026-11-03', 'ONLINE TRANSFER TO KESTREL REALTY'), row(-2600, '2026-11-12', 'QUARRY CAFE 0042'), row(-7000, '2026-11-20', 'ATM WITHDRAWAL 0044'), row(-3300, '2026-12-08', 'SPRUCE SUPERMARKET'),
];
const card = [
  row(-6100, '2026-10-11', 'UNIQLO USA 5TH AVE'), row(-2500, '2026-10-19', 'UBER TRIP'), row(-8400, '2026-11-05', 'SPRUCE SUPERMARKET'), row(-1900, '2026-11-09', 'UBER TRIP'),
  row(-1900, '2026-11-15', 'UBER TRIP'), row(-12000, '2026-11-18', 'UNIQLO USA 5TH AVE'), row(1500, '2026-11-22', 'UBER TRIP'), row(-700, '2026-11-24', 'XQZW 7781'),
];

/** A device that read these accounts, its record begun `made`. */
function device(name, accounts, made = NOW - 150 * DAY_MS, now = NOW) {
  const state = defaultState(made);
  mergeFeed(state, feed(accounts, now), now);
  refresh(state, now);
  seedCorrections(state);
  seedFlows(state, now);
  return { name, state };
}
const store = (text = null) => ({ text, sha: 0, writes: 0 });
async function round(one, repo, now = NOW) {
  noteMonths(one.state, one.name, now);
  const result = await roundShared({ state: () => one.state, update: (change) => { change(one.state); refresh(one.state, now); } }, {
    read: async () => ({ text: repo.text, sha: String(repo.sha) }),
    write: async (text) => { repo.text = text; repo.sha += 1; repo.writes += 1; return {}; },
  }, () => now);
  assert.equal(result.ok, true);
  return result;
}
async function settle(devices, repo, now = NOW) {
  for (let i = 0; i < 4; i++) for (const one of devices) await round(one, repo, now);
  const writes = repo.writes;
  for (const one of devices) await round(one, repo, now);
  assert.equal(repo.writes, writes, 'once they agree, no device writes again');
}
const month = (one, ym, now = NOW) => monthExpenses(one.state, now, { day: ym + '-15' });
const byRow = (m) => Object.fromEntries(m.groups.flatMap((group) => group.rows).filter((r) => r.cents).map((r) => [r.key, r.cents]));
const rowOf = (m, key) => m.groups.flatMap((group) => group.rows).find((r) => r.key === key);
const same = (devices, months = ['2026-09', '2026-10', '2026-11'], now = NOW) => {
  for (const ym of months) {
    const [first, ...rest] = devices.map((one) => { const m = month(one, ym, now); return { total: m.total, rows: byRow(m), perDay: m.perDay }; });
    for (const other of rest) assert.deepEqual(other, first, ym);
  }
};
/** The owner files a purchase, on this move only. */
function file(one, find, category, when, only = true) {
  const tx = one.state.txs.find(find);
  assert.ok(tx, 'the purchase is there');
  learnRule(one.state, tx.id, { category }, { onlyThis: only });
  noteMove(one.state, tx.id, when);
  refresh(one.state, NOW);
}

test('a device that never read an account takes the months of one that did; one that holds the same rows keeps its own list', async () => {
  const full = device('full', [[CHECKING, checking], [CARD, card]]);
  const late = device('late', [[CHECKING, checking]], NOW - 5 * DAY_MS);
  const before = month(late, '2026-11').total;
  const whole = month(full, '2026-11').total;
  assert.ok(before < whole);
  const repo = store();
  await settle([full, late], repo);
  same([full, late]);
  assert.equal(month(late, '2026-11').total, whole, 'the full device\'s figure did not move');
  const m = month(late, '2026-11');
  assert.deepEqual([m.elsewhere, m.away], [true, whole - before]);
  assert.equal(month(full, '2026-11').elsewhere, false);
  // what it can list it lists, and it says how much it cannot
  const food = rowOf(m, 'groceries');
  assert.deepEqual([food.cents, food.away, food.txs.length], [8400, 8400, 0]);
  const cash = rowOf(m, 'cash_withdrawal');
  assert.deepEqual([cash.cents, cash.away, cash.txs.length], [7000, 0, 1]);
  assert.equal(m.days.reduce((x, one) => x + one.cents, 0), before, 'the days are this device\'s own rows');
  assert.equal(m.day, '2026-11-15');
  assert.equal(m.dayCents, 0);
  // September: alike on both, so nothing is taken
  assert.equal(month(late, '2026-09').elsewhere, false);
  assert.equal(checkDoc(late.state), null);
});

test('the month under way, and one that ended within a week, stay each device\'s own', async () => {
  assert.equal(lastSettled('2026-12-27'), '2026-11');
  assert.equal(lastSettled('2026-12-07'), '2026-10');
  assert.equal(lastSettled('2026-12-08'), '2026-11');
  const early = at(12, 5);
  const cut = (list) => list.filter((one) => one.posted * 1000 <= early);
  const full = device('full', [[CHECKING, cut(checking)], [CARD, cut(card)]], early - 100 * DAY_MS, early);
  const late = device('late', [[CHECKING, cut(checking)]], early - DAY_MS, early);
  const before = month(late, '2026-11', early).total;
  await settle([full, late], store(), early);
  assert.equal(month(late, '2026-11', early).total, before);
  same([full, late], ['2026-10'], early);
  const m = monthExpenses(late.state, early);
  assert.deepEqual([m.current, m.elsewhere, m.away], [true, false, 0]);
});

test('each of two devices lacks an account the other has: both get both', async () => {
  const other = { extId: 'ACT-3', connId: 'CON-3', institution: 'Third Bank', name: 'Spare Checking' };
  const extra = [row(-2200, '2026-10-08', 'SPRUCE SUPERMARKET'), row(-4400, '2026-11-08', 'SPRUCE SUPERMARKET')];
  const a = device('a', [[CHECKING, checking], [CARD, card]]);
  const b = device('b', [[CHECKING, checking], [other, extra]]);
  const total = month(a, '2026-11').total + 4400;
  await settle([a, b], store());
  same([a, b]);
  assert.equal(month(a, '2026-11').total, total);
  assert.equal(rowOf(month(a, '2026-11'), 'groceries').away, 4400);
});

test('a purchase read twice on one device makes no month higher', async () => {
  const clean = device('clean', [[CHECKING, checking], [CARD, card]]);
  const doubled = device('doubled', [[CHECKING, checking], [CARD, card]]);
  const twin = doubled.state.txs.find((tx) => tx.amount === 12000);
  doubled.state.txs.push({ ...twin, id: 'again', ext: { src: 'simplefin', id: 'OTHER' }, day: '2026-11-19', fp: twin.fp + 'x' });
  const third = device('third', [[CHECKING, checking]]);
  const whole = month(clean, '2026-11').total;
  assert.equal(month(doubled, '2026-11').total, whole + 12000);
  await settle([doubled, clean, third], store());
  same([doubled, clean, third]);
  assert.equal(month(third, '2026-11').total, whole);
});

test('a purchase two devices date a day apart, across the end of a month, counts once on each', async () => {
  const early = card.map((one) => (one.amount === -8400 ? { ...one, posted: dateOnly('2026-10-31') } : one));
  const later = card.map((one) => (one.amount === -8400 ? { ...one, posted: dateOnly('2026-11-01') } : one));
  const a = device('a', [[CHECKING, checking], [CARD, early]]);
  const b = device('b', [[CHECKING, checking], [CARD, later]]);
  const both = month(a, '2026-10').total + month(a, '2026-11').total;
  const c = device('c', [[CHECKING, checking]]);
  await settle([a, b, c], store());
  same([a, b, c]);
  assert.equal(month(c, '2026-10').total + month(c, '2026-11').total, both);
});

test('a correction made later stands over an older total, also while the device with the fuller month stays closed', async () => {
  const full = device('full', [[CHECKING, checking], [CARD, card]]);
  const late = device('late', [[CHECKING, checking]]);
  const partCard = card.filter((one) => one.posted >= dateOnly('2026-11-15'));
  const part = device('part', [[CHECKING, checking], [CARD, partCard]]);
  const repo = store();
  await settle([full, late, part], repo);
  same([full, late, part]);
  const whole = month(late, '2026-11').total;
  assert.equal(rowOf(month(part, '2026-11'), 'groceries').cents, 8400, 'the part of the month it did not read comes from the full one');
  // a big purchase turns out to be a move between accounts: said on the device that holds only a part of the month
  file(part, (tx) => tx.amount === 12000, 'transfer', NOW + 1000);
  await settle([part, late], repo, NOW + 2000);
  assert.equal(month(part, '2026-11').total, whole - 12000);
  assert.equal(month(late, '2026-11').total, whole - 12000);
  // the full device opens: it applies the correction itself, once
  await settle([full, part, late], repo, NOW + 60000);
  same([full, part, late]);
  assert.equal(month(full, '2026-11').total, whole - 12000);
  // and a new category moves the amount, not the total
  file(full, (tx) => tx.amount === 700, 'groceries', NOW + 70000);
  await settle([full, part, late], repo, NOW + 80000);
  same([full, part, late]);
  assert.equal(rowOf(month(late, '2026-11'), 'groceries').cents, 9100);
  // a device linked after all that counts with the corrections already in: they are not applied to it again
  const fresh = device('fresh', [[CHECKING, checking], [CARD, card]]);
  await settle([fresh, late], repo, NOW + 90000);
  same([fresh, late]);
  assert.equal(month(fresh, '2026-11').total, whole - 12000);
});

test('a payment ticked by hand that another device sees the bank\'s row of counts once, on both', async () => {
  const spare = { extId: 'ACT-3', connId: 'CON-3', institution: 'Third Bank', name: 'Spare Checking' };
  const full = device('full', [[CHECKING, checking], [spare, [row(-60000, '2026-11-07', 'Zelle payment to WILLOW HOMES 23841907215')]]]);
  const late = device('late', [[CHECKING, checking]]);
  const rent = addByHand(full.state, { name: 'Flat rent', amount: 60000, dueDay: 5 }, '2026-11-01', at(11, 1));
  assert.ok(tickByHand(full.state, rent.id, '2026-11-05', true, at(11, 5)));
  refresh(full.state, NOW);
  assert.equal(full.state.txs.find((tx) => tx.amount === 60000).recurringId, rent.id);
  const whole = month(full, '2026-11').total;
  await settle([full, late], store());
  assert.equal(late.state.recurring.filter((one) => one.byHand).length, 1);
  same([full, late]);
  const m = month(late, '2026-11');
  assert.deepEqual([m.total, rowOf(m, 'housing').cents, m.hand.count, m.asks.length, m.gaps.length], [whole, 60000, 0, 0, 0]);
});

test('a payment only its tick shows counts beside another device\'s month, and cash that paid one is not cash as well', async () => {
  const wallet = [...card, row(-35000, '2026-11-03', 'ATM WITHDRAWAL 0044')];
  const full = device('full', [[CHECKING, checking], [CARD, wallet]]);
  const late = device('late', [[CHECKING, checking]]);
  const share = addByHand(full.state, { name: 'Flat share', amount: 30000, dueDay: 5 }, '2026-11-01', at(11, 1));
  tickByHand(full.state, share.id, '2026-11-05', true, at(11, 6));
  const repo = store();
  await settle([full, late], repo);
  same([full, late]);
  const open = month(late, '2026-11').total;
  setPaid(full.state, share.id, '2026-11-05', 'cash', 30000, NOW + 1000);
  await settle([full, late], repo, NOW + 2000);
  same([full, late]);
  const m = month(late, '2026-11');
  assert.equal(m.total, open - 30000);
  assert.deepEqual([rowOf(m, 'housing').cents, rowOf(m, 'cash_withdrawal').cents], [30000, 12000]);
});

test('an account the owner left out on a device stays out there', async () => {
  const full = device('full', [[CHECKING, checking], [CARD, card]]);
  const out = device('out', [[CHECKING, checking], [CARD, card]]);
  out.state.accounts.find((a) => a.name === 'Blue Card').hidden = true;
  const own = month(out, '2026-11').total;
  await settle([full, out], store());
  assert.equal(month(out, '2026-11').total, own);
});

test('one account under a new id, on a device where the bank was linked again, is still one account', async () => {
  const more = [...card, row(-3100, '2026-11-26', 'QUARRY CAFE 0042')];
  const old = device('old', [[CHECKING, checking], [CARD, more]]);
  const again = device('again', [[CHECKING, checking], [{ ...CARD, extId: 'ACT-NEW-9', connId: 'CON-9' }, more]]);
  const third = device('third', [[CHECKING, checking]]);
  const whole = month(old, '2026-11').total;
  const october = month(old, '2026-10').total;
  await settle([old, again, third], store());
  same([old, again, third]);
  assert.deepEqual([month(third, '2026-11').total, month(third, '2026-10').total], [whole, october]);
  // the device that kept its record through the change writes under the new id, and nothing stays under the old one
  const repo = store();
  await settle([old, third], repo);
  old.state.accounts.find((a) => a.name === 'Blue Card').ext.id = 'ACT-NEW-9';
  await settle([old, third], repo, NOW + 1000);
  assert.equal(month(third, '2026-11').total, whole);
});

test('every page counts the month alike: a period that holds it whole takes it, one that cuts through it says so and compares nothing', async () => {
  const full = device('full', [[CHECKING, checking], [CARD, card]]);
  const late = device('late', [[CHECKING, checking]]);
  await settle([full, late], store());
  for (const days of [90, 365]) {
    const [a, b] = [full, late].map((one) => whereItWent(one.state, NOW, days));
    assert.equal(b.total, a.total, days + ' days');
    assert.equal(inAndOut(late.state, NOW, days).out.cents, a.total);
    assert.deepEqual(b.groups.flatMap((g) => g.rows).map((r) => [r.category, r.amount]), a.groups.flatMap((g) => g.rows).map((r) => [r.category, r.amount]));
    const list = b.groups.flatMap((g) => g.rows).find((r) => r.category === 'shopping').merchants;
    assert.deepEqual(list.map((m) => [m.elsewhere, m.merchant, m.count]), [[true, '', 0]]);
    for (const r of b.groups.flatMap((g) => g.rows)) assert.equal(r.merchants.reduce((x, m) => x + m.amount, 0), r.amount);
    assert.ok(b.top.every((m) => m.merchant));
    assert.ok(leaks(late.state, NOW, days));
  }
  const ledger = makeLedger(late.state, NOW);
  assert.deepEqual(ledger.elsewhere('2026-11-28', '2026-12-27'), { months: [], short: ['2026-11'] });
  assert.deepEqual(ledger.elsewhere('2026-10-01', '2026-12-27'), { months: ['2026-10', '2026-11'], short: [] });
  const w = whereItWent(late.state, NOW, 30);
  assert.deepEqual([w.window.comparable, w.before, w.change], [true, null, null]);
  const io = inAndOut(late.state, NOW, 30);
  assert.deepEqual([io.out.before, io.out.change, io.in.before], [null, null, 0], 'money in is still compared');
  assert.equal(inAndOut(full.state, NOW, 30).out.before !== null, true);
  // what a category usually costs, for a plan, is the same too
  assert.deepEqual(usualOf(ledger, 'groceries').month > 0, true);
});

test('the brief: every device writes the same months, says where its days and periods hold less, and an older file\'s lower month is no disagreement', async () => {
  const full = device('full', [[CHECKING, checking], [CARD, card]]);
  const late = device('late', [[CHECKING, checking]]);
  const write = (one, name) => { const file = readBriefFile(JSON.stringify(exportBrief(one.state, NOW, name))); assert.ok(file, 'the file is sound'); return file; };
  const old = write(late, 'late');
  for (const m of old.expenses.months) delete m.elsewhere;
  for (const f of old.flows) delete f.short;
  assert.ok(readBriefFile(JSON.stringify(old)), 'a file of the build before is still read');
  await settle([full, late], store());
  const [a, b] = [write(full, 'full'), write(late, 'late')];
  const past = (file) => file.expenses.months.filter((m) => !m.current).map(({ elsewhere, ...m }) => m);
  assert.deepEqual(past(b), past(a));
  assert.deepEqual([a.expenses.months[1].elsewhere, b.expenses.months[1].elsewhere > 0, b.flows[0].short, a.flows[0].short], [0, true, ['2026-11'], []]);
  const text = briefText(b, { others: [a] });
  assert.doesNotMatch(text, /devices disagree/);
  assert.match(text, /A finished month takes, account by account, the fuller count of the owner's devices/);
  assert.match(text, /In November 2026, the days below hold only what one device read/);
  assert.match(text, /The spending of the last 30 days may be too low: it begins inside a month/);
  assert.doesNotMatch(briefText(a, { others: [b] }), /devices disagree|may be too low: it|hold only what one device/);
  assert.doesNotMatch(briefText(a, { others: [old] }), /devices disagree/, 'the older file holds less');
  assert.match(briefText({ ...b, expenses: old.expenses }, { others: [a] }), /devices disagree/, 'a device that has not updated yet still says so');
});

test('what travels is totals: no purchase, merchant, account name or day; an older build carries it whole', async () => {
  const full = device('full', [[CHECKING, checking], [CARD, card]]);
  const late = device('late', [[CHECKING, checking]]);
  const repo = store();
  await settle([full, late], repo);
  const section = JSON.parse(repo.text).months;
  const text = JSON.stringify(section);
  for (const word of ['UNIQLO', 'Uniqlo', 'uniqlo', 'QUARRY', 'Quarry', 'quarry', 'Blue Card', 'Example', 'ACT-', 'CON-', 'full', 'late']) assert.ok(!text.includes(word), word);
  assert.doesNotMatch(text, /\d{4}-\d{2}-\d{2}/, 'no day');
  for (const key of Object.keys(section)) {
    assert.match(key, /^[0-9a-f]{13}\|a[0-9a-f]{13}\|2026-(08|09|10|11)$/);
    assert.deepEqual(Object.keys(section[key].v).filter((name) => !['c', 'd', 'e', 'h', 'n', 'seen'].includes(name)), []);
  }
  assert.ok(!Object.keys(section).some((key) => key.endsWith('2026-12')), 'the month under way is not there');
  const read = readSharedFile(repo.text);
  assert.deepEqual(read.months, readMonths(section));
});

test('the section: bad input refuses the file, a cell written another way is carried and never read, old months and removals go', () => {
  const key = '0123456789abc|a0123456789abc|2026-10';
  const v = { d: 2, n: 3, h: 'p0123456789abc', c: { groceries: 500 }, seen: 5 };
  assert.deepEqual(readMonths({ [key]: { v, at: 1 } }), { [key]: { v, at: 1 } });
  for (const bad of [[], 7, { x: { v, at: 1 } }, { [key]: { v, at: -1 } }, { [key]: { v: 4, at: 1 } }, { [key]: 1 }, { [key.replace('2026-10', '2026-13')]: { v, at: 1 } }]) assert.equal(readMonths(bad), null);
  assert.equal(readMonths(JSON.parse('{"' + key + '":{"v":{"__proto__":{"a":1}},"at":1}}')), null);
  const later = { [key]: { v: { ...v, c: { groceries: 'many' } }, at: 9 } };
  assert.deepEqual(readMonths(later), later);
  assert.equal(countOf(later[key].v), null);
  assert.deepEqual(mergeMonths(later, { [key]: { v, at: 3 } }), later);
  assert.deepEqual(mergeMonths({ [key]: { v, at: 3 } }, later), later);
  const old = key.replace('2026-10', '2024-10');
  assert.deepEqual(Object.keys(boundMonths({ [key]: { v, at: 1 }, [old]: { v, at: 1 } })), [key]);
  const gone = key.replace('0123456789abc|a', 'aaaaaaaaaaaaa|a');
  assert.deepEqual(Object.keys(boundMonths({ [key]: { v, at: 500 * DAY_MS }, [gone]: { v: null, at: 1 } })), [key]);
  const blank = defaultState(NOW);
  assert.equal(elect(blank, '2026-12-27').months.size, 0);
  assert.notEqual(monthsName(blank, 'x'), monthsName(defaultState(NOW + 1), 'x'), 'a record begun anew writes beside the old one, never over it');
});

test('the screens: the month says what another device read, the line says what it cannot list, and a period that cuts through it compares nothing', () => {
  const pages = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('./helpers/months-views.mjs', import.meta.url))], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
  const text = (page) => page.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  for (const page of [pages.late, pages.chess]) {
    assert.match(text(page), /\$223\.00 of November was read by another of your devices\. It is in the total and in each category, but those purchases can only be listed there\./);
    assert.match(text(page), /\$84\.00 of this was read by another of your devices, so those purchases are not listed here\./);
    assert.match(text(page), /These days show only what this device read, so they can add up to less than November\./);
    assert.match(text(page), /All expenses — \$249\.00|\$249\.00/);
  }
  assert.match(text(pages.full), /\$249\.00/);
  for (const page of [pages.full, pages.now]) assert.doesNotMatch(text(page), /was read by another of your devices|These days show only/);
  assert.doesNotMatch(text(pages.full), /another of your devices/);
  assert.match(text(pages.days30), /These 30 days hold only part of November, and another of your devices read more purchases then\./);
  assert.doesNotMatch(text(pages.days90), /hold only part/);
  assert.match(text(pages.days90), /Read by another of your devices \$120\.00/);
  for (const page of Object.values(pages)) assert.doesNotMatch(page, /undefined|NaN|\[object|\{(amount|month|months|days)\}/);
});

test('an account with nothing in a finished month (savings, a brokerage, one linked today) stops no page once the devices share', async () => {
  const idle = { extId: 'ACT-SAV-1', connId: 'CON-1', institution: 'Example Bank', name: 'Savings' };
  const today = { extId: 'ACT-NEW-2', connId: 'CON-4', institution: 'Fourth Bank', name: 'New Checking' };
  const lists = [[CHECKING, checking], [CARD, card], [idle, []], [today, [row(-450, '2026-12-26', 'QUARRY CAFE 0042')]]];
  const full = device('full', lists);
  const late = device('late', [lists[0], lists[2], lists[3]]);
  await settle([full, late], store());
  for (const one of [full, late]) assert.ok(elect(one.state, '2026-12-27').months instanceof Map);
  same([full, late]);
  assert.equal(month(late, '2026-11').elsewhere, true);
  // and a device that holds no purchase at all, beside the others' months
  const empty = device('empty', [[idle, []]]);
  seedFlows(empty.state, NOW);
  empty.state.share.months = full.state.share.months;
  empty.state.share.flows = full.state.share.flows;
  assert.ok(elect(empty.state, '2026-12-27').months instanceof Map);
  assert.ok(monthExpenses(empty.state, NOW));
});

/* --------------------------------------------------------------- random play */

function dice(seed) {
  let x = seed * 2654435761 % 4294967296;
  return (most) => { x = (x * 1664525 + 1013904223) % 4294967296; return Math.floor(x / 4294967296 * most); };
}

test('random devices, readings, corrections and orders always end alike, and count the owner\'s true total when no purchase is missing everywhere', async () => {
  const names = ['SPRUCE SUPERMARKET', 'UBER TRIP', 'UNIQLO USA 5TH AVE', 'QUARRY CAFE 0042', 'XQZW 7781', 'ATM WITHDRAWAL 0044'];
  let sound = 0;
  for (let seed = 1; seed <= 25; seed++) {
    const roll = dice(seed);
    const all = [CHECKING, CARD, { extId: 'ACT-3', connId: 'CON-3', institution: 'Third Bank', name: 'Spare Checking' }].map((who) => [who,
      [row(-100, '2026-08-20', names[3]), ...Array.from({ length: 24 + roll(20) }, () => {
        const m = 9 + roll(3);
        return row(-(100 + roll(9000)), '2026-' + String(m).padStart(2, '0') + '-' + String(1 + roll(28)).padStart(2, '0'), names[roll(names.length)]);
      })]]);
    const whole = device('whole', all);
    const devices = [0, 1, 2, 3].map((i) => {
      const some = all.filter((_, k) => k === 0 || roll(3) > 0).map(([who, txs]) => {
        const from = roll(3) === 0 ? '2026-10-1' + roll(10) : '2026-08-01'; // the bank gave this device less of the past
        return [who, txs.filter((one, k) => k === 0 || one.posted >= dateOnly(from))];
      });
      return device('d' + i, some, NOW - (i + 1) * 9 * DAY_MS);
    });
    const count = (one, who) => {
      const a = one.state.accounts.find((x) => x.ext && x.ext.id === who.extId);
      return a ? one.state.txs.filter((tx) => tx.accountId === a.id && tx.day >= '2026-09-01').length : -1;
    };
    const held = all.every(([who]) => devices.some((one) => count(one, who) === count(whole, who)));
    if (held) sound += 1;
    const repo = store();
    const check = (now) => {
      same(devices, undefined, now);
      for (const ym of ['2026-09', '2026-10', '2026-11']) if (held) assert.deepEqual([seed, ym, byRow(month(devices[0], ym, now))], [seed, ym, byRow(month(whole, ym, now))]);
    };
    await settle(devices, repo);
    check(NOW);
    for (let step = 1; step <= 3; step++) {
      const one = devices[roll(4)];
      const list = one.state.txs.filter((tx) => tx.day < '2026-12-01' && tx.kind === 'spend' && tx.source === 'bank');
      const tx = list[roll(list.length)];
      const category = ['groceries', 'transfer', 'gifts'][roll(3)];
      const now = NOW + step * 100000;
      const theirs = whole.state.txs.find((x) => x.ext.id === tx.ext.id);
      file(one, (x) => x === tx, category, now);
      file(whole, (x) => x === theirs, category, now);
      await settle(devices, repo, now + 1000);
      check(now + 1000);
    }
  }
  assert.ok(sound > 5, 'enough of the plays hold everything somewhere: ' + sound);
});
