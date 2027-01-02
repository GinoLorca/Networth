/**
 * An account that left the bank link stops counting on every device as soon as one has settled it (js/model/carried.js).
 * Every bank, name and figure is invented; the repository is an in-memory fake, and no request leaves this process.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { accountNotes } from '../js/model/assess.js';
import { CARRIED_CAP, applyCarried, arrivedCarried, boundCarried, carriedDiffers, exportCarried, mergeCarried, readCarried, restampCarried, setKeep } from '../js/model/carried.js';
import { accountKeys } from '../js/model/corrections.js';
import { addDays } from '../js/model/dates.js';
import { refresh } from '../js/model/detect.js';
import { makeLedger } from '../js/model/ledger.js';
import { mergeFeed } from '../js/model/merge.js';
import { checkDoc, defaultState, hasLeftFeed, isGone, migrate } from '../js/model/schema.js';
import { exportShared, fileText, mergeShared, readSharedFile, roundShared, sameShared } from '../js/model/share.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** Thursday 18 June 2026, 2:30 PM, local time. */
const NOW = new Date(2026, 5, 18, 14, 30).getTime();
/** A month later: when the device that was closed all the while is opened again. */
const OPENED = NOW + 30 * DAY;
const copy = (x) => JSON.parse(JSON.stringify(x));

const row = (extId, amount, day) => ({ extId, amount, posted: Date.UTC(2026, 5, day, 16) / 1000, at: null, pending: false, description: 'EXAMPLE CAFE', payee: '', memo: '', mcc: '5814' });
const entry = (extId, connId, institution, name, balance, asOf, txs = []) => ({ extId, connId, institution, name, currency: 'USD', balance, available: null, asOf, txs });
const checking = (at, txs) => entry('A1', 'C1', 'Example Bank', 'Everyday Checking', 100000, at, txs);
const card = (at, { id = 'B1', conn = 'C2', balance = -50000, txs = [] } = {}) => entry(id, conn, 'Other Bank', 'Rewards Card', balance, at, txs);

function read(state, at, accounts) {
  const feed = { src: 'simplefin', fetchedAt: at, fromMs: at - 30 * DAY, toMs: at, errors: [], accounts,
    listed: accounts.map((a) => a.extId), connections: [...new Set(accounts.map((a) => a.connId))], unread: false };
  mergeFeed(state, feed, at);
  refresh(state, at);
  state.sync.completed = true;
  state.sync.status = 'ok';
}

/** One file, in memory, answering as the private repository does. */
function repository() {
  const repo = { text: null, sha: 0, writes: 0 };
  repo.transport = {
    read: async () => ({ text: repo.text, sha: String(repo.sha) }),
    write: async (next, from) => {
      if (from !== String(repo.sha)) throw Object.assign(new Error('conflict'), { code: 'conflict' });
      repo.text = next; repo.sha += 1; repo.writes += 1;
      return { sha: String(repo.sha) };
    },
  };
  repo.section = () => (repo.text === null ? undefined : JSON.parse(repo.text).carried);
  return repo;
}

/** A device whose last reading, at NOW, carried checking and the card, with the store's Undo as js/store.js keeps it. */
function device(repo, { readAt = NOW } = {}) {
  const d = { state: defaultState(NOW - 60 * DAY), kept: [] };
  d.state.meta.origin = 'bank';
  d.state.settings.smoothing = false;
  read(d.state, readAt - DAY, [checking(readAt - DAY, [row('T1', -1200, 1)]), card(readAt - DAY, { txs: [row('U1', -900, 2)] })]);
  d.state.meta.matchStart = '2026-05-20';
  read(d.state, readAt, [checking(readAt), card(readAt)]);
  const store = {
    state: () => d.state,
    update: (change, past) => { d.kept = d.kept.map((json) => { const was = JSON.parse(json); past(was); return JSON.stringify(was); }); change(d.state); },
  };
  d.card = () => d.state.accounts.find((a) => a.name === 'Rewards Card');
  d.with = (at, more) => read(d.state, at, [checking(at), card(at, more)]);
  d.without = (at) => read(d.state, at, [checking(at)]);
  d.owner = (change) => { d.kept.push(JSON.stringify(d.state)); change(d.state); };
  d.keep = (on, at) => d.owner((s) => setKeep(s, s.accounts.find((a) => a.name === 'Rewards Card'), on, at));
  d.undo = (at) => { const before = d.state; d.state = JSON.parse(d.kept.pop()); restampCarried(before, d.state, at); };
  d.round = async (at) => {
    const res = await roundShared(store, repo.transport, () => at);
    assert.equal(checkDoc(d.state), null);
    return res;
  };
  d.worth = (at) => makeLedger(d.state, at).position().bank;
  d.notes = (at) => accountNotes(d.state, at).map((n) => n.key.split(':')[0]).filter((key) => key !== 'stale');
  return d;
}

/** A phone that goes on reading and settles that the card's bank was removed, and a Mac closed at NOW. */
async function scene() {
  const repo = repository();
  const phone = device(repo);
  const mac = device(repo);
  await phone.round(NOW + MIN);
  await mac.round(NOW + 2 * MIN);
  phone.without(NOW + HOUR);
  phone.without(NOW + 26 * HOUR);
  assert.equal(isGone(phone.card()), true, 'the phone settled it by its own two readings');
  return { repo, phone, mac };
}

/** Rounds on each device until none has anything to say: what every device then shows is final. */
async function settle(repo, devices, at) {
  for (let i = 0; i < 3; i++) for (const d of devices) await d.round(at + i);
  const { writes } = repo;
  for (const d of devices) assert.deepEqual([(await d.round(at + 9)).changed, repo.writes], [false, writes], 'nothing is written or changed once they agree');
}

/** Checking and a savings account, $6,000 in all: in savings, or moved to checking when that was closed. */
const savings = (at) => entry('S1', 'C3', 'Third Bank', 'Rainy Day Savings', 500000, at);
const apart = (at) => [checking(at), savings(at)];
const moved = (at) => [entry('A1', 'C1', 'Example Bank', 'Everyday Checking', 600000, at)];
const ofSavings = (d) => d.state.accounts.find((a) => a.name === 'Rainy Day Savings');

/* ------------------------------------------------------------- the removal travels */

