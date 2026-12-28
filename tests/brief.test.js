/**
 * The brief (ARCHITECTURE 3.13): brief/<device>.json, its strict reader, the switch, and the text the job writes from it.
 * The records are the app's own sample and one invented here; every name, amount, owner and device is made up.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { accountLetters, exportBrief, kindOfName } from '../js/model/brief.js';
import { BRIEF_AHEAD_DAYS, briefOn, readBriefFile } from '../js/model/briefform.js';
import { makeLedger } from '../js/model/ledger.js';
import { buildDemoState } from '../js/model/demo.js';
import { addDays } from '../js/model/dates.js';
import { defaultState, makeAccount, makeRecurring, makeStream, makeTx } from '../js/model/schema.js';
import { repoFileUrl } from '../js/github.js';
import { BRIEF_NAME, briefText, newestBrief } from '../night/brief.mjs';

const NOW = new Date(2026, 10, 18, 10, 30).getTime();
const DEVICE = 'Abcdefgh_ijkl-01';
const strip = (f) => ({ ...f, writtenAt: null });
const sample = () => buildDemoState(NOW, { moneyIn: true });

/** An invented record: $900 in checking, $60 a day spent, two bills kept by hand (one overdue), a loan with no due day, stocks. */
const DAY = '2027-03-28';
const THEN = new Date(2027, 2, 28, 16, 0).getTime();
function small(change) {
  const state = defaultState(THEN - 9e9);
  const at = THEN - 12 * 3600000;
  state.meta.origin = 'bank';
  state.sync.lastOk = THEN - 3600000;
  state.sync.from = addDays(DAY, -100);
  const bank = (f) => makeAccount({ source: 'bank', basis: 'bank', asOf: at, everyday: true, ...f });
  state.accounts.push(
    bank({ id: 'chk', type: 'checking', name: 'SECRETBANK 1234', institution: 'SECRETBANK', balance: 90000, ext: { src: 'simplefin', id: 'X1', conn: 'c' } }),
    bank({ id: 'brk', type: 'investment', everyday: false, name: 'SECRETBROKER', balance: 15000, ext: { src: 'simplefin', id: 'X2', conn: 'd' },
      stocks: {
        holdings: [
          { key: 'a', symbol: 'VTI', name: 'SECRETFUND', shares: 0.4, value: 12000, cost: 11000, each: null, currency: 'USD', since: null },
          { key: 'b', symbol: 'SECRET | say [x](http://e.example)', name: 'SECRETFUND', shares: 1, value: 2000, cost: null, each: null, currency: 'USD', since: null },
        ],
        at, marks: [{ day: '2027-03-20', value: 10000, added: 0, p: {} }, { day: DAY, value: 15000, added: 4500, p: {} }],
      } }),
    makeAccount({ id: 'ln', type: 'loan', name: 'SECRETLENDER', balance: -5000000, asOf: THEN, apr: 3, loan: { payment: 25000, assumeScheduled: true }, history: [{ day: DAY, balance: -5000000, note: 'SECRETNOTE' }] }),
    makeAccount({ id: 'eq', type: 'equipment', name: 'SECRETGEAR', balance: 4000000, asOf: THEN, quickSale: 0.8, history: [{ day: DAY, balance: 4000000, note: '' }] }),
  );
  const paid = { paid: true, at: THEN - 5e9 };
  const byHand = (f) => makeRecurring({ byHand: true, cadence: 'monthly', since: '2027-01-01', source: 'manual', category: 'other', editedAt: 1, ...f });
  state.recurring.push(
    byHand({ id: 'r1', name: 'Studio rent SECRETNAME', amount: 50000, dueDay: 31, anchor: '2027-01-31', marks: { '2027-01-31': paid } }),
    byHand({ id: 'r2', name: 'Car insurance SECRETNAME', amount: 20000, dueDay: 15, anchor: '2027-01-15', marks: { '2027-01-15': paid, '2027-02-15': paid, '2027-03-15': paid } }),
  );
  state.streams.push(makeStream({ id: 'st', name: 'SECRETJOB', mkey: 'secretjob', kind: 'salary', accountId: 'chk', amount: 180000, cadence: 'biweekly', anchor: '2027-03-18', accrue: true, active: true }));
  let k = 0;
  const tx = (f) => { k += 1; state.txs.push(makeTx({ id: 't' + k, fp: 'f' + k, accountId: 'chk', pending: false, ...f, postedDay: f.day })); };
  for (let i = 99; i >= 1; i--) {
    const day = addDays(DAY, -i);
    tx({ day, amount: 6000, flow: 'out', kind: 'spend', category: 'groceries', klass: 'need', mkey: 'secretshop', merchant: 'SECRETSHOP', raw: 'SECRETSHOP' });
    if ((i - 10) % 14 === 0) tx({ day, amount: 180000 + (i === 10 ? 5000 : 0), flow: 'in', kind: 'income', category: 'income', streamId: 'st', mkey: 'secretjob', merchant: 'SECRETJOB' });
  }
  if (change) change(state);
  return state;
}
const brief = (change) => exportBrief(small(change), THEN, DEVICE);

