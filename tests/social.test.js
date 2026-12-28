/**
 * Social & going out: a dinner, a bar, a date. It is in all spending and never in the daily round, one purchase can be
 * moved there without moving the place, and it reaches the owner's other devices while one of them still runs a build
 * that does not know it. Every merchant and figure here is invented.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { CATEGORIES, checkDoc, defaultState, klassOf, makeRecurring } from '../js/model/schema.js';
import { addProvisional, mergeFeed } from '../js/model/merge.js';
import { refresh } from '../js/model/detect.js';
import { classify, learnRule } from '../js/model/classify.js';
import { makeLedger } from '../js/model/ledger.js';
import { moveQueue } from '../js/model/flows.js';
import { mergeCorrections, noteMove, seedCorrections } from '../js/model/corrections.js';
import { noteAdded, noteTarget, seedFlows } from '../js/model/flowsection.js';
import { fileText, readSharedFile, roundShared, sameShared } from '../js/model/share.js';
import { SECTION, STAND_IN, fromStandIns, withStandIns } from '../js/model/newcats.js';

const DAY_MS = 86400000;
const NOW = new Date(2026, 10, 14, 15, 0).getTime(); // Saturday 14 November 2026
const root = fileURLToPath(new URL('..', import.meta.url));
/** The build before the category. */
const BEFORE = '5f11d81';
const clone = (x) => JSON.parse(JSON.stringify(x));

const dateOnly = (day) => { const [y, m, d] = day.split('-').map(Number); return Date.UTC(y, m - 1, d) / 1000; };
const row = (extId, amount, day, description, mcc = null) => ({ extId, amount, posted: dateOnly(day), at: null, pending: false, description, payee: '', memo: '', mcc });
const LUNCH = row('R-1110', -1400, '2026-11-10', 'FERNLEAF RESTAURANT');
const DINNER = row('R-1112', -8600, '2026-11-12', 'FERNLEAF RESTAURANT');
const ROWS = [
  row('OLD', -900, '2026-08-01', 'QUARRY CAFE 0042'), row('CAFE', -500, '2026-11-12', 'QUARRY CAFE 0042'),
  LUNCH, DINNER, row('GRO', -5200, '2026-11-11', 'SPRUCE GROCERY'),
];
const feed = (rows, at = NOW) => ({
  src: 'simplefin', fetchedAt: at, fromMs: at - 200 * DAY_MS, toMs: at, errors: [],
  accounts: [{ extId: 'ACT-CHK-7', connId: 'CON-1', institution: 'Example Bank', name: 'Main Checking', currency: 'USD',
    balance: 812345, available: 812345, asOf: at - 3600000, txs: rows }],
});

/** The app's own modules, or an earlier build's, as one set. */
const HERE = { defaultState, mergeFeed, refresh, learnRule, noteMove, roundShared, seedCorrections, seedFlows, checkDoc };

function repoOf() {
  const repo = { text: null, sha: null, n: 0, writes: 0 };
  repo.transport = {
    read: async () => ({ text: repo.text, sha: repo.sha }),
    write: async (text, sha) => { assert.equal(sha, repo.sha); repo.text = text; repo.sha = 's' + (++repo.n); repo.writes += 1; return {}; },
  };
  return repo;
}

function device(repo, app = HERE, rows = ROWS) {
  const d = { app, state: app.defaultState(NOW - 200 * DAY_MS) };
  app.mergeFeed(d.state, feed(rows), NOW);
  app.refresh(d.state, NOW);
  app.seedCorrections(d.state);
  app.seedFlows(d.state, NOW);
  d.round = async (at) => {
    const res = await d.app.roundShared({ state: () => d.state, stale: () => false, update: (now) => now(d.state) }, repo.transport, () => at);
    assert.equal(d.app.checkDoc(d.state), null);
    return res;
  };
  d.row = (extId) => d.state.txs.find((tx) => tx.ext && tx.ext.id === extId);
  d.file = (extId, category, at, onlyThis = true) => {
    d.app.learnRule(d.state, d.row(extId).id, { category }, { onlyThis });
    d.app.noteMove(d.state, d.row(extId).id, at);
    d.app.refresh(d.state, at);
  };
  d.seen = (extId) => [d.row(extId).category, d.row(extId).klass];
  return d;
}

