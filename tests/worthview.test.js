/**
 * The views of net worth on the Board (model/worthview.js): the full picture, right now, and the owner's own switches.
 * Every name and figure here is the sample's or invented.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { countsIn, onlyOf, readWorthView, showView, switchesOf, turnSwitch, worthGroup, worthView } from '../js/model/worthview.js';
import { makeLedger } from '../js/model/ledger.js';
import { makeDerived } from '../js/derive.js';
import { buildDemoState, addDemoBrokerage } from '../js/model/demo.js';
import { ACCOUNT_TYPES, checkDoc, defaultState, makeAccount, makeTx, migrate } from '../js/model/schema.js';
import { exportWrap } from '../js/model/wrap.js';
import { exportGlance } from '../js/model/glance.js';
import { addDays } from '../js/model/dates.js';

const helper = fileURLToPath(new URL('./helpers/worthview-board.mjs', import.meta.url));
const run = JSON.parse(execFileSync(process.execPath, [helper], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
const NOW = new Date(2026, 5, 18, 14, 30).getTime();
const copy = (x) => JSON.parse(JSON.stringify(x));

/** The sample with a brokerage, a purchase tapped in, an account its link dropped and an asset revalued a while ago. */
function record() {
  const state = buildDemoState(NOW);
  addDemoBrokerage(state, NOW);
  const today = makeLedger(state, NOW).today;
  state.txs.push(makeTx({ id: 'tx_tapped', source: 'manual', kind: 'spend', flow: 'out', amount: 1234, day: today, at: NOW, accountId: null, category: 'cafe', klass: 'game' }));
  const left = addDays(today, -20);
  const at = NOW - 20 * 86400000;
  state.accounts.push(makeAccount({ id: 'acc_left', source: 'bank', type: 'savings', name: 'Closed Savings', balance: 70000, asOf: at, gone: { at: NOW - 86400000, by: 'feed' } }));
  state.accounts.push(makeAccount({ id: 'acc_mixer', source: 'manual', type: 'equipment', name: 'Sample mixer', balance: 250000, asOf: NOW, basis: 'estimate',
    history: [{ day: addDays(today, -50), balance: 300000, note: '' }, { day: left, balance: 250000, note: '' }] }));
  state.accounts.push(makeAccount({ id: 'acc_hidden', source: 'bank', type: 'checking', name: 'Not mine', balance: 999999, asOf: NOW, hidden: true }));
  return { state, today };
}

test('every type of account has a group, and investments stand apart from equipment', () => {
  for (const type of Object.keys(ACCOUNT_TYPES)) assert.ok(['cash', 'investment', 'things', 'card', 'debt'].includes(worthGroup(type)), type);
  assert.equal(worthGroup('investment'), 'investment');
  assert.equal(worthGroup('equipment'), 'things');
  assert.equal(worthGroup('toString'), null);
});

test('the choice as kept is checked: anything unreadable is the full picture with every switch on', () => {
  for (const bad of [undefined, null, 5, 'x', [], {}, { mode: 'other' }, { mode: 7, groups: 'x', items: [1] }]) {
    const view = readWorthView({ worthView: bad });
    assert.deepEqual([view.mode, view.groups, view.items, view.accrued], ['full', {}, {}, true]);
  }
  const view = readWorthView({ worthView: { mode: 'custom', groups: { things: false, cash: true, nope: false }, items: { a: false, b: 'no' }, accrued: false } });
  assert.deepEqual([view.mode, view.groups, view.items, view.accrued], ['custom', { things: false }, { a: false }, false]);
});

test('a record from before the views opens on the full picture, and the choice survives a copy', () => {
  const state = defaultState(NOW);
  delete state.settings.worthView;
  assert.equal(readWorthView(migrate(state).settings).mode, 'full');
  const { state: full } = record();
  full.settings.worthView = turnSwitch(full.settings, 'account:acc_mixer', false, full.accounts);
  const back = migrate(copy(full));
  assert.equal(checkDoc(back), checkDoc(full));
  assert.deepEqual(back.settings.worthView, { mode: 'custom', groups: {}, items: { acc_mixer: false }, accrued: true });
});