test('a device opened after a month drops a removed account at its first reading without it, whether the round or the reading comes first', async () => {
  for (const order of ['the round first', 'its own reading first']) {
    const { repo, phone, mac } = await scene();
    await phone.round(NOW + 27 * HOUR);
    phone.without(OPENED - HOUR);
    if (order === 'its own reading first') {
      mac.without(OPENED);
      assert.equal(mac.worth(OPENED), 50000, 'one reading without it settles nothing on this device alone');
      assert.deepEqual(mac.notes(OPENED), ['leaving']);
      await mac.round(OPENED + MIN);
    } else {
      await mac.round(OPENED);
      assert.deepEqual([mac.worth(OPENED), mac.card().gone], [50000, null], 'until it reads the bank its figures are those of its last reading');
      mac.without(OPENED + MIN);
    }
    const at = OPENED + 2 * MIN;
    assert.deepEqual([mac.worth(at), phone.worth(at)], [100000, 100000], order);
    assert.deepEqual(mac.notes(at), ['gone'], order + ': it says why its figure moved, and no longer waits');
    assert.match(accountNotes(mac.state, at)[0].text, /^The bank link no longer carries Rewards Card, so net worth stopped counting its last balance, −\$500\.00 on Jun 18\./);
    for (const d of [mac, phone]) d.without(OPENED + MIN + 1);
    const [a, b] = [mac, phone].map((d) => makeLedger(d.state, at));
    assert.deepEqual(a.position(), b.position(), order);
    assert.deepEqual(a.closes('2026-05-20', '2026-07-17'), b.closes('2026-05-20', '2026-07-17'), order);
    for (let day = '2026-05-20'; day <= '2026-07-17'; day = addDays(day, 1)) assert.deepEqual(a.round(day).result, b.round(day).result, day);
    await settle(repo, [mac, phone], at);
  }
});

test('an account closed by moving its money: no device is ever short of it, whichever hears or reads first', async () => {
  const saved = (at) => entry('S1', 'C2', 'Other Bank', 'Rainy Day Savings', 500000, at);
  const merged = (at) => [entry('A1', 'C1', 'Example Bank', 'Everyday Checking', 600000, at, [{ ...row('T9', 500000, 18), description: 'TRANSFER FROM SAVINGS' }])];
  const repo = repository();
  const [phone, mac, pad] = [device(repo), device(repo), device(repo)];
  for (const d of [phone, mac, pad]) read(d.state, NOW + MIN, [checking(NOW + MIN), saved(NOW + MIN)]);
  for (const d of [phone, mac, pad]) for (const a of d.state.accounts) if (a.name === 'Rewards Card') a.hidden = true;
  for (const at of [NOW + 2 * HOUR, NOW + 28 * HOUR, NOW + 80 * HOUR]) read(phone.state, at, merged(at));
  assert.equal(phone.worth(NOW + 80 * HOUR), 600000);
  await phone.round(NOW + 81 * HOUR);
  await mac.round(NOW + 82 * HOUR);
  assert.equal(mac.worth(NOW + 82 * HOUR), 600000, 'told and not yet read: savings and checking both as its last reading had them');
  for (const [d, first] of [[mac, 'round'], [pad, 'reading']]) {
    read(d.state, NOW + 83 * HOUR, merged(NOW + 83 * HOUR));
    await d.round(NOW + 84 * HOUR);
    assert.equal(d.worth(NOW + 84 * HOUR), 600000, first + ' first');
  }
  await settle(repo, [phone, mac, pad], NOW + 85 * HOUR);
});

test('what the devices settled before this version reaches the others the first time one of them opens it', async () => {
  const { repo, phone, mac } = await scene();
  // a record of the version before: the account is gone, and nothing was ever noted for the other devices
  delete phone.state.share.carried;
  await phone.round(OPENED);
  assert.deepEqual(Object.values(repo.section()), Array(2).fill({ gone: phone.card().gone.at }));
  mac.without(OPENED);
  await mac.round(OPENED + MIN);
  assert.equal(mac.worth(OPENED + MIN), 100000);
});

test('the file holds a fingerprint and times, and nothing at all while no account has left', async () => {
  const repo = repository();
  const phone = device(repo);
  await phone.round(NOW + MIN);
  assert.equal(repo.section(), undefined);
  assert.deepEqual(exportCarried(phone.state), {});
  phone.without(NOW + HOUR);
  await phone.round(NOW + HOUR);
  assert.equal(repo.section(), undefined, 'one reading without it is no news for the others');
  phone.without(NOW + 26 * HOUR);
  await phone.round(NOW + 26 * HOUR);
  const { key } = accountKeys(phone.state).get(phone.card().id);
  const keys = Object.keys(repo.section());
  assert.deepEqual([keys.length, keys.includes(key), keys.every((one) => /^[an][0-9a-f]{13}$/.test(one))], [2, true, true], 'by its id, and by its bank and name');
  assert.deepEqual(Object.values(repo.section()), Array(2).fill({ gone: NOW + 26 * HOUR }));
  assert.doesNotMatch(JSON.stringify(repo.section()), /B1|C2|Rewards|Other Bank|50000/);
  // two accounts of one bank under one name: each by its id alone
  const twins = device(repository());
  for (const at of [NOW + HOUR, NOW + 2 * HOUR]) read(twins.state, at, [checking(at), card(at), card(at, { id: 'B2' })]);
  for (const at of [NOW + 3 * HOUR, NOW + 29 * HOUR, NOW + 80 * HOUR]) read(twins.state, at, [checking(at), card(at)]);
  assert.deepEqual(Object.keys(exportCarried(twins.state)), [accountKeys(twins.state).get(twins.state.accounts.find((a) => a.ext.id === 'B2').id).key]);
});

test('an account the owner left out stays left out', async () => {
  const { phone, mac } = await scene();
  mac.card().hidden = true;
  await phone.round(NOW + 27 * HOUR);
  mac.without(OPENED);
  await mac.round(OPENED);
  assert.deepEqual([mac.card().hidden, hasLeftFeed(mac.card()), mac.notes(OPENED)], [true, true, []]);
});

/* ------------------------------------------------- a device's own reading always wins */

test('a device whose own later reading carried the account goes on counting it, and nothing is traded back and forth', async () => {
  const { repo, phone, mac } = await scene();
  mac.with(NOW + 27 * HOUR); // its link still carries the card, after the phone settled that it had left
  await phone.round(NOW + 27 * HOUR);
  await mac.round(NOW + 28 * HOUR);
  assert.deepEqual([mac.worth(NOW + 28 * HOUR), hasLeftFeed(mac.card())], [50000, false]);
  await settle(repo, [phone, mac], NOW + 29 * HOUR);
  const { writes } = repo;
  // each goes on reading its own link for three weeks: each keeps what its own link says, and the file stands still
  for (let day = 2; day < 24; day++) {
    phone.without(NOW + day * DAY);
    mac.with(NOW + day * DAY + HOUR);
    await phone.round(NOW + day * DAY + 2 * HOUR);
    await mac.round(NOW + day * DAY + 3 * HOUR);
    assert.deepEqual([phone.worth(NOW + day * DAY + 4 * HOUR), mac.worth(NOW + day * DAY + 4 * HOUR)], [100000, 50000], 'day ' + day);
  }
  assert.equal(repo.writes, writes);
});

