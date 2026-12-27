/**
 * What the owner typed in because no bank can see it, on every device (js/model/things.js): the section of the shared
 * file, its merge, and scenes with two and three devices and one repository. Every name and figure here is invented, the
 * repository is in memory, and no request leaves this process.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { checkDoc, defaultState, makeAccount, makeRecurring, makeTx } from '../js/model/schema.js';
import { makeLedger } from '../js/model/ledger.js';
import { addByHand, restampByHand } from '../js/model/byhand.js';
import { exportShared, fileText, guardShared, mergeShared, readSharedFile, roundShared, sameShared } from '../js/model/share.js';
import {
  THINGS_CAPS, answerAside, asideThings, boundThings, dropAccount, exportThings, lookalikes, mergeThings, noteThings, readThings, restampThings, seedThings,
} from '../js/model/things.js';
import { countCash } from '../js/model/income.js';

const HOUR = 3600000;
const DAY = 24 * HOUR;
const NOW = new Date(2026, 10, 10, 12).getTime();
const TODAY = '2026-11-10';

/* ------------------------------------------------------------------ fixtures */

function bank() {
  return makeAccount({ id: 'acc_checking', type: 'checking', name: 'Everyday Checking', balance: 412300, source: 'bank', basis: 'bank', asOf: NOW - HOUR,
    ext: { src: 'simplefin', id: 'x1', conn: 'c1' }, institution: 'Northlight Bank' });
}

function amp(extra = {}) {
  return makeAccount({ id: 'acc_amp', type: 'equipment', name: 'Tube amplifier', balance: 240000, asOf: NOW - 2 * HOUR, basis: 'estimate', quickSale: 0.625, qty: 2,
    history: [{ day: '2026-09-01', balance: 100000, note: 'First one' }, { day: TODAY, balance: 240000, note: 'Seen in a shop window', qty: 2 }], ...extra });
}

function loan(extra = {}) {
  return makeAccount({ id: 'acc_loan', type: 'loan', name: 'Workshop loan', institution: 'Harbour Credit', balance: -1500000, asOf: NOW - 3 * HOUR, basis: 'statement',
    apr: 6.5, dueDay: 12, loan: { payment: 30000, assumeScheduled: false }, history: [{ day: '2026-10-20', balance: -1530000, note: '' }, { day: TODAY, balance: -1500000, note: 'October statement' }], ...extra });
}

function repository() {
  let text = null;
  let sha = 0;
  const repo = {
    reads: 0, writes: 0, before: null,
    get text() { return text; },
    set text(next) { text = next; sha += 1; },
    transport: {
      read: async () => { repo.reads += 1; return { text, sha: String(sha) }; },
      write: async (next, from) => {
        if (repo.before) { const run = repo.before; repo.before = null; await run(); }
        if (from !== String(sha)) throw Object.assign(new Error('conflict'), { code: 'conflict' });
        repo.writes += 1; text = next; sha += 1;
        return { sha: String(sha) };
      },
    },
  };
  return repo;
}

/** A device as the app runs one: the store's update hook, its Undo and its rounds. `ahead`: how far its clock is off. */
function device(repo, accounts = [], ahead = 0) {
  const d = { state: defaultState(NOW), kept: [] };
  d.state.accounts = [bank(), ...accounts];
  seedThings(d.state);
  d.change = (now, fn) => { d.kept.push(JSON.stringify(d.state)); fn(d.state); noteThings(d.state, now + ahead); };
  d.undo = (now) => {
    const before = d.state;
    d.state = JSON.parse(d.kept.pop());
    restampByHand(before, d.state, now + ahead);
    restampThings(before, d.state);
    noteThings(d.state, now + ahead);
  };
  const store = {
    state: () => d.state,
    update: (now, past) => {
      d.kept = d.kept.map((json) => { const copy = JSON.parse(json); past(copy); return JSON.stringify(copy); });
      now(d.state);
      noteThings(d.state, d.clock);
    },
  };
  d.round = async (now) => {
    d.clock = now + ahead;
    const res = await roundShared(store, repo.transport, () => d.clock);
    assert.equal(checkDoc(d.state), null, 'the record is one the app will load again');
    assert.equal(noteThings(d.state, d.clock), false, 'nothing is left to note after a round');
    return res;
  };
  d.get = (id) => d.state.accounts.find((a) => a.id === id);
  d.names = () => d.state.accounts.filter((a) => a.source === 'manual' && !a.hidden).map((a) => a.name).sort();
  d.worth = () => makeLedger(d.state, NOW).position().bank;
  return d;
}

