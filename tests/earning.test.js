/**
 * Which assets earn (js/model/earning.js): the mark on each, in the account sheet and on Material, and the way it reaches
 * the other devices. Every name and figure is invented, the repository is in memory, and no request leaves this process.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { checkDoc, defaultState, makeAccount, migrate } from '../js/model/schema.js';
import {
  EARNING_CAP, arrivedEarning, boundEarning, canEarn, earnsOf, earningSplit, keepEarns, mergeEarning, readEarning, restampEarning, setEarns,
} from '../js/model/earning.js';
import { exportShared, fileText, mergeShared, readSharedFile, roundShared, sameShared } from '../js/model/share.js';
import { restampThings, seedThings } from '../js/model/things.js';

const run = JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL('./helpers/earning-save.mjs', import.meta.url))], { encoding: 'utf8' }));

const NOW = new Date(2026, 10, 10, 12).getTime();
const amp = () => makeAccount({ id: 'acc_amp', source: 'manual', type: 'equipment', name: 'Tube amplifier', balance: 240000, asOf: NOW - 9000, basis: 'estimate', history: [{ day: '2026-11-10', balance: 240000, note: '' }] });
/** The same bank account as two devices hold it: ids of their own, one provider id. */
const broker = (id) => makeAccount({ id, source: 'bank', type: 'investment', name: 'Brokerage', balance: 150000, asOf: NOW, basis: 'bank', ext: { src: 'simplefin', id: 'provider-77', conn: 'c1' } });

/* ------------------------------------------------------------------ the mark */

test('an asset is not marked until the owner says, and only what is owned and kept can be', () => {
  assert.deepEqual(Object.values(run.start.marks).filter(Boolean), []);
  assert.equal(run.start.field, '', 'the sheet opens on Not marked');
  assert.match(run.start.band, /Not marked yet three assets/);
  assert.doesNotMatch(run.start.band, /earns for you \(/, 'no share is claimed before anything is marked');
  assert.deepEqual(run.fields, { stocks: true, check: false, loan: false, owed: false, fresh: '', freshDebt: false });
  for (const type of ['equipment', 'vehicle', 'other_asset', 'investment']) assert.ok(canEarn(type), type);
  for (const type of ['checking', 'savings', 'cash', 'credit_card', 'loan', 'other_debt', 'receivable', 'constructor', undefined]) assert.equal(canEarn(type), false, String(type));
});

test('the sheet saves the mark, for something typed in and for a brokerage, and leaves it alone when it has no field', () => {
  assert.deepEqual(run.saved, { mark: 'yes', field: 'yes', figure: 240000 });
  assert.equal(run.untouched, 'yes');
  assert.deepEqual(run.marked.marks, { acc_check: null, acc_stocks: 'yes', acc_mixer: 'yes', acc_van: 'no', acc_owed: null, acc_loan: null });
  assert.equal(run.added, 'no', 'a new entry takes its mark with it');
  assert.equal(run.removed, false);
});

test('Material shows what earns apart from what does not, and net worth never moves', () => {
  assert.match(run.marked.band, /\$3,900\.00 of the ≈\$9,900\.00 in these assets earns for you \(39%\)/);
  assert.match(run.marked.band, /Earns for you two assets ≈ \$3,900\.00 Sample mixer .* Brokerage .* Doesn’t earn one asset ≈ \$6,000\.00 Sample van/);
  assert.doesNotMatch(run.marked.band, /Not marked|Deposit|Checking|Workshop/);
  assert.deepEqual(run.marked.tags, ['yes', 'yes', 'no']);
  assert.deepEqual([run.start.buttons, run.marked.buttons], [3, 0], 'one tap marks it; after that its sheet changes the mark');
  assert.deepEqual(run.net, [950000, 950000]);
  assert.deepEqual(run.asDebt, { band: false, field: false }, 'a debt is not asked about');
});

test('tapping the same mark takes it off, and Undo puts it back', () => {
  assert.equal(run.marked.toast, 'Sample van: doesn’t earn.');
  assert.deepEqual(run.off, { mark: null, toast: 'Sample van: not marked.' });
  assert.equal(run.undone, 'no');
});

test('the split adds up to its parts, the largest first, and one below zero counts as nothing', () => {
  const state = defaultState(NOW);
  const accounts = ['a', 'b', 'c', 'd'].map((id) => makeAccount({ id, source: 'manual', type: 'equipment' }));
  setEarns(state, accounts[0], 'yes', NOW);
  setEarns(state, accounts[1], 'yes', NOW);
  setEarns(state, accounts[2], 'no', NOW);
  const split = earningSplit(state, accounts, (a) => ({ a: 100, b: 250, c: -40, d: 7 })[a.id]);
  assert.deepEqual([split.yes.cents, split.no.cents, split.none.cents, split.total, split.count], [350, 0, 7, 357, 4]);
  assert.deepEqual(split.yes.rows.map((one) => one.account.id), ['b', 'a']);
});

/* ------------------------------------------------------------- the other devices */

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
  return repo;
}