test('carried once more between the other device’s two readings, or by a clock some hours ahead: its next reading without it is enough', async () => {
  const { repo, phone, mac } = await scene();
  mac.with(NOW + 20 * HOUR);
  await phone.round(NOW + 27 * HOUR);
  await mac.round(NOW + 28 * HOUR);
  assert.equal(mac.worth(NOW + 28 * HOUR), 50000);
  mac.without(NOW + 29 * HOUR);
  assert.equal(mac.worth(NOW + 29 * HOUR), 100000);
  await settle(repo, [phone, mac], NOW + 30 * HOUR);
});

test('dropped after one reading, and carried by its next: it counts again, and the others hear it', async () => {
  const { repo, phone, mac } = await scene();
  await phone.round(NOW + 27 * HOUR);
  mac.without(OPENED);
  await mac.round(OPENED);
  assert.equal(isGone(mac.card()), true);
  mac.with(OPENED + MIN, { balance: -42000 });
  assert.deepEqual([mac.worth(OPENED + MIN), mac.notes(OPENED + MIN)], [58000, ['back']]);
  await mac.round(OPENED + 2 * MIN);
  assert.deepEqual(Object.values(repo.section()), Array(2).fill({ gone: NOW + 26 * HOUR, back: OPENED + MIN }));
  // a third device, closed all along: an account that is back is no longer dropped after one reading
  const pad = device(repo);
  await pad.round(OPENED + 3 * MIN);
  pad.without(OPENED + 3 * MIN);
  assert.deepEqual([pad.worth(OPENED + 3 * MIN), hasLeftFeed(pad.card())], [50000, false]);
  // and only a reading, which has the balance, brings it back on the phone
  await phone.round(OPENED + 4 * MIN);
  assert.equal(isGone(phone.card()), true);
  for (const d of [phone, pad]) d.with(OPENED + 5 * MIN, { balance: -42000 });
  assert.deepEqual([phone, pad].map((d) => d.worth(OPENED + 5 * MIN)), [58000, 58000]);
  await settle(repo, [phone, mac, pad], OPENED + HOUR);
});

test('a device that cannot read the bank keeps the figures of its last reading, whole', async () => {
  const { repo, phone, mac } = await scene();
  await phone.round(NOW + 27 * HOUR);
  const before = copy(mac.state.accounts);
  for (const day of [2, 9, 30]) await mac.round(NOW + day * DAY);
  assert.deepEqual(mac.state.accounts, before);
  await settle(repo, [phone, mac], OPENED);
});

test('a clock years ahead on one device takes no account from the others, and nothing flips', async () => {
  const { repo, phone, mac } = await scene();
  await phone.round(NOW + 27 * HOUR);
  const { key } = accountKeys(phone.state).get(phone.card().id);
  const file = JSON.parse(repo.text);
  file.carried[key] = { gone: NOW + 3000 * DAY };
  repo.text = JSON.stringify(file);
  for (const at of [NOW + 28 * HOUR, NOW + 32 * HOUR, NOW + 36 * HOUR]) {
    mac.with(at);
    await mac.round(at + MIN);
    assert.equal(mac.worth(at + MIN), 50000);
  }
  mac.without(NOW + 40 * HOUR);
  assert.equal(mac.worth(NOW + 40 * HOUR), 100000);
  mac.with(NOW + 44 * HOUR);
  await settle(repo, [phone, mac], NOW + 45 * HOUR);
  assert.equal(mac.worth(NOW + 46 * HOUR), 50000);
});

test('the bank added again under a new id: every device has one card, which counts', async () => {
  const { repo, phone, mac } = await scene();
  await phone.round(NOW + 27 * HOUR);
  const renewed = { id: 'B9', conn: 'C7', balance: -7000 };
  phone.with(OPENED - DAY, renewed);
  await phone.round(OPENED - DAY + MIN);
  for (const order of ['the round first', 'its own reading first']) {
    const pad = device(repo);
    if (order === 'the round first') await pad.round(OPENED);
    pad.with(OPENED + MIN, renewed);
    await pad.round(OPENED + 2 * MIN);
    assert.deepEqual([pad.state.accounts.length, pad.worth(OPENED + 2 * MIN)], [2, 93000], order);
  }
  mac.with(OPENED + MIN, renewed);
  await settle(repo, [phone, mac], OPENED + HOUR);
  assert.deepEqual([phone.worth(OPENED + HOUR), mac.worth(OPENED + HOUR)], [93000, 93000]);
});

test('an id the bank changed: a device that knows the account by the old one hears that it left, that it is back, and the choice', async () => {
  for (const order of ['the round first', 'its own reading first']) {
    const repo = repository();
    const [phone, mac] = [device(repo), device(repo)];
    phone.with(NOW + HOUR, { id: 'B5' });
    assert.deepEqual([phone.state.accounts.length, phone.card().ext.id], [2, 'B5']);
    for (const at of [NOW + 2 * HOUR, NOW + 27 * HOUR]) phone.without(at);
    phone.keep(true, NOW + 28 * HOUR);
    await phone.round(NOW + 29 * HOUR);
    if (order === 'the round first') await mac.round(NOW + 2 * DAY - MIN);
    mac.without(NOW + 2 * DAY);
    await mac.round(NOW + 2 * DAY + MIN);
    assert.deepEqual([mac.card().ext.id, hasLeftFeed(mac.card()), mac.card().keep, mac.worth(NOW + 2 * DAY)], ['B1', true, true, 50000], order);
    mac.keep(false, NOW + 3 * DAY);
    await mac.round(NOW + 3 * DAY);
    await phone.round(NOW + 3 * DAY + MIN);
    assert.deepEqual([phone.card().keep, phone.worth(NOW + 3 * DAY + MIN)], [false, 100000], order);
    // back under a third id: a device closed all along is not told that it left
    phone.with(NOW + 4 * DAY, { id: 'B9', conn: 'C7' });
    await phone.round(NOW + 4 * DAY);
    const pad = device(repo);
    await pad.round(NOW + 4 * DAY + HOUR);
    pad.without(NOW + 4 * DAY + HOUR);
    assert.equal(hasLeftFeed(pad.card()), false);
    for (const d of [mac, pad]) d.with(NOW + 5 * DAY, { id: 'B9', conn: 'C7' });
    await settle(repo, [phone, mac, pad], NOW + 5 * DAY + HOUR);
    assert.deepEqual([phone, mac, pad].map((d) => [d.state.accounts.length, d.worth(NOW + 5 * DAY + HOUR)]), Array(3).fill([2, 50000]), order);
  }
});