function figure(account, day, balance, now, more = {}) {
  account.history = account.history.filter((h) => h.day !== day).concat({ day, balance, note: '', ...more }).sort((a, b) => (a.day < b.day ? -1 : 1));
  account.balance = account.history[account.history.length - 1].balance;
  account.asOf = now;
}

const typed = (state) => state.accounts.filter((a) => a.source === 'manual').map((a) => ({ ...a })).sort((a, b) => (a.id < b.id ? -1 : 1));

async function settle(devices, now) {
  for (let turn = 0; turn < 2; turn++) for (const d of devices) await d.round(now + turn);
}

function agree(devices) {
  for (const d of devices.slice(1)) assert.deepEqual(typed(d.state), typed(devices[0].state), 'the same entries on every device');
}

/* ------------------------------------------------------------------ the first sync */

test('the first sync: a device with entries and an empty one end with all of them, whichever shares first', async () => {
  for (const emptyFirst of [false, true]) {
    const repo = repository();
    const mac = device(repo, [amp(), loan()]);
    const phone = device(repo);
    const was = typed(mac.state);
    if (emptyFirst) await phone.round(NOW);
    await mac.round(NOW + 1);
    assert.deepEqual(typed(mac.state), was, 'the entries on the first device are untouched');
    const res = await phone.round(NOW + 2);
    assert.equal(res.things, 2);
    assert.deepEqual(typed(phone.state), was, 'every field, figure, count, term and note arrives');
    await mac.round(NOW + 3);
    assert.deepEqual(typed(mac.state), was, 'an empty device was never a removal');
    assert.equal(phone.worth(), mac.worth());
    const writes = repo.writes;
    await settle([mac, phone], NOW + 4);
    assert.equal(repo.writes, writes, 'nothing more is written once they agree');
  }
});

test('the first sync: a device erased, or whose record was lost, takes everything back and removes nothing', async () => {
  const repo = repository();
  const mac = device(repo, [amp(), loan()]);
  await mac.round(NOW);
  const fresh = device(repo);
  await fresh.round(NOW + 1);
  await mac.round(NOW + 2);
  agree([mac, fresh]);
  assert.deepEqual(mac.names(), ['Tube amplifier', 'Workshop loan']);
});

test('the first sync: of two copies of one entry (a saved copy restored elsewhere) the later figure wins, and a term beats none', async () => {
  const repo = repository();
  const mac = device(repo, [amp(), loan()]);
  const old = device(repo, [amp({ balance: 100000, qty: null, quickSale: 0.5, asOf: NOW - 9 * DAY, history: [{ day: '2026-09-01', balance: 100000, note: 'First one' }] }), loan({ apr: null })]);
  const was = typed(mac.state);
  await old.round(NOW);
  await settle([mac, old], NOW + 1);
  assert.deepEqual(typed(mac.state), was);
  agree([mac, old]);
});

/* ------------------------------------------------------------------ what travels */

test('nothing else goes in the file: no bank balance or account, no merchant, no typed stocks, no Cash in hand', () => {
  const state = defaultState(NOW);
  state.accounts = [bank(), amp({ history: [{ day: TODAY, balance: 240000, note: 'Counted from Sundry Merchant 88', qty: 2 }] }),
    makeAccount({ id: 'acc_list', type: 'investment', name: 'My stocks', balance: 777700, asOf: NOW, history: [{ day: TODAY, balance: 777700, note: '' }], stocks: { list: [{ ticker: 'ZZZQ' }] } })];
  countCash(state, 6100, NOW);
  seedThings(state);
  const text = fileText(exportShared(state, NOW));
  const { things } = JSON.parse(text);
  assert.deepEqual(Object.keys(things), ['acc_amp']);
  assert.equal(things.acc_amp.h[TODAY].v.note, 'Counted from a purchase');
  for (const secret of ['412300', 'Everyday Checking', 'Northlight', 'Sundry', 'ZZZQ', '777700', 'My stocks']) assert.ok(!text.includes(secret), secret + ' stays here');
  assert.ok(sameShared(readSharedFile(text), exportShared(state, NOW)), 'what is written reads back the same');
  // the device's own note keeps the merchant: the sheet that made it finds it by those words
  noteThings(state, NOW + 1);
  assert.equal(state.accounts[1].history[0].note, 'Counted from Sundry Merchant 88');
});