function device(repo, accounts = []) {
  const d = { state: defaultState(NOW), kept: [] };
  d.state.accounts = accounts;
  seedThings(d.state);
  d.mark = (id, value, now) => { d.kept.push(JSON.stringify(d.state)); return setEarns(d.state, d.get(id), value, now); };
  d.undo = () => { const before = d.state; d.state = JSON.parse(d.kept.pop()); restampThings(before, d.state); restampEarning(before, d.state); };
  d.get = (id) => d.state.accounts.find((a) => a.id === id);
  d.says = (id) => earnsOf(d.state, d.get(id));
  const store = {
    state: () => d.state,
    update: (change, past) => { d.kept = d.kept.map((json) => { const copy = JSON.parse(json); past(copy); return JSON.stringify(copy); }); change(d.state); },
  };
  d.round = async (now) => {
    const res = await roundShared(store, repo.transport, () => now);
    assert.equal(checkDoc(d.state), null);
    return res;
  };
  return d;
}

test('a mark reaches the other devices, for a typed asset and for one the bank reports under another id there', async () => {
  const repo = repository();
  const mac = device(repo, [amp(), broker('acc_mac')]);
  const phone = device(repo, [broker('acc_phone')]);
  mac.mark('acc_amp', 'yes', NOW);
  mac.mark('acc_mac', 'no', NOW);
  await mac.round(NOW + 1);
  await phone.round(NOW + 2);
  assert.deepEqual([phone.says('acc_amp'), phone.says('acc_phone')], ['yes', 'no']);
  phone.mark('acc_phone', 'yes', NOW + 3);
  phone.mark('acc_amp', null, NOW + 3);
  await phone.round(NOW + 4);
  await mac.round(NOW + 5);
  assert.deepEqual([mac.says('acc_amp'), mac.says('acc_mac')], [null, 'yes'], 'a mark taken off is taken off everywhere');
  const { writes } = repo;
  for (const d of [mac, phone, mac, phone]) assert.equal((await d.round(NOW + 6)).wrote, false);
  assert.equal(repo.writes, writes, 'nothing is written once they agree');
  assert.doesNotMatch(repo.text, /provider-77|Brokerage/, 'the file names no account the bank reports');
});

test('two devices mark one asset: the later word stands, also when the later device’s clock runs behind', async () => {
  const repo = repository();
  const mac = device(repo, [amp()]);
  const phone = device(repo, [amp()]);
  mac.mark('acc_amp', 'yes', NOW + 500000);
  await mac.round(NOW);
  await phone.round(NOW);
  phone.mark('acc_amp', 'no', NOW);
  await phone.round(NOW);
  await mac.round(NOW);
  assert.deepEqual([mac.says('acc_amp'), phone.says('acc_amp')], ['no', 'no']);
});