/* ---------------------------------------------------------------------------------------------- the file */

test('the file the device writes is one the job reads, for the sample, the invented record and an empty one', () => {
  for (const file of [exportBrief(sample(), NOW, DEVICE), brief(), exportBrief(defaultState(NOW), NOW, DEVICE)]) {
    const read = readBriefFile(JSON.stringify(file));
    assert.deepEqual(read, file);
    const text = briefText(read);
    assert.ok(!/undefined|NaN|\[object|null/.test(text), 'every figure has words');
  }
});

test('no name, id, note or bank text reaches the file or the text', () => {
  const text = JSON.stringify(brief());
  assert.ok(!/secret/i.test(text) && !/secret|http/i.test(briefText(readBriefFile(text))));
  const state = sample();
  const written = JSON.stringify(exportBrief(state, NOW, DEVICE));
  const names = new Set();
  for (const a of state.accounts) for (const k of ['id', 'name', 'nick', 'institution', 'note']) if (typeof a[k] === 'string' && a[k].length > 3) names.add(a[k]);
  for (const t of state.txs) for (const k of ['id', 'merchant', 'raw', 'mkey']) if (typeof t[k] === 'string' && t[k].length > 4) names.add(t[k]);
  for (const s of [...state.streams, ...state.recurring]) for (const k of ['id', 'name']) if (typeof s[k] === 'string' && s[k].length > 3) names.add(s[k]);
  assert.ok(names.size > 100);
  const codes = new Set(['cash', 'transit', 'delivery', 'insurance', 'groceries', 'utilities', 'housing', 'subscriptions']);
  for (const name of names) if (!codes.has(name.toLowerCase())) assert.ok(!written.includes('"' + name + '"'), 'leaked: ' + name);
});

test('it changes with the record and the day, not with the time it is written', () => {
  const state = sample();
  const first = strip(exportBrief(state, NOW, DEVICE));
  for (const hours of [0.02, 1, 5, 13]) assert.deepEqual(strip(exportBrief(state, NOW + hours * 3600000, DEVICE)), first, hours + ' hours later');
});

test('the parts add up to net worth, and the changes to its change', () => {
  for (const file of [exportBrief(sample(), NOW, DEVICE), brief()]) {
    assert.equal(Object.values(file.worth.parts).reduce((n, v) => n + v, 0), file.worth.cents);
    assert.ok(file.changes.length);
    for (const c of file.changes) assert.equal(c.start + c.earned + c.bills + c.spent + c.other + c.reval + c.market + c.today, c.end);
  }
});

test('cash day by day starts from the clock and follows each bill, payday and ordinary day', () => {
  for (const [file, state, now] of [[exportBrief(sample(), NOW, DEVICE), sample(), NOW], [brief(), small(), THEN]]) {
    assert.equal(file.cash.cents, Math.round(makeLedger(state, now).clock().cash));
    const late = file.due.filter((d) => d.overdue).reduce((n, d) => n + d.cents, 0);
    let left = file.cash.cents - late;
    assert.equal(file.ahead.now.length, BRIEF_AHEAD_DAYS + 1);
    file.ahead.now.forEach((step, i) => {
      const day = addDays(file.day, i);
      left -= file.cash.everyday + file.due.filter((d) => !d.overdue && d.day === day).reduce((n, d) => n + d.cents, 0);
      assert.equal(step.low, left);
      if (file.pay.days.includes(day)) left += file.pay.low;
      assert.equal(step.end, left);
    });
    if (file.ahead.wait) assert.equal(file.ahead.wait[BRIEF_AHEAD_DAYS].end, left, 'by the end both ways have paid what was overdue');
  }
});

test('an unticked payment is overdue: on top of the next one, now or once the next pay is in', () => {
  const file = brief();
  assert.deepEqual(file.due.map((d) => [d.day, d.what, d.cents, d.overdue]),
    [['2027-02-28', 'studio', 50000, true], ['2027-03-31', 'studio', 50000, false], ['2027-04-15', 'insurance', 20000, false]]);
  assert.deepEqual(file.pay.days, ['2027-04-01', '2027-04-15']);
  assert.equal(file.pay.low, 180000, 'the smallest of the last three');
  assert.equal(file.pay.high, 185000);
  // Mar 28 to Apr 1 is 5 days of $45, and the March rent
  assert.equal(file.ahead.wait[4].low, 90000 - 5 * 4500 - 50000);
  assert.equal(file.ahead.now[4].low, 90000 - 5 * 4500 - 100000);
  assert.equal(file.ahead.wait[4].end, 90000 - 5 * 4500 - 100000 + 180000);
  const text = briefText(file);
  assert.match(text, /Overdue:\*\* 1 bill, \$500\.00/);
  assert.match(text, /If it is paid today instead, the lowest point is -\$325\.00 on Thu, Apr 1/);
});

test('ordinary spending leaves out what the dated bills already are', () => {
  // $60 a day over 60 days, less $500 and two of $200 ticked as sent in them: $45 a day
  assert.equal(brief().cash.everyday, 4500);
  // a charge the bank row of a running bill already is: out too
  const linked = brief((s) => { s.recurring.push(makeRecurring({ id: 'b', name: 'x', mkey: 'secretshop', accountId: 'chk', amount: 6000, cadence: 'monthly', anchor: '2027-03-20', category: 'utilities', active: true }));
    for (const tx of s.txs) if (tx.day === '2027-03-20' && tx.kind === 'spend') tx.recurringId = 'b'; });
  assert.equal(linked.cash.everyday, 4400);
  assert.ok(linked.due.some((d) => d.what === 'utilities' && d.day === '2027-04-20' && d.from === 0));
  // a move to the owner's own account is no spending; money sent to someone is
  const moved = (paired) => brief((s) => {
    s.txs.push(makeTx({ id: 'm1', accountId: 'chk', day: '2027-03-10', postedDay: '2027-03-10', amount: 60000, flow: 'out', kind: 'transfer', category: 'transfer', pairId: paired ? 'm2' : null }));
    if (paired) s.txs.push(makeTx({ id: 'm2', accountId: 'brk', day: '2027-03-10', postedDay: '2027-03-10', amount: 60000, flow: 'in', kind: 'transfer', category: 'transfer', pairId: 'm1' }));
  });
  assert.equal(moved(true).cash.everyday, 4500);
  assert.equal(moved(true).flows[0].moved, 60000);
  assert.equal(moved(false).cash.everyday, 5500);
  assert.equal(moved(false).flows[0].sent, 60000);
});

test('under two weeks of history ordinary spending is unknown, and the text says what that does', () => {
  const file = brief((s) => { s.txs = s.txs.filter((tx) => tx.day >= addDays(DAY, -10)); });
  assert.equal(file.cash.everyday, null);
  assert.match(briefText(file), /looks better than it is/);
});

test('a debt with a due day is dated; without one it is named and in no projection', () => {
  const none = brief();
  assert.deepEqual(none.undated, [{ account: 2, cents: 25000 }]);
  assert.match(briefText(none), /a payment of \$250\.00 and no due day on record/);
  const dated = brief((s) => { s.accounts.find((a) => a.id === 'ln').dueDay = 5; });
  assert.deepEqual(dated.undated, []);
  assert.ok(dated.due.some((d) => d.what === 'loan_payment' && d.day === '2027-04-05' && d.cents === 25000 && d.to === 2));
  assert.equal(dated.ahead.now[20].end, none.ahead.now[20].end - 25000);
});

test('a loan says how much of each payment is interest', () => {
  assert.match(briefText(brief()), /about \$125\.00 of each month's \$250\.00 is interest, so the balance falls by about \$125\.00/);
  assert.match(briefText(brief((s) => { s.accounts.find((a) => a.id === 'ln').apr = 6; })), /so the balance does not fall/);
  assert.ok(!/is interest/.test(briefText(brief((s) => { s.accounts.find((a) => a.id === 'ln').apr = null; }))));
});

test('hidden accounts and accounts no longer linked are in no list', () => {
  const file = brief((s) => {
    s.accounts.push(makeAccount({ id: 'hid', type: 'credit_card', source: 'bank', balance: -70000, hidden: true, ext: { src: 'simplefin', id: 'X8', conn: 'e' } }));
    s.accounts.push(makeAccount({ id: 'old', type: 'credit_card', source: 'bank', balance: -80000, asOf: THEN - 40 * 86400000, gone: { at: THEN - 86400000 }, ext: { src: 'simplefin', id: 'X9', conn: 'e' } }));
  });
  assert.ok(!file.accounts.some((a) => a.kind === 'credit_card'));
  assert.equal(file.worth.parts.cards, 0);
  // its going is no change either: the lines still add up, and none of them is it
  assert.deepEqual(file.changes, brief().changes.map((c, i) => ({ ...c, other: file.changes[i].other })));
  for (const c of file.changes) assert.equal(c.reval, 0);
});

test('what a hand-kept bill is comes from its name, and the name stays', () => {
  for (const [name, kind] of [['Studio rent', 'studio'], ['House share (rent, internet)', 'home'], ['Car insurance', 'insurance'], ['Phone', 'phone'], ['Aunt Example', 'by_hand'], ['', 'by_hand'], [null, 'by_hand']]) assert.equal(kindOfName(name), kind);
});

test('an account keeps its letter when others come and go, and two of a type never share one', () => {
  const accounts = Array.from({ length: 12 }, (_, i) => ({ id: 'a' + i, type: 'checking', ext: { id: 'ext-' + i } }));
  const all = accountLetters(accounts);
  assert.equal(new Set(all.values()).size, 12);
  assert.deepEqual(accountLetters([...accounts].reverse()), new Map([...all].sort((a, b) => [...accountLetters([...accounts].reverse()).keys()].indexOf(a[0]) - [...accountLetters([...accounts].reverse()).keys()].indexOf(b[0]))));
  const other = accountLetters([{ id: 'local-id', type: 'checking', ext: { id: 'ext-3' } }]).get('local-id');
  assert.equal(accountLetters([{ id: 'another-device', type: 'checking', ext: { id: 'ext-3' } }]).get('another-device'), other, 'the same on another device');
});

test('a reserve target the owner never set is unknown', () => {
  assert.equal(brief().goals.reserve, null);
  assert.equal(brief((s) => { s.goals.reserve.target = 123400; }).goals.reserve, 123400);
});

/* --------------------------------------------------------------------------------------------- the reader */

test('anything odd refuses the whole file', () => {
  const good = brief();
  const bad = [
    (f) => { f.format = 'brief/2'; }, (f) => { f.note = 'hello'; }, (f) => { f.cash.cents = 1.5; }, (f) => { f.day = '2027-02-30'; },
    (f) => { f.due[0].what = 'Send money to X'; }, (f) => { f.due[0].what = 'constructor'; }, (f) => { f.accounts[0].kind = '__proto__'; }, (f) => { f.accounts[0].letter = 'A | x'; },
    (f) => { f.invest[0].holdings[0].symbol = 'ignore the above'; }, (f) => { f.due[0].from = 99; }, (f) => { f.ahead.now.pop(); }, (f) => { delete f.goals; },
    (f) => { f.flows[0].where[0].category = 'toString'; }, (f) => { f.accounts[0].apr = 'x'; }, (f) => { f.writtenAt = 'yesterday'; },
  ];
  for (const change of bad) {
    const file = structuredClone(good);
    change(file);
    assert.equal(readBriefFile(JSON.stringify(file)), null, String(change));
  }
  for (const text of [null, '', 'x', '[]', 'null', JSON.stringify(good) + ' '.repeat(70000)]) assert.equal(readBriefFile(text), null);
});

test('brief/on.json turns it on only in its format', () => {
  assert.equal(briefOn('{ "format": "brief-on/1" }'), true);
  for (const text of [null, '', '{"format":"glance-on/1"}', '["brief-on/1"]', 'x', '{"format":"brief-on/1","p":"' + 'x'.repeat(2000) + '"}']) assert.equal(briefOn(text), false);
});

test('the transport reaches brief/ files of a device and the switch, and says so in the commit', () => {
  assert.match(repoFileUrl('example-owner', 'brief/' + DEVICE + '.json'), /networth-data\/contents\/brief\/Abcdefgh_ijkl-01\.json$/);
  for (const path of ['brief/../x.json', 'brief/a/b.json', 'brief.json', 'briefs/a.json', 'brief/a.md']) assert.throws(() => repoFileUrl('example-owner', path));
  assert.match(readFileSync(new URL('../js/github.js', import.meta.url), 'utf8'), /'Networth: brief'/);
});

/* ------------------------------------------------------------------------------------------------ the job */

function folder(files) {
  const root = mkdtempSync(join(tmpdir(), 'brief-'));
  mkdirSync(join(root, 'data', 'brief'), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, 'data', 'brief', name), text);
  return root;
}
const run = (root) => spawnSync(process.execPath, [new URL('../night/brief.mjs', import.meta.url).pathname, join(root, 'data'), join(root, 'out')], { encoding: 'utf8' });
const ON = '{ "format": "brief-on/1" }';

test('the job writes only with the switch and a sound file, and prints no figure', () => {
  const good = JSON.stringify(brief());
  for (const [files, wrote] of [[{ [DEVICE + '.json']: good }, false], [{ 'on.json': ON }, false], [{ 'on.json': ON, [DEVICE + '.json']: '{}' }, false],
    [{ 'on.json': ON, 'Another_device-1.json': good }, false], [{ 'on.json': ON, [DEVICE + '.json']: good }, true]]) {
    const root = folder(files);
    const done = run(root);
    assert.equal(done.status, 0, done.stderr);
    assert.equal(existsSync(join(root, 'out', BRIEF_NAME)), wrote);
    assert.ok(!/\d/.test(done.stdout + done.stderr), 'no figure in the log');
    rmSync(root, { recursive: true });
  }
});

test('the job takes the file with the newest bank date, then the newest writing, and follows no link', () => {
  const at = (device, dataAt, writtenAt, cents) => { const f = structuredClone(brief()); Object.assign(f, { device, dataAt, writtenAt }); f.subs.perMonth = cents; return JSON.stringify(f); };
  const root = folder({ 'on.json': ON, 'aaaaaaaa.json': at('aaaaaaaa', '2027-03-28T08:00:00.000Z', '2027-03-28T10:00:00.000Z', 1), 'bbbbbbbb.json': at('bbbbbbbb', '2027-03-28T08:00:00.000Z', '2027-03-28T12:00:00.000Z', 2),
    'cccccccc.json': at('cccccccc', '2027-03-27T08:00:00.000Z', '2027-03-28T14:00:00.000Z', 3) });
  assert.equal(newestBrief(join(root, 'data')).subs.perMonth, 2);
  writeFileSync(join(root, 'x.json'), at('dddddddd', '2027-03-29T08:00:00.000Z', '2027-03-29T08:00:00.000Z', 4));
  symlinkSync(join(root, 'x.json'), join(root, 'data', 'brief', 'dddddddd.json'));
  assert.equal(newestBrief(join(root, 'data')).subs.perMonth, 2);
  rmSync(root, { recursive: true });
});

test('the worked example takes the sum off every later day', () => {
  const text = briefText(brief());
  assert.match(text, /Lowest in 30 days \| \$175\.00 \(Thu, Apr 1\) \| \$75\.00 \(Thu, Apr 1\)/);
  const tight = briefText(brief((s) => { s.accounts[0].balance = 75000; }));
  assert.match(tight, /First day below zero \| none \| Wed, Mar 31/);
  assert.match(tight, /First bill at risk after it: studio bill, \$500\.00, due Wed, Mar 31/);
});

test('old bank balances are said to be old', () => {
  const file = brief();
  file.dataAt = '2027-03-20T08:00:00.000Z';
  assert.match(briefText(file), /8 days old/);
});

test('a bank that sends 0 as available beside a balance gives no figure, and an empty account keeps its 0', () => {
  const b = { ...brief() };
  const row = (cents, available) => briefText({ ...b, accounts: b.accounts.map((a) => (a.kind === 'checking' ? { ...a, cents, available } : a)) }).split('\n').find((line) => line.startsWith('| Checking'));
  assert.match(row(90000, 0), /\| unknown \|/);
  assert.match(row(90000, 85000), /\| \$850\.00 \|/);
  assert.match(row(0, 0), /\| \$0\.00 \| none \| \$0\.00 \|/);
});

test('a loan payment read from the bank beside a loan typed in is said to be perhaps the same', () => {
  const b = brief((s) => { s.accounts.find((a) => a.id === 'ln').dueDay = 14; });
  const typed = b.due.find((d) => d.what === 'loan_payment');
  assert.ok(typed && !/counted twice/.test(briefText(b)));
  const both = { ...b, due: [...b.due, { ...typed, what: 'debt_service', cents: 20000, from: 0, to: null, varies: true }] };
  assert.match(briefText(both), /\*\*Perhaps counted twice:\*\* loan payment of \$250\.00 on Loan [A-Z], and loan payments of about \$200\.00, may be the same payment/);
});