/** The build before the category, from git; null where there is none (a copy without its history). */
async function oldBuild() {
  let dir = null;
  try {
    dir = mkdtempSync(join(tmpdir(), 'networth-old-'));
    writeFileSync(join(dir, 'old.tar'), execFileSync('git', ['archive', '--format=tar', BEFORE, 'js'], { cwd: root, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }));
    execFileSync('tar', ['-xf', join(dir, 'old.tar'), '-C', dir]);
  } catch {
    if (dir) rmSync(dir, { recursive: true, force: true });
    return null;
  }
  const from = (file) => import(pathToFileURL(join(dir, 'js', 'model', file)).href);
  const parts = await Promise.all(['schema.js', 'merge.js', 'detect.js', 'classify.js', 'corrections.js', 'flowsection.js', 'share.js'].map(from));
  return { app: Object.assign({}, ...parts), done: () => rmSync(dir, { recursive: true, force: true }) };
}

const read = (description, mcc = null) => classify({ description, amount: 3000, flow: 'out', accountType: 'credit_card', mcc }, { rules: [] });

/* ------------------------------------------------------------ what it is */

test('the category is an extra: in the spending, never a stop, and its stand-in is of the same class', () => {
  assert.equal(CATEGORIES.social.label, 'Social & going out');
  assert.equal(klassOf('social'), 'want');
  assert.ok(!CATEGORIES.social.stop);
  for (const [category, old] of Object.entries(STAND_IN)) assert.equal(klassOf(category), klassOf(old), category + ' scores a day as ' + old + ' does');
});

test('a bar goes there by its own words or its code; a restaurant, a counter of food and anything else with "bar" in it stay', () => {
  for (const name of ['THE COPPER PUB', 'TST* MOSSY TAVERN', 'JUNIPER BREWERY', 'OAK BAR NEW YORK NY', 'LOW LIGHT COCKTAIL LOUNGE', 'WINE BAR 9', 'NIGHTCLUB X']) {
    assert.deepEqual([read(name).category, read(name).klass], ['social', 'want'], name);
  }
  assert.equal(read('XYZZY 42', '5813').category, 'social');
  for (const name of ['FERNLEAF RESTAURANT', 'SALAD BAR 22', 'FERN BAR & GRILL', 'SUSHI BAR KO', 'BAR EXAM PREP', 'STATE BAR ASSOC']) assert.equal(read(name).category, 'eating_out', name);
  assert.equal(read('XYZZY 42', '5812').category, 'eating_out');
  assert.equal(read('JUICE BAR').category, 'cafe');
  assert.equal(read('QUARRY WINES').category, 'entertainment');
  assert.equal(read('BARBER SHOP').category, 'personal_care');
});

test('one dinner moved: the day no longer counts it, the total does, and other visits to the place stay', () => {
  const d = device(repoOf());
  const look = () => {
    const ledger = makeLedger(d.state, NOW);
    return { dinner: ledger.round('2026-11-12').conv, lunch: ledger.round('2026-11-10').conv,
      total: ledger.spendingByCategory('2026-11-10', '2026-11-12').reduce((sum, one) => sum + one.amount, 0) };
  };
  assert.deepEqual(look(), { dinner: 9100, lunch: 1400, total: 15700 });
  d.file('R-1112', 'social', NOW);
  assert.deepEqual(look(), { dinner: 500, lunch: 1400, total: 15700 });
  assert.deepEqual([d.seen('R-1112'), d.seen('R-1110')], [['social', 'want'], ['eating_out', 'game']]);
  assert.equal(d.state.settings.rules.length, 0, 'the place itself is not filed');
  // a later visit is a meal like any other
  mergeFeed(d.state, feed([...ROWS, row('R-1113', -1600, '2026-11-13', 'FERNLEAF RESTAURANT')]), NOW);
  refresh(d.state, NOW);
  assert.deepEqual(d.seen('R-1113'), ['eating_out', 'game']);
});

test('the queue offers it beside a restaurant\'s own guess', () => {
  const d = device(repoOf());
  const item = moveQueue(d.state, NOW).items.find((one) => one.guess === 'eating_out');
  assert.deepEqual(item.chips.slice(0, 2), ['eating_out', 'social']);
  assert.ok(item.chips.length <= 4 && new Set(item.chips).size === item.chips.length);
});