test('two halves of the record add up to the whole, on every day and now, to the cent', () => {
  const { state, today } = record();
  const ledger = makeLedger(state, NOW);
  const from = addDays(today, -89);
  const whole = ledger.closes(from, today);
  const p = ledger.position();
  const ids = state.accounts.filter((a) => !a.hidden).map((a) => a.id);
  for (let mask = 0; mask < 2 ** ids.length; mask += 3) {
    const a = { counts: (x) => (mask >> ids.indexOf(x.id)) & 1, accrued: true, tapped: false };
    const b = { counts: (x) => !a.counts(x), accrued: false, tapped: true };
    const [one, two] = [ledger.closesOf(a, from, today), ledger.closesOf(b, from, today)];
    whole.forEach((close, i) => {
      assert.equal(one[i].bank + two[i].bank, close.bank, close.day);
      assert.ok(Math.abs(one[i].smooth + two[i].smooth - close.smooth) < 1e-6, close.day);
      assert.equal(one[i].reval + two[i].reval, close.reval, close.day);
      assert.equal(one[i].partial, close.partial);
    });
    const [now, other] = [ledger.positionOf(a), ledger.positionOf(b)];
    for (const key of ['cash', 'cards', 'liquid', 'investments', 'slowAssets', 'loans', 'assets', 'liabilities', 'bank']) assert.equal(now[key] + other[key], p[key], key);
    assert.ok(Math.abs(now.live + other.live - p.live) < 1e-6);
    assert.equal(now.assets - now.liabilities, now.bank);
    assert.equal(one[one.length - 1].bank, now.bank, 'the chart ends where the figure stands');
  }
  assert.deepEqual(ledger.position(), p, 'asking for a view leaves the record’s own position as it was');
});

test('with nothing counted every day is zero, with everything counted it is the record', () => {
  const { state, today } = record();
  const ledger = makeLedger(state, NOW);
  const from = addDays(today, -120);
  for (const row of ledger.closesOf({ counts: () => false, accrued: false, tapped: false }, from, today)) assert.deepEqual([row.bank, row.smooth, row.reval], [0, 0, 0], row.day);
  const all = ledger.closesOf({ counts: () => true, accrued: true, tapped: true }, from, today);
  ledger.closes(from, today).forEach((close, i) => { for (const key of ['day', 'bank', 'smooth', 'reval', 'partial']) assert.equal(all[i][key], close[key], key); });
});

test('right now is cash and investments minus the cards, less what is marked and on its way', () => {
  const { state } = record();
  state.settings.worthView = showView(state.settings, 'now');
  const { position: p, worthView: v } = makeDerived(state, NOW);
  assert.equal(v.position.bank, p.cash + p.investments + p.cards);
  assert.equal(v.position.live, p.cash + p.investments + p.cards - p.provisional + p.provisionalIn);
  assert.ok(p.provisional > 0 && p.smoothing);
  assert.equal(v.position.rate, 0);
  assert.deepEqual([v.position.slowAssets, v.position.loans], [0, 0]);
  assert.equal(v.partial, true);
  assert.deepEqual(v.left.map((one) => one.account.id).sort(), ['acc_demoequip', 'acc_demoloan0', 'acc_mixer']);
});

test('a view changes nothing the record is kept by', () => {
  const { state, today } = record();
  const read = (s) => {
    const d = makeDerived(s, NOW);
    return JSON.stringify([d.position, d.clock, d.edge, d.recent(60), d.retention(), d.pace(30), d.projection, d.assessment, d.notes, d.reserve, d.cardsNow,
      d.month(today.slice(0, 7)), exportWrap(s, NOW, {}), exportGlance(s, NOW, {})]);
  };
  const before = read(state);
  for (const change of [(s) => showView(s, 'now'), (s) => turnSwitch(s, 'group:cash', false, state.accounts), (s) => turnSwitch(s, 'accrued', false, state.accounts), (s) => showView(s, 'full')]) {
    state.settings.worthView = change(state.settings);
    assert.equal(read(state), before);
  }
});

test('a group’s switch moves what is in it, an account’s only itself, and something added later follows its group', () => {
  const { state } = record();
  const s = state.settings;
  const on = (id) => countsIn(switchesOf(readWorthView(s)), state.accounts.find((a) => a.id === id));
  const turn = (what, value) => { s.worthView = turnSwitch(s, what, value, state.accounts); };
  turn('group:things', false);
  assert.deepEqual([on('acc_demoequip'), on('acc_mixer'), on('acc_demoloan0')], [false, false, true]);
  turn('account:acc_mixer', true);
  assert.deepEqual([on('acc_demoequip'), on('acc_mixer')], [false, true]);
  state.accounts.push(makeAccount({ id: 'acc_new', source: 'manual', type: 'vehicle', name: 'Van', balance: 100, asOf: NOW }));
  assert.equal(on('acc_new'), false);
  turn('group:things', true);
  assert.deepEqual([on('acc_demoequip'), on('acc_mixer'), on('acc_new'), s.worthView.items], [true, true, true, {}]);
  turn('account:acc_new', false);
  state.accounts.pop();
  turn('group:cash', false);
  assert.deepEqual(s.worthView, { mode: 'custom', groups: { cash: false }, items: {}, accrued: true }, 'the switch of an account that is gone goes with it');
  for (const odd of ['group:nope', 'account:nope', 'nonsense', '']) assert.deepEqual(turnSwitch(s, odd, false, state.accounts), s.worthView);
});