test('a device that was told passes on when it was settled, not when it heard: it never cancels a return', async () => {
  for (const order of ['the round first', 'its own reading first']) {
    const { repo, phone, mac } = await scene();
    const pad = device(repo);
    await phone.round(NOW + 27 * HOUR);
    pad.with(NOW + 40 * HOUR); // the bank link carries it again: this device says so later
    if (order === 'the round first') await mac.round(NOW + 50 * HOUR);
    mac.without(NOW + 51 * HOUR);
    await mac.round(NOW + 52 * HOUR);
    assert.equal(mac.card().gone.since, NOW + 26 * HOUR);
    await settle(repo, [pad, mac, phone], NOW + 53 * HOUR);
    assert.deepEqual(Object.values(repo.section()), Array(2).fill({ gone: NOW + 26 * HOUR, back: NOW + 40 * HOUR }), order);
  }
});

test('it leaves a second time: that removal travels like the first', async () => {
  const { repo, phone, mac } = await scene();
  await phone.round(NOW + 27 * HOUR);
  await mac.round(NOW + 28 * HOUR);
  for (const d of [phone, mac]) d.with(NOW + 5 * DAY);
  await settle(repo, [phone, mac], NOW + 5 * DAY + HOUR);
  phone.without(NOW + 9 * DAY);
  phone.without(NOW + 11 * DAY);
  await phone.round(NOW + 11 * DAY + MIN);
  mac.without(OPENED);
  await mac.round(OPENED);
  assert.deepEqual([phone.worth(OPENED), mac.worth(OPENED)], [100000, 100000]);
  assert.equal(Object.values(repo.section())[0].gone, phone.card().gone.at);
});

/* ------------------------------------------------------------------ Go on counting it */

test('“Go on counting it” on one device holds on all of them, and so does taking it back', async () => {
  for (const order of ['the round first', 'its own reading first']) {
    const { repo, phone, mac } = await scene();
    await phone.round(NOW + 27 * HOUR);
    phone.keep(true, NOW + 28 * HOUR);
    assert.equal(phone.worth(NOW + 28 * HOUR), 50000);
    await phone.round(NOW + 28 * HOUR + MIN);
    // a device that hears of both at once never stops counting it
    if (order === 'the round first') await mac.round(OPENED - MIN);
    mac.without(OPENED);
    await mac.round(OPENED);
    assert.deepEqual([mac.card().keep, mac.worth(OPENED), mac.notes(OPENED)], [true, 50000, []], order);
    mac.keep(false, OPENED + MIN);
    await mac.round(OPENED + 2 * MIN);
    await phone.round(OPENED + 3 * MIN);
    assert.deepEqual([phone.card().keep, phone.worth(OPENED + 3 * MIN)], [false, 100000], order);
    await settle(repo, [phone, mac], OPENED + HOUR);
  }
});

test('chosen before this version, it reaches the others too; and the later choice stands when a clock runs behind', async () => {
  const { repo, phone, mac } = await scene();
  phone.card().keep = true; // as the version before kept it: on the account, with no time
  await phone.round(NOW + 27 * HOUR);
  mac.without(OPENED);
  await mac.round(OPENED);
  assert.equal(mac.card().keep, true);
  mac.keep(false, NOW - DAY);
  await mac.round(OPENED + MIN);
  await phone.round(OPENED + 2 * MIN);
  assert.deepEqual([phone.card().keep, mac.card().keep], [false, false]);
  await settle(repo, [phone, mac], OPENED + HOUR);
});

test('a card kept in spite of its removal, back, and removed again: the owner is asked anew', async () => {
  const { phone, mac } = await scene();
  phone.keep(true, NOW + 27 * HOUR);
  await phone.round(NOW + 27 * HOUR);
  await mac.round(NOW + 28 * HOUR);
  for (const d of [phone, mac]) { d.with(NOW + 5 * DAY); await d.round(NOW + 5 * DAY + MIN); }
  phone.without(NOW + 9 * DAY);
  phone.without(NOW + 11 * DAY);
  await phone.round(NOW + 11 * DAY + MIN);
  mac.without(OPENED);
  await mac.round(OPENED);
  assert.deepEqual([phone, mac].map((d) => [d.card().keep, d.worth(OPENED)]), [[false, 100000], [false, 100000]]);
});

test('back on one device and still missing on two others: the choice holds on both until they read the bank', async () => {
  const { repo, phone, mac } = await scene();
  await phone.round(NOW + 27 * HOUR);
  const pad = device(repo);
  for (const at of [NOW + 27 * HOUR, NOW + 52 * HOUR]) pad.without(at);
  mac.with(NOW + 60 * HOUR);
  await mac.round(NOW + 60 * HOUR);
  await pad.round(NOW + 60 * HOUR + MIN);
  phone.keep(true, NOW + 61 * HOUR);
  await settle(repo, [phone, pad, mac], NOW + 61 * HOUR);
  assert.deepEqual([phone, pad, mac].map((d) => [hasLeftFeed(d.card()), d.worth(NOW + 62 * HOUR)]), [[true, 50000], [true, 50000], [false, 50000]]);
  pad.keep(false, NOW + 62 * HOUR);
  await settle(repo, [pad, phone, mac], NOW + 62 * HOUR);
  assert.deepEqual([phone, pad, mac].map((d) => d.worth(NOW + 63 * HOUR)), [100000, 100000, 50000]);
  for (const d of [phone, pad]) d.with(NOW + 64 * HOUR);
  await settle(repo, [pad, phone, mac], NOW + 64 * HOUR);
  assert.deepEqual([phone, pad, mac].map((d) => [d.card().keep, d.worth(NOW + 65 * HOUR)]), [[false, 50000], [false, 50000], [false, 50000]]);
});

test('a choice for an account that has not left is none', () => {
  const d = device(repository());
  assert.equal(setKeep(d.state, d.card(), true, NOW), false);
  assert.deepEqual([d.card().keep, exportCarried(d.state)], [false, {}]);
});

test('the account’s page: one reading without it and another device’s word, and it says the account left; the choice and its Undo are stamped', () => {
  const ran = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('./helpers/carried-save.mjs', import.meta.url))], { encoding: 'utf8' }));
  const stopped = /^The bank link no longer carries this account\. Its last balance stopped counting today at 12:00 PM;/;
  assert.deepEqual(ran.before, { keep: false, net: 160000, line: '', entry: null });
  assert.equal(ran.asks, true);
  assert.deepEqual(ran.switches, [['everyday', 'everyday'], ['keep', 'keep'], ['hidden', 'hidden'], ['flip', 'flip']],
    'a switch that appears on an open page takes no tap meant for its neighbor');
  for (const [step, keep, net, says] of [['gone', false, 210000, stopped], ['kept', true, 160000, /as you chose\./], ['undone', false, 210000, stopped], ['renamed', true, 160000, /as you chose\./], ['dropped', false, 210000, stopped]]) {
    assert.deepEqual([ran[step].keep, ran[step].net], [keep, net], step);
    assert.match(ran[step].line, says, step);
  }
  const { kept, undone, renamed, dropped } = Object.fromEntries(Object.entries(ran).map(([step, one]) => [step, one.entry]));
  assert.ok(kept.keep > kept.gone && undone.drop > undone.keep && renamed.keep > renamed.drop && dropped.drop > dropped.keep, 'each choice above the one before');
  assert.equal(renamed.keep, dropped.keep, 'saving the page again without touching the choice stamps nothing');
});