test('a night out tapped in before the bank reports it: the bank\'s row takes it, that row alone, and it reaches the other device', async () => {
  const repo = repoOf();
  const a = device(repo, HERE, ROWS.filter((one) => one !== DINNER));
  const b = device(repo);
  const said = addProvisional(a.state, { amount: 8600, merchant: a.row('R-1110').merchant, mkey: a.row('R-1110').mkey, category: 'social', day: '2026-11-12' }, NOW);
  assert.equal(said.klass, 'want');
  mergeFeed(a.state, feed(ROWS), NOW);
  refresh(a.state, NOW);
  assert.equal(said.matchId, a.row('R-1112').id);
  assert.deepEqual([a.seen('R-1112'), a.seen('R-1110')], [['social', 'want'], ['eating_out', 'game']]);
  await a.round(NOW + 1000);
  await b.round(NOW + 2000);
  assert.deepEqual([b.seen('R-1112'), b.seen('R-1110')], [['social', 'want'], ['eating_out', 'game']]);
  // a row the owner filed keeps what they said
  const c = device(repoOf(), HERE, ROWS.filter((one) => one !== DINNER));
  c.file('R-1110', 'groceries', NOW, false);
  addProvisional(c.state, { amount: 500, merchant: c.row('CAFE').merchant, mkey: c.row('CAFE').mkey, day: '2026-11-13' }, NOW);
  mergeFeed(c.state, feed([...ROWS, row('CAFE-2', -500, '2026-11-13', 'QUARRY CAFE 0042')]), NOW);
  assert.deepEqual(c.seen('CAFE-2'), ['cafe', 'game'], 'a cafe tapped in changes no category');
});

test('the sheets: picking it from a daily stop starts at this purchase alone, says so, and saves; the purchase check has its chip', () => {
  const out = JSON.parse(execFileSync(process.execPath, [join(root, 'tests/helpers/social-sheets.mjs')], { encoding: 'utf8' }));
  assert.deepEqual(out.guess, ['eating_out', 'game']);
  assert.ok(out.offered, 'first of the extras');
  assert.deepEqual(out.start, { klass: 'game', scope: 'all', help: false });
  assert.deepEqual(out.groceries, { klass: 'need', scope: 'all', help: false }, 'another category keeps the whole merchant');
  assert.deepEqual(out.social, { klass: 'want', scope: 'one', help: true });
  assert.deepEqual([out.saved.one, out.saved.other, out.saved.rules], [['social', 'want'], ['eating_out', 'game'], 0]);
  assert.equal(out.saved.toast.action, 'Undo');
  assert.deepEqual(out.reopened, { help: true, scope: 'one' });
  assert.deepEqual(out.chip, { pressed: true, text: true });
});

/* ------------------------------------------------------- between devices */

/** A device that said it everywhere it can be said: one row, a whole merchant, a target, a line by hand. */
function saidEverywhere(repo) {
  const a = device(repo);
  a.file('R-1112', 'social', NOW);
  a.file('CAFE', 'social', NOW, false);
  noteTarget(a.state, 'social', 20000, NOW);
  const line = makeRecurring({ name: 'Juniper Social Club', mkey: 'juniper social club', amount: 2500, cadence: 'monthly', anchor: '2026-11-20', category: 'social', source: 'manual', since: '2026-11-14' });
  a.state.recurring.push(line);
  noteAdded(a.state, line, NOW);
  return a;
}

test('the file names it only in a section of its own, and reads back the same', async () => {
  const repo = repoOf();
  const a = saidEverywhere(repo);
  await a.round(NOW + 1000);
  const raw = JSON.parse(repo.text);
  assert.deepEqual(Object.keys(raw[SECTION].cells).map((key) => key.split('/')[0]).sort(), ['added', 'moves', 'moves', 'out']);
  assert.deepEqual(raw[SECTION].targets, { social: { v: 20000, at: NOW } });
  const rest = clone(raw);
  delete rest[SECTION];
  assert.ok(!JSON.stringify(rest).includes('"social"'), 'an older build meets no name it does not know');
  const file = readSharedFile(repo.text);
  assert.ok(file && sameShared(readSharedFile(fileText(file)), file));
  assert.equal(file.flows.targets.social.v, 20000);
  assert.ok(Object.values(file.flows.added).some((cell) => cell.v.category === 'social'));
  await a.round(NOW + 2000);
  assert.equal(repo.writes, 1, 'nothing is written again');
  const b = device(repo);
  await b.round(NOW + 3000);
  assert.deepEqual([b.seen('R-1112'), b.seen('CAFE'), b.state.settings.targets.social], [['social', 'want'], ['social', 'want'], 20000]);
  assert.equal(repo.writes, 1);
});