test('Undo of a mark reaches the others, and never takes back a mark another device made', async () => {
  const repo = repository();
  const mac = device(repo, [amp(), broker('acc_mac')]);
  const phone = device(repo, [amp(), broker('acc_phone')]);
  mac.mark('acc_amp', 'yes', NOW);
  await mac.round(NOW);
  await phone.round(NOW);
  phone.mark('acc_phone', 'yes', NOW + 1);
  await phone.round(NOW + 1);
  await mac.round(NOW + 2);
  mac.undo();
  assert.deepEqual([mac.says('acc_amp'), mac.says('acc_mac')], [null, 'yes']);
  await mac.round(NOW + 3);
  await phone.round(NOW + 4);
  assert.deepEqual([phone.says('acc_amp'), phone.says('acc_phone')], [null, 'yes']);
});

test('one thing typed on two devices is kept once, with the mark either of them had', () => {
  const state = defaultState(NOW);
  const [kept, other] = [amp(), { ...amp(), id: 'acc_other' }];
  assert.equal(keepEarns(state, kept, other, NOW), false);
  setEarns(state, other, 'yes', NOW);
  assert.equal(keepEarns(state, kept, other, NOW), true);
  assert.equal(earnsOf(state, kept), 'yes');
  setEarns(state, kept, 'no', NOW);
  assert.equal(keepEarns(state, kept, other, NOW), false, 'its own mark stands');
});

test('the file and the saved copy: the section comes back as written, and one that is not a section refuses the file', () => {
  const state = defaultState(NOW);
  state.accounts = [amp()];
  assert.equal(exportShared(state, NOW).earning, undefined, 'nothing marked, nothing written');
  setEarns(state, state.accounts[0], 'yes', NOW);
  const file = exportShared(state, NOW);
  assert.deepEqual(file.earning, { acc_amp: { v: 'yes', at: NOW } });
  assert.ok(sameShared(readSharedFile(fileText(file)), file));
  assert.equal(earnsOf(migrate(JSON.parse(JSON.stringify(state))), state.accounts[0]), 'yes');
  const later = { ...file, earning: { acc_amp: { v: 'sometimes', at: NOW + 5 } } };
  const merged = mergeShared(file, readSharedFile(JSON.stringify(later)));
  assert.equal(merged.earning.acc_amp.v, 'sometimes', 'a later version’s mark is carried');
  for (const bad of [[], 'yes', { a: 'yes' }, { a: { v: 'yes' } }, { a: { v: 'yes', at: -1 } }, { a: { v: 1, at: 1 } }, { a: { v: 'yes', at: 1, more: 1 } }, { 'a b': { v: 'yes', at: 1 } }]) {
    assert.equal(readEarning(bad), null);
    assert.equal(readSharedFile(JSON.stringify({ ...file, earning: bad })), null);
  }
});

test('the merge: either side first, twice, and any grouping of three give the same', () => {
  const cells = [undefined, { v: 'yes', at: 5 }, { v: 'no', at: 5 }, { v: null, at: 5 }, { v: 'no', at: 7 }];
  const of = (cell) => (cell ? { k: cell } : {});
  for (const a of cells) for (const b of cells) {
    assert.deepEqual(mergeEarning(of(a), of(b)), mergeEarning(of(b), of(a)));
    assert.deepEqual(mergeEarning(of(a), of(a)), of(a));
    assert.deepEqual(mergeEarning(of(a), arrivedEarning(of(a), mergeEarning(of(a), of(b)))), mergeEarning(of(a), of(b)));
    for (const c of cells) assert.deepEqual(mergeEarning(mergeEarning(of(a), of(b)), of(c)), mergeEarning(of(a), mergeEarning(of(b), of(c))));
  }
  const many = Object.fromEntries(Array.from({ length: EARNING_CAP + 5 }, (_, i) => ['k' + i, { v: 'yes', at: i }]));
  const kept = boundEarning(many);
  assert.equal(Object.keys(kept).length, EARNING_CAP);
  assert.equal(kept.k0, undefined, 'the oldest go first');
});