test('a choice the account came back after is over: no device takes it up, and one that counts by it stops at its own next reading', async () => {
  for (const heard of [false, true]) {
    const repo = repository();
    const [phone, mac] = [device(repo), device(repo)];
    for (const d of [phone, mac]) { d.card().hidden = true; read(d.state, NOW + MIN, apart(NOW + MIN)); }
    for (const at of [NOW + HOUR, NOW + 26 * HOUR]) for (const d of [phone, mac]) read(d.state, at, moved(at));
    await settle(repo, [phone, mac], NOW + 27 * HOUR);
    const keep = (d, at) => d.owner((s) => setKeep(s, s.accounts.find((a) => a.name === 'Rainy Day Savings'), true, at));
    const look = (d, at) => [ofSavings(d).keep, d.worth(at)];
    keep(phone, NOW + 28 * HOUR);
    await phone.round(NOW + 28 * HOUR);
    if (heard) await mac.round(NOW + 29 * HOUR);
    assert.deepEqual(look(mac, NOW + 29 * HOUR), heard ? [true, 1100000] : [false, 600000]);
    // the phone alone reads it back; then it leaves again, and the phone stays closed
    read(phone.state, NOW + 51 * HOUR, apart(NOW + 51 * HOUR));
    await phone.round(NOW + 51 * HOUR);
    await mac.round(NOW + 74 * HOUR);
    assert.deepEqual(look(mac, NOW + 74 * HOUR), heard ? [true, 1100000] : [false, 600000], 'another device’s word moves nothing');
    for (const at of [NOW + 75 * HOUR, NOW + 5 * DAY, NOW + 8 * DAY]) {
      read(mac.state, at, moved(at));
      assert.deepEqual(look(mac, at), [false, 600000]);
      await mac.round(at);
      assert.deepEqual(look(mac, at), [false, 600000]);
    }
    assert.deepEqual(ofSavings(mac).gone, heard ? { at: NOW + 75 * HOUR, since: NOW + 26 * HOUR } : { at: NOW + 26 * HOUR });
    // asked anew, the owner's new choice holds: for its own readings, for the rounds, and on the phone once it has settled it
    keep(mac, NOW + 9 * DAY);
    for (const at of [NOW + 10 * DAY, NOW + 11 * DAY]) { read(mac.state, at, moved(at)); await mac.round(at); }
    assert.deepEqual(look(mac, NOW + 11 * DAY), [true, 1100000]);
    for (const at of [OPENED, OPENED + 25 * HOUR]) { read(phone.state, at, moved(at)); await phone.round(at); }
    await settle(repo, [mac, phone], OPENED + 26 * HOUR);
    assert.deepEqual([phone, mac].map((d) => look(d, OPENED + 26 * HOUR)), [[true, 1100000], [true, 1100000]]);
  }
});

test('any reading that carries it after the choice ends it, also where an earlier return was known when the owner chose', async () => {
  const { repo, phone, mac } = await scene();
  const pad = device(repo); // closed all the while
  await phone.round(NOW + 26 * HOUR);
  mac.with(NOW + 26.5 * HOUR);
  await mac.round(NOW + 26.5 * HOUR);
  await phone.round(NOW + 26.6 * HOUR);
  phone.keep(true, NOW + 27 * HOUR);
  await phone.round(NOW + 27 * HOUR);
  for (const h of [50, 74, 98]) { mac.with(NOW + h * HOUR); await mac.round(NOW + h * HOUR); }
  assert.deepEqual(Object.values(repo.section()).map((cell) => cell.back), Array(2).fill(NOW + 50 * HOUR), 'said once, by the first');
  // the Mac is closed for good, and the card leaves the other links: nobody goes on counting by a choice that is over
  await pad.round(NOW + 150 * HOUR);
  for (const h of [150, 175]) for (const d of [phone, pad]) { d.without(NOW + h * HOUR); await d.round(NOW + h * HOUR); }
  await settle(repo, [phone, pad], NOW + 176 * HOUR);
  assert.deepEqual([phone, pad].map((d) => [isGone(d.card()), d.card().keep, d.worth(NOW + 176 * HOUR)]), [[true, false, 100000], [true, false, 100000]]);
});

test('no note says that it stops counting where the owner has chosen on another device that it goes on', async () => {
  const { phone, mac } = await scene();
  await phone.round(NOW + 26 * HOUR);
  mac.with(NOW + 40 * HOUR);
  await mac.round(NOW + 40 * HOUR);
  await phone.round(NOW + 41 * HOUR);
  phone.keep(true, NOW + 45 * HOUR);
  await phone.round(NOW + 45 * HOUR);
  mac.without(NOW + 46 * HOUR);
  assert.deepEqual(mac.notes(NOW + 46 * HOUR), ['leaving'], 'not told yet');
  await mac.round(NOW + 47 * HOUR);
  assert.deepEqual(mac.notes(NOW + 47 * HOUR), []);
  mac.without(NOW + 75 * HOUR);
  assert.deepEqual([hasLeftFeed(mac.card()), mac.card().keep, mac.worth(NOW + 75 * HOUR)], [true, true, 50000]);
});

test('a device that has missed it since the return ends the choice in the round that tells it', async () => {
  const { repo, phone, mac } = await scene();
  phone.keep(true, NOW + 27 * HOUR);
  await phone.round(NOW + 27 * HOUR);
  mac.without(NOW + 28 * HOUR);
  await mac.round(NOW + 28 * HOUR);
  phone.with(NOW + 51 * HOUR);
  mac.without(NOW + 75 * HOUR);
  assert.deepEqual([mac.card().keep, mac.worth(NOW + 75 * HOUR)], [true, 50000], 'nobody has told it of the return');
  await phone.round(NOW + 76 * HOUR);
  await mac.round(NOW + 76 * HOUR);
  assert.deepEqual([mac.card().keep, mac.worth(NOW + 76 * HOUR), mac.card().gone], [false, 100000, { at: NOW + 76 * HOUR, since: NOW + 26 * HOUR }]);
  await settle(repo, [phone, mac], NOW + 77 * HOUR);
  assert.deepEqual([phone, mac].map((d) => d.worth(NOW + 77 * HOUR)), [50000, 100000], 'until the phone reads the bank again: its own link carried it');
});