test('a file with no such category is written as before; a section that is not one refuses the file', () => {
  const plain = { v: 1, app: 'networth', savedAt: 5, byHand: {}, flows: { targets: { shopping: { v: 100, at: 5 } } } };
  assert.ok(!fileText(plain).includes(SECTION));
  const file = withStandIns({ ...plain, flows: { targets: { social: { v: 100, at: 5 } } } });
  assert.equal(file.flows, undefined);
  assert.deepEqual(readSharedFile(JSON.stringify(file)).flows.targets, { social: { v: 100, at: 5 } });
  for (const bad of [[], 'x', { cells: [] }, { targets: 3 }, { targets: { social: { v: -4, at: 5 } } }, { targets: { social: 'x' } }]) {
    assert.equal(readSharedFile(JSON.stringify({ ...plain, [SECTION]: bad })), null, JSON.stringify(bad));
  }
  // a category of a later build is not known here either: its stand-in stands, and the file is read
  assert.ok(readSharedFile(JSON.stringify({ ...plain, [SECTION]: { cells: { 'moves/i0000000000000': { v: 'later', at: 5 } }, targets: { later: { v: 1, at: 5 } } } })));
  assert.deepEqual(fromStandIns(plain), plain);
});

test('two cells of one stamp: the category wins over its stand-in, in any order, and against a third as an older build settles it', () => {
  const rule = (v) => ({ rules: { p0123456789abc: { category: { v, at: 7 } } }, moves: {}, streams: {} });
  const won = (...list) => list.map(rule).reduce((x, y) => mergeCorrections(x, y)).rules.p0123456789abc.category.v;
  const names = ['social', 'entertainment', 'gifts', 'eating_out'];
  assert.equal(won('social', 'entertainment'), 'social');
  assert.equal(won('entertainment', 'social'), 'social');
  assert.equal(won('social', 'gifts'), 'social', 'as entertainment comes before gifts');
  assert.equal(won('social', 'eating_out'), 'eating_out');
  for (const p of names) for (const q of names) for (const r of names) assert.equal(won(p, q, r), won(r, q, p), [p, q, r].join());
});

test('a device still on the build before it: reads the file, shows it as Entertainment, writes it back whole, and takes it once updated', async (t) => {
  const old = await oldBuild();
  if (!old) { t.skip('no git, or a copy without that build'); return; }
  try {
    const repo = repoOf();
    const b = device(repo, old.app);
    b.file('R-1112', 'groceries', NOW - 60000); // an earlier choice of its own, which the later one replaces
    await b.round(NOW - 50000);
    const a = saidEverywhere(repo);
    await a.round(NOW + 1000);
    await b.round(NOW + 2000);
    assert.deepEqual([b.seen('R-1112'), b.seen('CAFE')], [['entertainment', 'want'], ['entertainment', 'want']], 'the day scores the same there');
    const writes = repo.writes;
    await a.round(NOW + 3000);
    await b.round(NOW + 4000);
    await a.round(NOW + 5000);
    assert.equal(repo.writes, writes, 'the two never write in turn');

    // the old build writes the file itself: nothing of the category is lost
    b.file('GRO', 'household', NOW + 6000);
    await b.round(NOW + 7000);
    assert.equal(repo.writes, writes + 1);
    await a.round(NOW + 8000);
    assert.deepEqual([a.seen('R-1112'), a.seen('CAFE'), a.seen('GRO'), a.state.settings.targets.social], [['social', 'want'], ['social', 'want'], ['household', 'need'], 20000]);
    assert.ok(a.state.recurring.some((rec) => rec.category === 'social'));

    // it changes one of them: its later choice stands on both
    b.file('CAFE', 'gifts', NOW + 9000, false);
    await b.round(NOW + 10000);
    await a.round(NOW + 11000);
    assert.equal(a.row('CAFE').category, 'gifts');

    // it updates: its own record, which holds the stand-in, takes the category at the next round
    b.app = HERE;
    await b.round(NOW + 12000);
    assert.deepEqual([b.seen('R-1112'), b.state.settings.targets.social], [['social', 'want'], 20000]);
    assert.ok(b.state.recurring.some((rec) => rec.category === 'social'));
    const settled = repo.writes;
    await a.round(NOW + 13000);
    await b.round(NOW + 14000);
    assert.equal(repo.writes, settled);
    assert.deepEqual(a.seen('R-1112'), ['social', 'want']);
  } finally {
    old.done();
  }
});