test('a debt is written as what is owed, never signed, and comes back owed', async () => {
  const repo = repository();
  const mac = device(repo, [loan()]);
  await mac.round(NOW);
  assert.equal(JSON.parse(repo.text).things.acc_loan.h[TODAY].v.a, 1500000);
  const phone = device(repo);
  await phone.round(NOW + 1);
  assert.equal(phone.get('acc_loan').balance, -1500000);
});

test('without a key nothing leaves, and what was typed meanwhile travels once there is one', async () => {
  const repo = repository();
  const mac = device(repo);
  mac.change(NOW, (s) => { s.accounts.push(amp()); });
  mac.change(NOW + 1, (s) => { s.accounts.push(loan()); });
  mac.change(NOW + 2, (s) => { dropAccount(s, 'acc_loan'); });
  assert.equal(repo.reads + repo.writes, 0);
  await mac.round(NOW + 3);
  const phone = device(repo);
  await phone.round(NOW + 4);
  assert.deepEqual(phone.names(), ['Tube amplifier']);
});

/* ------------------------------------------------------------------ changes on two devices */

test('an add, an edit and a removal on one device reach the others, in both directions', async () => {
  const repo = repository();
  const mac = device(repo, [amp()]);
  const phone = device(repo);
  const pad = device(repo);
  await settle([mac, phone, pad], NOW);
  phone.change(NOW + 10, (s) => { s.accounts.push(loan()); });
  pad.change(NOW + 11, (s) => { figure(s.accounts.find((a) => a.id === 'acc_amp'), '2026-11-11', 260000, NOW + 11, { qty: 2 }); });
  await settle([phone, pad, mac], NOW + 20);
  agree([mac, phone, pad]);
  assert.equal(mac.get('acc_amp').balance, 260000);
  mac.change(NOW + 30, (s) => { dropAccount(s, 'acc_amp'); });
  await settle([mac, phone, pad], NOW + 40);
  agree([mac, phone, pad]);
  assert.deepEqual(pad.names(), ['Workshop loan']);
});

test('two devices change one entry at once: different fields both stay; the later figure wins with its own count', async () => {
  const repo = repository();
  const mac = device(repo, [amp({ qty: null, history: [{ day: TODAY, balance: 120000, note: '' }], balance: 120000 })]);
  const phone = device(repo);
  await settle([mac, phone], NOW);
  mac.change(NOW + 10, (s) => { s.accounts.find((a) => a.id === 'acc_amp').name = 'Valve amplifier'; });
  phone.change(NOW + 20, (s) => { s.accounts.find((a) => a.id === 'acc_amp').quickSale = 0.4; });
  await settle([phone, mac], NOW + 30);
  agree([mac, phone]);
  assert.deepEqual([mac.get('acc_amp').name, mac.get('acc_amp').quickSale], ['Valve amplifier', 0.4]);
  // the count set to 2 here (the total doubles), a new figure for one typed there a moment later
  mac.change(NOW + 40, (s) => { const a = s.accounts.find((x) => x.id === 'acc_amp'); a.qty = 2; figure(a, TODAY, 240000, NOW + 40, { qty: 2 }); });
  phone.change(NOW + 50, (s) => { figure(s.accounts.find((x) => x.id === 'acc_amp'), TODAY, 130000, NOW + 50); });
  await settle([mac, phone], NOW + 60);
  agree([mac, phone]);
  assert.deepEqual([mac.get('acc_amp').balance, mac.get('acc_amp').qty], [130000, null], 'never one device’s count beside the other’s total');
});

test('two devices enter figures on different days: the record holds both, and the latest day is what it is worth', async () => {
  const repo = repository();
  const mac = device(repo, [loan()]);
  const phone = device(repo);
  await settle([mac, phone], NOW);
  mac.change(NOW + DAY, (s) => { figure(s.accounts.find((a) => a.id === 'acc_loan'), '2026-11-11', -1480000, NOW + DAY); });
  phone.change(NOW + 2 * DAY, (s) => { figure(s.accounts.find((a) => a.id === 'acc_loan'), '2026-11-12', -1470000, NOW + 2 * DAY); });
  await settle([phone, mac], NOW + 3 * DAY);
  agree([mac, phone]);
  assert.deepEqual(mac.get('acc_loan').history.map((h) => h.balance), [-1530000, -1500000, -1480000, -1470000]);
  assert.equal(mac.get('acc_loan').balance, -1470000);
});