test('an old choice never counts for a single round either: the return and the second leaving are heard in one step', () => {
  const d = device(repository());
  d.with(NOW + 60 * HOUR);
  d.without(NOW + 62 * HOUR);
  d.without(NOW + 90 * HOUR);
  assert.equal(isGone(d.card()), true);
  const { key } = accountKeys(d.state).get(d.card().id);
  applyCarried(d.state, { [key]: { gone: NOW + 26 * HOUR, back: NOW + 40 * HOUR, keep: NOW + 45 * HOUR } }, NOW + 91 * HOUR);
  assert.deepEqual([d.card().keep, d.worth(NOW + 91 * HOUR)], [false, 100000]);
  assert.deepEqual(exportCarried(d.state)[key], { back: NOW + 60 * HOUR, gone: NOW + 90 * HOUR, keep: NOW + 45 * HOUR });
});

test('a choice made on another device holds from the very reading by which this one settles the removal by itself', () => {
  const d = device(repository());
  d.without(NOW + 20 * HOUR);
  const { key } = accountKeys(d.state).get(d.card().id);
  // it was back on one device at 40h, and the owner chose on another, where it had not come back
  applyCarried(d.state, { [key]: { gone: NOW + 26 * HOUR, back: NOW + 40 * HOUR, keep: NOW + 45 * HOUR } }, NOW + 46 * HOUR);
  assert.equal(hasLeftFeed(d.card()), false);
  d.without(NOW + 50 * HOUR);
  assert.deepEqual([hasLeftFeed(d.card()), d.card().keep, d.worth(NOW + 50 * HOUR)], [true, true, 50000]);
  assert.deepEqual(d.notes(NOW + 50 * HOUR), []);
});

/* ------------------------------------------------------------------------------- Undo */

test('an Undo of an older change is no new choice: one made meanwhile on another device stands', async () => {
  const { repo, phone, mac } = await scene();
  phone.owner(rename);
  phone.keep(true, NOW + 27 * HOUR);
  await phone.round(NOW + 27 * HOUR);
  mac.without(NOW + 28 * HOUR);
  await mac.round(NOW + 28 * HOUR);
  phone.undo(NOW + 29 * HOUR);
  await phone.round(NOW + 29 * HOUR);
  await mac.round(NOW + 29 * HOUR);
  assert.deepEqual([phone, mac].map((d) => d.card().keep), [false, false]);
  mac.keep(true, NOW + 30 * HOUR);
  await mac.round(NOW + 30 * HOUR);
  phone.undo(NOW + 31 * HOUR); // the other name: the phone has not heard of the Mac's choice
  assert.equal(phone.state.accounts[0].nick, '');
  await settle(repo, [phone, mac], NOW + 32 * HOUR);
  assert.deepEqual([phone, mac].map((d) => [d.card().keep, d.worth(NOW + 32 * HOUR)]), [[true, 50000], [true, 50000]]);
});

test('an Undo of an older change never brings back a choice that a later one had answered', async () => {
  const repo = repository();
  const [phone, mac] = [device(repo), device(repo)];
  for (const h of [1, 26]) for (const d of [phone, mac]) d.without(NOW + h * HOUR);
  phone.owner(rename);
  phone.keep(true, NOW + 27 * HOUR);
  mac.keep(true, NOW + 28 * HOUR); // neither has heard of the other
  await mac.round(NOW + 28 * HOUR);
  phone.undo(NOW + 29 * HOUR); // the last word: not to count it
  await settle(repo, [phone, mac], NOW + 30 * HOUR);
  const look = () => [phone, mac].map((d) => [d.card().keep, d.worth(NOW + 32 * HOUR)]);
  assert.deepEqual(look(), [[false, 100000], [false, 100000]]);
  phone.undo(NOW + 31 * HOUR); // the other name
  assert.equal(phone.state.accounts[0].nick, '');
  await settle(repo, [phone, mac], NOW + 32 * HOUR);
  assert.deepEqual(look(), [[false, 100000], [false, 100000]]);
});

test('an Undo of an older change never brings back a choice that had ended since', async () => {
  const { repo, phone, mac } = await scene();
  phone.keep(true, NOW + 27 * HOUR);
  phone.owner(rename);
  await phone.round(NOW + 27 * HOUR);
  // the Mac alone reads it back, and the phone's next reading misses it: the choice is over
  mac.with(NOW + 50 * HOUR);
  await mac.round(NOW + 50 * HOUR);
  phone.without(NOW + 51 * HOUR);
  await phone.round(NOW + 51 * HOUR);
  assert.deepEqual([phone.card().keep, phone.worth(NOW + 51 * HOUR)], [false, 100000]);
  phone.keep(true, NOW + 52 * HOUR);
  phone.undo(NOW + 53 * HOUR);
  phone.undo(NOW + 54 * HOUR); // the other name, from when the card still counted
  assert.equal(phone.state.accounts[0].nick, '');
  phone.without(NOW + 55 * HOUR);
  await settle(repo, [phone, mac], NOW + 55 * HOUR);
  assert.deepEqual([phone.card().keep, phone.worth(NOW + 56 * HOUR)], [false, 100000]);
  const last = Object.values(repo.section())[0];
  assert.ok(last.drop > last.keep, 'and the file says so to every device');
});

test('the Undo of a choice holds also when a reading brought the account back in between', async () => {
  // turned on by itself, sharing off: taken back for good, whatever the next readings say
  const own = device(repository());
  for (const h of [1, 26]) own.without(NOW + h * HOUR);
  own.keep(true, NOW + 27 * HOUR);
  own.with(NOW + 27 * HOUR + 1000);
  own.undo(NOW + 27 * HOUR + 2000);
  assert.deepEqual([own.card().keep, own.worth(NOW + 28 * HOUR)], [false, 100000]);
  for (const days of [3, 30]) { own.without(NOW + days * DAY); assert.deepEqual([own.card().keep, own.worth(NOW + days * DAY)], [false, 100000]); }
  // turned off, and that undone: it counts again, here and on the other device
  const { repo, phone, mac } = await scene();
  phone.keep(true, NOW + 27 * HOUR);
  await phone.round(NOW + 27 * HOUR);
  mac.without(NOW + 28 * HOUR);
  await mac.round(NOW + 28 * HOUR);
  phone.keep(false, NOW + 29 * HOUR);
  phone.with(NOW + 29 * HOUR + 1000);
  phone.undo(NOW + 29 * HOUR + 2000);
  assert.deepEqual([phone.card().keep, phone.worth(NOW + 30 * HOUR)], [true, 50000]);
  await settle(repo, [phone, mac], NOW + 30 * HOUR);
  for (const d of [phone, mac]) d.without(NOW + 54 * HOUR);
  await settle(repo, [phone, mac], NOW + 54 * HOUR);
  assert.deepEqual([phone, mac].map((d) => [d.card().keep, d.worth(NOW + 54 * HOUR)]), [[true, 50000], [true, 50000]]);
});