test('custom begins as the view it is first opened from, and keeps its switches while another is shown', () => {
  assert.deepEqual(showView({}, 'custom'), { mode: 'custom', groups: {}, items: {}, accrued: true });
  const now = { worthView: showView({}, 'now') };
  const custom = showView(now, 'custom');
  assert.deepEqual(custom, { mode: 'custom', groups: { things: false, debt: false }, items: {}, accrued: false });
  const s = { worthView: { mode: 'custom', groups: { cash: false }, items: {}, accrued: true } };
  s.worthView = showView(s, 'now');
  s.worthView = showView(s, 'custom');
  assert.deepEqual(s.worthView, { mode: 'custom', groups: { cash: false }, items: {}, accrued: true });
});

test('moves marked ahead of the bank count while cash or a card does', () => {
  const { state } = record();
  const counted = makeDerived(state, NOW).counted;
  const off = (groups) => onlyOf({ groups, items: {}, accrued: true }, counted).tapped;
  assert.deepEqual([off({}), off({ cash: false }), off({ cash: false, card: false })], [true, true, false]);
});

test('nothing to leave out: right now is the full picture itself', () => {
  const state = defaultState(NOW);
  state.accounts.push(makeAccount({ id: 'a', source: 'bank', type: 'checking', name: 'Checking', balance: 5000, asOf: NOW }));
  state.settings.worthView = showView(state.settings, 'now');
  const ledger = makeLedger(state, NOW);
  const v = worthView(state.settings, ledger, state.accounts);
  assert.equal(v.partial, false);
  assert.equal(v.position, ledger.position());
});

/* -------------------------------------------------------------- on the screen */

const amounts = (line) => [...line.matchAll(/([+−])\$([\d,]+\.\d\d)/g)].map((m) => (m[1] === '−' ? -1 : 1) * Math.round(Number(m[2].replace(/,/g, '')) * 100));
const after = (line, words) => { const m = new RegExp(words + ' ≈?([−]?)\\$([\\d,]+\\.\\d\\d)').exec(line); return (m[1] ? -1 : 1) * Math.round(Number(m[2].replace(/,/g, '')) * 100); };

test('the page: each view shows its figure, its own switch pressed, and the same everything else', () => {
  assert.equal(run.error, undefined);
  const { position: p } = run;
  const now = p.cash + p.cards + p.investments;
  assert.deepEqual([run.first.value, run.first.pressed, run.first.line], [p.live, ['full'], null]);
  assert.deepEqual([run.now.value, run.now.pressed, run.now.rate], [now, ['now'], 0]);
  assert.deepEqual([run.equipOn.value, run.debtOn.value, run.allOn.value, run.noneOn.value], [now + p.slowAssets, now + p.slowAssets + p.loans, p.live, 0]);
  for (const key of ['now', 'custom', 'equipOn', 'debtOn', 'allOn', 'noneOn', 'reset', 'back']) {
    assert.equal(run[key].rest, run.first.rest, key + ': the rest of the page');
    assert.equal(run[key].material, run.first.material, key + ': the balance sheet');
    assert.equal(run[key].broken, false);
    assert.equal(run[key].points, run.first.points);
    assert.ok(Math.abs(run[key].lastPoint.smooth - run[key].value) < 1, key + ': the chart ends at the figure');
  }
});

test('the page: while something is out it says so, and what is out adds up to the full picture', () => {
  for (const key of ['now', 'nowFinance', 'custom', 'equipOn', 'debtOn', 'noneOn']) {
    const { line, value, label } = run[key];
    assert.match(line, /^Not your full net worth\./, key);
    assert.match(label, /not your full net worth/);
    const [pieces, total] = line.split('Left out, all together:');
    const out = amounts(pieces);
    assert.equal(out.reduce((n, x) => n + x, 0), amounts(total)[0], key);
    assert.equal(value + amounts(total)[0], after(total, 'full picture'), key);
  }
  for (const key of ['first', 'allOn', 'reset', 'back']) assert.equal(run[key].line, null);
});

test('the switches: custom takes over what right now left out, and the choice outlives an Undo of something else', () => {
  assert.deepEqual(run.nowKept, { mode: 'now' });
  assert.deepEqual(run.customKept, { mode: 'custom', groups: { things: false, debt: false }, items: {}, accrued: false });
  assert.deepEqual(run.backKept, { mode: 'full', groups: { cash: false }, items: {}, accrued: true });
  assert.deepEqual(run.afterUndo, { mode: 'now', byes: 2 });
  for (const text of [run.sheet, run.sheetFinance, run.allOnSheet]) assert.doesNotMatch(text, /undefined|NaN|\[object/);
  const checked = (text) => [...text.matchAll(/data-what="([^"]+)"([^>]*)>/g)].filter((m) => / checked/.test(m[2])).map((m) => m[1].split(':').slice(0, 1).concat(m[1].startsWith('group') ? m[1].split(':')[1] : []).join(':'));
  assert.deepEqual(checked(run.sheet), ['group:cash', 'account', 'account', 'group:investment', 'group:card']);
  assert.equal(checked(run.allOnSheet).length, 8);
  assert.match(run.sheet, /Turn everything on/);
  assert.doesNotMatch(run.allOnSheet, /Turn everything on/);
});