test('a removal against an edit: the later one wins, and an edit after the removal brings the entry back whole', async () => {
  for (const editLast of [true, false]) {
    const repo = repository();
    const mac = device(repo, [amp()]);
    const phone = device(repo);
    await settle([mac, phone], NOW);
    mac.change(NOW + (editLast ? 10 : 20), (s) => { dropAccount(s, 'acc_amp'); });
    phone.change(NOW + (editLast ? 20 : 10), (s) => { s.accounts.find((a) => a.id === 'acc_amp').name = 'Amplifier, repaired'; });
    await settle([mac, phone], NOW + 30);
    agree([mac, phone]);
    assert.deepEqual(mac.names(), editLast ? ['Amplifier, repaired'] : []);
    if (editLast) assert.deepEqual([mac.get('acc_amp').history.length, mac.get('acc_amp').qty], [2, 2]);
  }
});

test('an asset turned into a debt while another device enters a figure: the figure keeps its size and is owed', async () => {
  const repo = repository();
  const mac = device(repo, [makeAccount({ id: 'acc_x', type: 'other_asset', name: 'Deposit', balance: 50000, asOf: NOW, history: [{ day: TODAY, balance: 50000, note: '' }] })]);
  const phone = device(repo);
  await settle([mac, phone], NOW);
  mac.change(NOW + 10, (s) => { const a = s.accounts.find((x) => x.id === 'acc_x'); a.type = 'other_debt'; a.balance = -50000; a.history[0].balance = -50000; });
  phone.change(NOW + DAY, (s) => { figure(s.accounts.find((x) => x.id === 'acc_x'), '2026-11-11', 45000, NOW + DAY); });
  await settle([mac, phone], NOW + 2 * DAY);
  agree([mac, phone]);
  assert.deepEqual(phone.get('acc_x').history.map((h) => h.balance), [-50000, -45000]);
  assert.equal(phone.get('acc_x').balance, -45000);
});

test('a clock that is off: a change made after seeing another device’s wins, whichever clock is ahead', async () => {
  for (const ahead of [400 * DAY, -400 * DAY]) {
    const repo = repository();
    const mac = device(repo, [amp()], ahead);
    const phone = device(repo);
    await settle([mac, phone], NOW);
    mac.change(NOW + 10, (s) => { s.accounts.find((a) => a.id === 'acc_amp').name = 'From the odd clock'; });
    await settle([mac, phone], NOW + 20);
    assert.equal(phone.get('acc_amp').name, 'From the odd clock');
    phone.change(NOW + 30, (s) => { s.accounts.find((a) => a.id === 'acc_amp').name = 'From the right clock'; });
    await settle([phone, mac], NOW + 40);
    assert.equal(mac.get('acc_amp').name, 'From the right clock');
    mac.change(NOW + 50, (s) => { dropAccount(s, 'acc_amp'); });
    await settle([mac, phone], NOW + 60);
    assert.deepEqual(phone.names(), []);
  }
});

test('another device writes between the read and the write: the round starts again and loses neither', async () => {
  const repo = repository();
  const mac = device(repo, [amp()]);
  const phone = device(repo, [loan()]);
  repo.before = () => phone.round(NOW + 1);
  await mac.round(NOW);
  await phone.round(NOW + 2);
  agree([mac, phone]);
  assert.deepEqual(mac.names(), ['Tube amplifier', 'Workshop loan']);
});

/* ------------------------------------------------------------------ Undo */