test('the Undo of a choice is none once the account has come back and left again after it', () => {
  const own = device(repository());
  const at = (h) => NOW + h * HOUR;
  const empty = (h) => read(own.state, at(h), [entry('A1', 'C1', 'Example Bank', 'Everyday Checking', 600000, at(h)), entry('S1', 'C3', 'Third Bank', 'Rainy Day Savings', 0, at(h))]);
  own.card().hidden = true;
  read(own.state, at(0.1), apart(at(0.1)));
  for (const h of [1, 26]) read(own.state, at(h), [checking(at(h))]);
  const keep = (on, h) => own.owner((s) => setKeep(s, s.accounts.find((a) => a.name === 'Rainy Day Savings'), on, at(h)));
  keep(true, 27);
  keep(false, 28);
  empty(30);
  for (const h of [31, 56]) read(own.state, at(h), moved(at(h)));
  assert.deepEqual([isGone(ofSavings(own)), own.worth(at(56))], [true, 600000]);
  own.undo(at(57));
  for (const h of [58, 200]) { read(own.state, at(h), moved(at(h))); assert.deepEqual([ofSavings(own).keep, own.worth(at(h))], [false, 600000], 'the money that moved is never counted twice'); }
});

const rename = (s) => { s.accounts[0].nick = 'Example nickname'; };

test('an Undo puts back a record whole: no balance is missing or counted twice, and the next reading goes on from there', async () => {
  const repo = repository();
  const [phone, mac, own] = [device(repo), device(repo), device(repository())];
  for (const d of [phone, mac, own]) { d.card().hidden = true; read(d.state, NOW + MIN, apart(NOW + MIN)); }
  for (const at of [NOW + DAY, NOW + 3 * DAY, NOW + 5 * DAY]) read(phone.state, at, moved(at));
  await phone.round(NOW + 5 * DAY);
  await mac.round(NOW + 5 * DAY);
  // changed, then a reading that misses the account, then the Undo: the money is where the record put back has it
  mac.owner(rename);
  read(mac.state, NOW + 6 * DAY, moved(NOW + 6 * DAY));
  assert.deepEqual([isGone(ofSavings(mac)), mac.worth(NOW + 6 * DAY)], [true, 600000]);
  mac.undo(NOW + 6 * DAY + MIN);
  assert.deepEqual([mac.state.accounts[0].nick, isGone(ofSavings(mac)), mac.worth(NOW + 6 * DAY + MIN)], ['', false, 600000]);
  await settle(repo, [mac, phone], NOW + 6 * DAY + HOUR);
  assert.equal(mac.worth(NOW + 6 * DAY + HOUR), 600000);
  read(mac.state, NOW + 7 * DAY, moved(NOW + 7 * DAY));
  assert.deepEqual([isGone(ofSavings(mac)), mac.worth(NOW + 7 * DAY)], [true, 600000], 'one reading is enough again');
  // changed while it was gone, then a reading that brings it back with its money, then the Undo
  mac.owner(rename);
  read(mac.state, NOW + 8 * DAY, apart(NOW + 8 * DAY));
  assert.equal(mac.worth(NOW + 8 * DAY), 600000);
  mac.undo(NOW + 8 * DAY + MIN);
  assert.equal(mac.worth(NOW + 8 * DAY + MIN), 600000);
  await settle(repo, [mac, phone], NOW + 8 * DAY + HOUR);
  for (const d of [mac, phone]) read(d.state, NOW + 9 * DAY, apart(NOW + 9 * DAY));
  await settle(repo, [mac, phone], NOW + 9 * DAY + HOUR);
  assert.deepEqual([mac, phone].map((d) => [d.worth(NOW + 9 * DAY + HOUR), ofSavings(d).gone]), [[600000, null], [600000, null]]);
  // the record put back had missed it once, and it was settled since: it is not counted again for days
  read(own.state, NOW + DAY, moved(NOW + DAY));
  assert.equal(own.worth(NOW + DAY), 1100000, 'not settled yet');
  own.owner(rename);
  read(own.state, NOW + 3 * DAY, moved(NOW + 3 * DAY));
  own.undo(NOW + 3 * DAY + MIN);
  assert.deepEqual([own.worth(NOW + 3 * DAY + MIN), checkDoc(own.state)], [600000, null]);
});

test('an old “Go on counting it” never comes back by itself: back and gone again with no round in between, the owner is asked anew', async () => {
  const leavesAgain = async () => {
    const { repo, phone, mac } = await scene();
    phone.keep(true, NOW + 27 * HOUR);
    await phone.round(NOW + 28 * HOUR);
    mac.without(NOW + 29 * HOUR);
    await mac.round(NOW + 29 * HOUR);
    assert.deepEqual([phone, mac].map((d) => d.worth(NOW + 29 * HOUR)), [50000, 50000]);
    // no round reaches the file for days, or sharing was turned off
    for (const d of [phone, mac]) { d.with(NOW + 3 * DAY); d.without(NOW + 5 * DAY); d.without(NOW + 7 * DAY); }
    return { repo, phone, mac };
  };
  const { repo, phone, mac } = await leavesAgain();
  assert.deepEqual([phone, mac].map((d) => [d.card().keep, d.worth(NOW + 7 * DAY)]), [[false, 100000], [false, 100000]]);
  await settle(repo, [mac, phone], NOW + 8 * DAY);
  assert.deepEqual([phone, mac].map((d) => [d.card().keep, d.worth(NOW + 8 * DAY)]), [[false, 100000], [false, 100000]]);
  assert.deepEqual(Object.values(repo.section()).map((cell) => [cell.back, cell.gone]), Array(2).fill([NOW + 3 * DAY, NOW + 7 * DAY]));
  const alone = (await leavesAgain()).phone;
  alone.owner(rename);
  alone.undo(NOW + 7 * DAY + MIN);
  assert.deepEqual([alone.card().keep, alone.worth(NOW + 7 * DAY + MIN)], [false, 100000], 'nor at the Undo of something else');
  // the return seen by the other device alone: the one where it was chosen stayed closed meanwhile
  for (const first of ['phone', 'mac']) {
    const s = await scene();
    s.phone.keep(true, NOW + 27 * HOUR);
    s.mac.with(NOW + 3 * DAY);
    s.mac.without(NOW + 5 * DAY);
    s.mac.without(NOW + 7 * DAY);
    const other = first === 'phone' ? 'mac' : 'phone';
    await settle(s.repo, [s[first], s[other]], NOW + 8 * DAY);
    assert.deepEqual([s.phone, s.mac].map((d) => [d.card().keep, d.worth(NOW + 8 * DAY)]), [[false, 100000], [false, 100000]], first + ' first');
  }
});