test('Undo of an add, an edit and a removal, after each was shared, reaches the other devices', async () => {
  const repo = repository();
  const mac = device(repo, [amp()]);
  const phone = device(repo);
  await settle([mac, phone], NOW);
  const was = typed(mac.state);
  const acts = [
    (s) => { s.accounts.push(loan()); },
    (s) => { const a = s.accounts.find((x) => x.id === 'acc_amp'); a.name = 'Other'; a.qty = 3; figure(a, TODAY, 360000, NOW + 5, { qty: 3 }); },
    (s) => { dropAccount(s, 'acc_amp'); },
  ];
  let t = NOW + 10;
  for (const act of acts) {
    mac.change(t, act);
    await settle([mac, phone], t + 10);
    agree([mac, phone]);
    assert.notDeepEqual(typed(phone.state), was);
    mac.undo(t + 20);
    await settle([mac, phone], t + 30);
    agree([mac, phone]);
    assert.deepEqual(typed(phone.state), was, 'as it stood before');
    t += 100;
  }
});

test('Undo takes back the owner’s own change only, never what another device sent meanwhile', async () => {
  const repo = repository();
  const mac = device(repo, [amp()]);
  const phone = device(repo);
  await settle([mac, phone], NOW);
  mac.change(NOW + 10, (s) => { s.accounts.find((a) => a.id === 'acc_amp').name = 'Mine'; });
  phone.change(NOW + 11, (s) => { s.accounts.push(loan()); s.accounts.find((a) => a.id === 'acc_amp').quickSale = 0.3; });
  await settle([phone, mac], NOW + 20);
  mac.undo(NOW + 30);
  await settle([mac, phone], NOW + 40);
  agree([mac, phone]);
  assert.deepEqual([mac.get('acc_amp').name, mac.get('acc_amp').quickSale], ['Tube amplifier', 0.3]);
  assert.deepEqual(mac.names(), ['Tube amplifier', 'Workshop loan']);
});

/* ------------------------------------------------------------------ one thing typed on two devices */

const twin = (extra = {}) => amp({ id: 'acc_twin', name: 'tube  Amplifier', balance: 110000, qty: null, quickSale: 0.5, history: [{ day: TODAY, balance: 110000, note: '' }], ...extra });

test('the same thing typed on two devices is counted once until the owner says, on every device', async () => {
  const repo = repository();
  const mac = device(repo, [amp()]);
  const phone = device(repo, [twin()]);
  const pad = device(repo);
  await mac.round(NOW);
  await phone.round(NOW + 1);
  await settle([mac, phone, pad], NOW + 2);
  agree([mac, phone, pad]);
  for (const d of [mac, phone, pad]) {
    const [pair] = asideThings(d.state);
    assert.deepEqual([pair.own.id, pair.other.id, pair.own.hidden], ['acc_twin', 'acc_amp', true]);
    assert.equal(d.worth(), 412300 + 240000, 'only the first counts');
  }
  // two things: both count, everywhere, and it is not asked again
  pad.change(NOW + 10, (s) => { assert.ok(answerAside(s, 'acc_twin', null)); });
  await settle([pad, mac, phone], NOW + 20);
  agree([mac, phone, pad]);
  assert.equal(asideThings(mac.state).length, 0);
  assert.equal(mac.worth(), 412300 + 240000 + 110000);
  // and an Undo asks again
  pad.undo(NOW + 30);
  await settle([pad, mac, phone], NOW + 40);
  agree([mac, phone, pad]);
  assert.equal(asideThings(phone.state).length, 1);
});

test('one thing: the figure the owner keeps stays, the other goes, and a bill that paid it follows', async () => {
  for (const keep of ['acc_loan', 'acc_loan2']) {
    const repo = repository();
    const mac = device(repo, [loan()]);
    const phone = device(repo, [loan({ id: 'acc_loan2', balance: -1490000, history: [{ day: TODAY, balance: -1490000, note: '' }] })]);
    await mac.round(NOW);
    await phone.round(NOW + 1);
    await mac.round(NOW + 2);
    phone.change(NOW + 5, (s) => {
      s.recurring.push(makeRecurring({ id: 'rec_1', name: 'Harbour Credit', amount: 30000, anchor: TODAY, toAccountId: keep === 'acc_loan' ? 'acc_loan2' : 'acc_loan', locks: ['toAccountId'] }));
      answerAside(s, 'acc_loan2', keep);
    });
    assert.equal(phone.state.recurring[0].toAccountId, keep);
    await settle([phone, mac], NOW + 10);
    agree([mac, phone]);
    assert.deepEqual(mac.state.accounts.filter((a) => a.source === 'manual').map((a) => [a.id, a.hidden, a.same]), [[keep, false, null]]);
  }
});