test('an account the bank still lists, with a balance that cannot be read, is not dropped on another device’s word', async () => {
  const { phone, mac } = await scene();
  await phone.round(NOW + 27 * HOUR);
  mac.without(NOW + 20 * HOUR);
  const at = NOW + 28 * HOUR;
  mergeFeed(mac.state, { src: 'simplefin', fetchedAt: at, fromMs: at - 30 * DAY, toMs: at, errors: [], accounts: [checking(at)], listed: ['A1', 'B1'], connections: ['C1', 'C2'], unread: false }, at);
  await mac.round(NOW + 29 * HOUR);
  assert.deepEqual([hasLeftFeed(mac.card()), mac.worth(NOW + 29 * HOUR)], [false, 50000]);
});

test('the day it stopped counting is the day it did, on every device: also when “Go on counting it” is taken back weeks later', async () => {
  const { repo, phone, mac } = await scene();
  phone.keep(true, NOW + 27 * HOUR);
  await phone.round(NOW + 27 * HOUR);
  mac.without(NOW + 28 * HOUR);
  await mac.round(NOW + 28 * HOUR);
  const late = NOW + 21 * DAY;
  phone.keep(false, late);
  await phone.round(late);
  await mac.round(late + MIN);
  assert.deepEqual([phone, mac].map((d) => d.card().gone), [{ at: late, since: NOW + 26 * HOUR }, { at: late + MIN, since: NOW + 26 * HOUR }]);
  assert.deepEqual([phone, mac].map((d) => d.notes(late + HOUR)), [['gone'], ['gone']], 'the figure moved, and a note says why');
  await settle(repo, [phone, mac], late + HOUR);
  assert.ok(Object.values(repo.section()).every((cell) => cell.gone === NOW + 26 * HOUR), 'when it was settled is as it was');
  // seconds after turning it on, the Undo gives back the day it had
  phone.keep(true, late + 2 * HOUR);
  phone.undo(late + 2 * HOUR + MIN);
  assert.equal(phone.card().gone.at, late);
});

test('Undo of “Go on counting it” reaches the other devices, whichever way it went', async () => {
  const { repo, phone, mac } = await scene();
  await phone.round(NOW + 27 * HOUR);
  mac.without(NOW + 28 * HOUR);
  await mac.round(NOW + 28 * HOUR);
  mac.keep(true, NOW + 29 * HOUR);
  await mac.round(NOW + 29 * HOUR);
  await phone.round(NOW + 29 * HOUR + MIN);
  assert.equal(phone.card().keep, true);
  mac.undo(NOW + 30 * HOUR);
  await mac.round(NOW + 30 * HOUR);
  await phone.round(NOW + 30 * HOUR + MIN);
  assert.deepEqual([mac.card().keep, phone.card().keep], [false, false]);
  phone.keep(true, NOW + 31 * HOUR);
  phone.keep(false, NOW + 32 * HOUR);
  phone.undo(NOW + 33 * HOUR);
  await phone.round(NOW + 33 * HOUR);
  await mac.round(NOW + 33 * HOUR + MIN);
  assert.deepEqual([mac.card().keep, phone.card().keep], [true, true]);
  await settle(repo, [phone, mac], NOW + 34 * HOUR);
});

/* ------------------------------------------------------------------------ the section */

test('the file: the section comes back as written, and one that is not a section refuses the file', async () => {
  const { phone } = await scene();
  const file = exportShared(phone.state, NOW);
  assert.ok(sameShared(readSharedFile(fileText(file)), file));
  assert.deepEqual(exportCarried(migrate(copy(phone.state))), file.carried);
  const later = { ...file, carried: { ...file.carried, k: { gone: 5, seenBy: 7 } } };
  assert.deepEqual(mergeShared(file, readSharedFile(JSON.stringify(later))).carried.k, { gone: 5, seenBy: 7 }, 'a time a later version adds is carried');
  for (const bad of [[], 'gone', { k: 5 }, { k: {} }, { k: { gone: -1 } }, { k: { gone: '5' } }, { k: { gone: null } }, { k: { gone: 1e15 } }, { 'a b': { gone: 1 } }, { k: { Gone: 1 } },
    { k: { a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, g: 1, h: 1, i: 1 } }]) {
    assert.equal(readCarried(bad), null, JSON.stringify(bad));
    assert.equal(readSharedFile(JSON.stringify({ ...file, carried: bad })), null);
  }
});

test('the merge: either side first, twice, and any grouping of three give the same', () => {
  const cells = [undefined, { gone: 5 }, { gone: 7 }, { gone: 5, back: 6 }, { back: 9 }, { gone: 5, keep: 8 }, { gone: 5, keep: 8, drop: 9 }];
  const of = (cell) => (cell ? { k: cell } : {});
  for (const a of cells) for (const b of cells) {
    const ab = mergeCarried(of(a), of(b));
    assert.deepEqual(ab, mergeCarried(of(b), of(a)));
    assert.deepEqual(mergeCarried(of(a), of(a)), of(a));
    assert.deepEqual(mergeCarried(of(a), arrivedCarried(of(a), ab)), ab);
    for (const c of cells) assert.deepEqual(mergeCarried(ab, of(c)), mergeCarried(of(a), mergeCarried(of(b), of(c))));
  }
  const many = Object.fromEntries(Array.from({ length: CARRIED_CAP + 5 }, (_, i) => ['k' + i, { gone: i + 1 }]));
  const kept = boundCarried(many);
  assert.equal(Object.keys(kept).length, CARRIED_CAP);
  assert.equal(kept.k0, undefined, 'the oldest go first');
});

test('applying is done once: a second time changes nothing, and a damaged record changes nothing', async () => {
  const { phone, mac } = await scene();
  const section = exportCarried(phone.state);
  mac.without(OPENED);
  assert.equal(carriedDiffers(mac.state, section), true);
  assert.equal(applyCarried(mac.state, section, OPENED), true);
  const once = copy(mac.state);
  assert.equal(carriedDiffers(mac.state, section), false);
  assert.equal(applyCarried(mac.state, section, OPENED + DAY), false);
  assert.deepEqual(mac.state, once);
  for (const bad of [undefined, null, 'x', { k: 'x' }]) assert.equal(carriedDiffers(mac.state, bad), false);
  const broken = copy(once);
  Object.assign(broken.accounts.find((a) => a.name === 'Rewards Card'), { gone: {}, absent: 'x', feed: 'x', asOf: null });
  assert.equal(applyCarried(broken, section, OPENED), false, 'with no reading without it on record, it waits for one');
  for (const none of [null, {}, { accounts: null }, { accounts: [null, 5, { source: 'bank' }] }]) assert.doesNotThrow(() => { exportCarried(none); applyCarried(none, section, NOW); });
});