test('what is never asked: two of a kind typed on one device, other names, another side, and what already travelled', () => {
  const section = (...accounts) => { const s = defaultState(NOW); s.accounts = accounts; return exportThings(s); };
  assert.deepEqual(lookalikes({}, section(amp(), twin())), []);
  assert.deepEqual(lookalikes(section(amp()), section(amp(), twin())), [], 'one of them is the other device’s already');
  assert.deepEqual(lookalikes(section(amp()), section(loan({ name: 'Tube amplifier' }))), []);
  assert.deepEqual(lookalikes(section(amp()), section(twin({ name: 'Ribbon microphone' }))), []);
  assert.deepEqual(lookalikes(section(amp(), amp({ id: 'acc_amp2' })), section(twin())), [{ mine: 'acc_amp', theirs: 'acc_twin' }], 'each arrival is asked about once');
  assert.deepEqual(lookalikes(section(amp({ name: '' })), section(twin({ name: 'Amp', balance: 240000, history: [{ day: TODAY, balance: 240000, note: '' }] }))), [{ mine: 'acc_amp', theirs: 'acc_twin' }],
    'an unnamed one of the same kind and figure');
});

test('one set aside counts again when the other is removed', async () => {
  const repo = repository();
  const mac = device(repo, [amp()]);
  const phone = device(repo, [twin()]);
  await mac.round(NOW);
  await phone.round(NOW + 1);
  mac.change(NOW + 5, (s) => { dropAccount(s, 'acc_amp'); });
  await settle([mac, phone], NOW + 10);
  agree([mac, phone]);
  assert.deepEqual(mac.names(), ['tube  Amplifier']);
});

/* ------------------------------------------------------------------ loans and the bank's rows */

test('a loan that arrives is tied to this device’s own bank rows, and its removal unties them', async () => {
  const pays = (s) => {
    for (const [i, month] of ['07', '08', '09', '10'].entries()) {
      s.txs.push(makeTx({ id: 'tx_p' + i, accountId: 'acc_checking', day: '2026-' + month + '-12', postedDay: '2026-' + month + '-12', amount: 30000, flow: 'out', kind: 'spend',
        raw: 'Harbour Credit', merchant: 'Harbour Credit', mkey: 'harbour credit', category: 'debt_service', klass: 'book', locks: ['category', 'klass'] }));
    }
  };
  const repo = repository();
  const mac = device(repo, [loan()]);
  const phone = device(repo);
  pays(phone.state);
  await mac.round(NOW);
  await phone.round(NOW + 1);
  const bill = phone.state.recurring.find((r) => r.mkey === 'harbour credit');
  assert.ok(bill, 'the bill is found');
  assert.equal(bill.toAccountId, 'acc_loan');
  mac.change(NOW + 5, (s) => { dropAccount(s, 'acc_loan'); });
  await settle([mac, phone], NOW + 10);
  assert.equal(phone.state.recurring.find((r) => r.mkey === 'harbour credit').toAccountId, null);
});

/* ------------------------------------------------------------------ the file */

test('readThings: what is not sane is refused; a later version’s field and kind are carried and never applied', async () => {
  const good = exportThings((() => { const s = defaultState(NOW); s.accounts = [amp()]; return s; })());
  assert.deepEqual(readThings(JSON.parse(JSON.stringify(good))), good);
  const bad = (fn) => { const x = JSON.parse(JSON.stringify(good)); fn(x.acc_amp, x); return readThings(x); };
  for (const fn of [
    (e) => { e.extra = 1; }, (e) => { e.f.name.v = 7; }, (e) => { e.f.name.v = 'x'.repeat(61); }, (e) => { e.f.quick.v = 2; }, (e) => { e.f.qty.v = 1; }, (e) => { e.f.apr.v = -1; },
    (e) => { e.f.due.v = 32; }, (e) => { e.f.loan.v = { payment: 1.5, assumeScheduled: true }; }, (e) => { e.f.name.at = -1; }, (e) => { e.f.name.at = 1e15; },
    (e) => { e.h[TODAY].v.a = 1.5; }, (e) => { e.h[TODAY].v.a = 1e15; }, (e) => { e.h['2026-13-01'] = e.h[TODAY]; }, (e) => { e.h[TODAY].v.note = 'a\u0000b'; },
    (e) => { e.gone = { v: 1, at: 1 }; }, (e) => { e.f.photo = { v: { big: 1 }, at: 1 }; }, (e, x) => { x['bad id'] = e; }, (e) => { e.f = []; },
  ]) assert.equal(bad(fn), null, String(fn));
  assert.equal(readThings(JSON.parse('{"__proto__":{"f":{},"h":{}}}')), null);

  const repo = repository();
  const later = JSON.parse(JSON.stringify(good));
  later.acc_amp.f.colour = { v: 'red', at: 5 };
  later.acc_new = { f: { type: { v: 'crypto_wallet', at: 5 }, name: { v: 'Later', at: 5 } }, h: { [TODAY]: { v: { a: 5 }, at: 5 } } };
  repo.text = JSON.stringify({ v: 1, app: 'networth', savedAt: 0, byHand: {}, things: later });
  const phone = device(repo);
  await phone.round(NOW);
  assert.deepEqual(phone.names(), ['Tube amplifier']);
  phone.change(NOW + 5, (s) => { s.accounts.find((a) => a.id === 'acc_amp').name = 'Renamed'; });
  await phone.round(NOW + 6);
  const { things } = JSON.parse(repo.text);
  assert.deepEqual([things.acc_amp.f.colour.v, things.acc_new.f.type.v, things.acc_amp.f.name.v], ['red', 'crypto_wallet', 'Renamed']);
});

test('a file that cannot be read is left as it is, and so is the device', async () => {
  const repo = repository();
  repo.text = JSON.stringify({ v: 1, app: 'networth', savedAt: 0, byHand: {}, things: { acc_amp: { f: 'broken' } } });
  const text = repo.text;
  const mac = device(repo, [amp()]);
  const was = typed(mac.state);
  await assert.rejects(mac.round(NOW), { code: 'file' });
  assert.equal(repo.text, text);
  assert.deepEqual(typed(mac.state), was);
});

test('the bounds: removals leave after 400 days unless a device still has to hear of them, and the caps hold', async () => {
  const entry = (at, gone) => ({ f: { type: { v: 'equipment', at } }, h: { [TODAY]: { v: { a: 1 }, at } }, ...(gone ? { gone: { v: true, at: gone } } : {}) });
  const old = NOW - 401 * DAY;
  const section = { a: entry(5), b: entry(old - 5, old), c: entry(NOW - 9, NOW - 5) };
  assert.deepEqual(Object.keys(boundThings(section, NOW)), ['a', 'c']);
  assert.deepEqual(Object.keys(boundThings(section, NOW, { b: entry(old - 5) })), ['a', 'b', 'c']);
  const many = Object.fromEntries(Array.from({ length: THINGS_CAPS.live + 20 }, (_, i) => ['e' + i, entry(1000 + i)]));
  const kept = boundThings(many, NOW);
  assert.equal(Object.keys(kept).length, THINGS_CAPS.live);
  assert.ok(!kept.e0 && kept['e' + (THINGS_CAPS.live + 19)], 'the ones changed last');
  assert.ok(readThings(kept));

  // over the mark, a removal's figures go before the file is refused
  const file = { v: 1, app: 'networth', savedAt: 0, byHand: {}, things: { a: entry(5), c: entry(5, 9) } };
  const slim = guardShared(file, fileText(file).length - 10);
  assert.deepEqual(slim.things, { a: entry(5), c: { f: {}, h: {}, gone: { v: true, at: 9 } } });
  assert.ok(readSharedFile(fileText(slim)));
});

test('a hundred entries, each with two years of monthly figures, stay far inside what a file may hold', () => {
  const state = defaultState(NOW);
  for (let i = 0; i < 100; i++) {
    const history = Array.from({ length: 24 }, (_, m) => ({ day: new Date(Date.UTC(2025, m, 3)).toISOString().slice(0, 10), balance: 100000 + i * 100 + m, note: 'Where the price was seen, month ' + m }));
    state.accounts.push(amp({ id: 'acc_n' + i, name: 'Thing ' + i, history, balance: history[23].balance }));
  }
  const text = fileText(exportShared(state, NOW));
  assert.ok(text.length < 450000, text.length + ' characters');
  assert.ok(readSharedFile(text));
});

/* ------------------------------------------------------------------ the merge, and many random days */

/** A small generator with a seed, so a failure can be played again. */
function random(seed) {
  let x = seed >>> 0;
  return (n) => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return Math.floor((x / 4294967296) * n); };
}

test('the merge: either side first, twice, and any grouping of three give the same', () => {
  const rnd = random(7);
  const cell = (values) => ({ v: values[rnd(values.length)], at: rnd(4) });
  const make = () => {
    const out = {};
    for (const id of ['a', 'b']) {
      if (rnd(4) === 0) continue;
      const e = { f: {}, h: {} };
      if (rnd(3)) e.f.type = cell(['equipment', 'loan']);
      if (rnd(3)) e.f.name = cell(['', 'One', 'Two']);
      if (rnd(3)) e.f.apr = cell([null, 5, 6]);
      for (const day of ['2026-11-01', '2026-11-02']) if (rnd(3)) e.h[day] = rnd(4) ? { v: { a: rnd(3) }, at: rnd(4) } : { deleted: true, at: rnd(4) };
      if (rnd(3) === 0) e.gone = { v: !!rnd(2), at: rnd(4) };
      out[id] = e;
    }
    return out;
  };
  for (let i = 0; i < 3000; i++) {
    const [a, b, c] = [make(), make(), make()];
    const ab = mergeThings(a, b);
    assert.deepEqual(ab, mergeThings(b, a));
    assert.deepEqual(mergeThings(ab, b), ab);
    assert.deepEqual(mergeThings(ab, c), mergeThings(a, mergeThings(b, c)));
    const file = (things) => ({ v: 1, app: 'networth', savedAt: 0, byHand: {}, things });
    if (Object.keys(ab).length) assert.ok(sameShared(mergeShared(file(a), file(b)), file(ab)));
  }
});

test('many random days on three devices, one with a clock that is off: they always end the same, and quiet', async () => {
  for (let seed = 1; seed <= 60; seed++) {
    const rnd = random(seed);
    const repo = repository();
    const devices = [device(repo, [amp(), loan()]), device(repo), device(repo, [], (rnd(3) - 1) * 50 * DAY)];
    let t = NOW;
    for (let step = 0; step < 40; step++) {
      t += 1 + rnd(3 * HOUR);
      const d = devices[rnd(3)];
      const list = d.state.accounts.filter((a) => a.source === 'manual');
      const one = list.length ? list[rnd(list.length)].id : null;
      const act = rnd(9);
      const pick = (s) => s.accounts.find((a) => a.id === one);
      if (act === 0) d.change(t, (s) => { s.accounts.push(amp({ id: 'acc_' + seed + '_' + step, name: ['Lamp', 'Desk', 'Chair'][rnd(3)], qty: null, history: [], balance: 0 })); figure(s.accounts[s.accounts.length - 1], TODAY, 1000 * (1 + rnd(3)), t); });
      else if (act === 1 && one) d.change(t, (s) => { dropAccount(s, one); });
      else if (act === 2 && one) d.change(t, (s) => { const a = pick(s); figure(a, '2026-11-' + (10 + rnd(5)), (a.type === 'loan' ? -1 : 1) * 100 * rnd(5000), t); });
      else if (act === 3 && one) d.change(t, (s) => { pick(s).name = 'N' + rnd(4); });
      else if (act === 4 && d.kept.length) d.undo(t);
      else if (act === 5 && asideThings(d.state).length) d.change(t, (s) => { const { own, other } = asideThings(s)[0]; answerAside(s, own.id, [null, own.id, other.id][rnd(3)]); });
      else if (act === 6) d.change(t, (s) => { addByHand(s, { name: 'Rent ' + step, amount: 5000, dueDay: 5 }, TODAY, t); });
      else await d.round(t);
    }
    for (let i = 0; i < 3; i++) for (const d of devices) await d.round(t += 5);
    agree(devices);
    for (const d of devices) {
      for (const a of d.state.accounts) if (a.source === 'manual' && a.history.length) assert.ok(a.balance === a.history[a.history.length - 1].balance, 'seed ' + seed + ': the figure is the record’s latest');
      assert.equal(d.worth(), devices[0].worth());
    }
    const writes = repo.writes;
    for (const d of devices) await d.round(t += 5);
    assert.equal(repo.writes, writes, 'seed ' + seed + ': quiet');
  }
});
