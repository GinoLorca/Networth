/**
 * The glance (ARCHITECTURE 3.12): the Board's three headline figures as glance/<device>.json, the switch glance/on.json,
 * and the transport's paths. The record is the app's own sample; owners, keys and devices are invented.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { GLANCE_FORMAT, exportGlance, glanceOn } from '../js/model/glance.js';
import { makeLedger } from '../js/model/ledger.js';
import { buildDemoState } from '../js/model/demo.js';
import { addDays, diffDays, gameDayStartMs, isYmd } from '../js/model/dates.js';
import { repoFileUrl } from '../js/github.js';

const NOW = new Date(2026, 10, 18, 10, 30).getTime();
const DEVICE = 'Abcdefgh_ijkl-01';
const OWNER = 'example-owner';

function sample() {
  return buildDemoState(NOW);
}

test('the file holds the Board figures and nothing else', () => {
  const state = sample();
  const file = exportGlance(state, NOW, DEVICE);
  assert.deepEqual(Object.keys(file).sort(), ['cash', 'dataAt', 'day', 'device', 'format', 'payday', 'worth', 'writtenAt']);
  assert.deepEqual(Object.keys(file.worth).sort(), ['cents', 'live', 'perDay']);
  assert.deepEqual(Object.keys(file.cash).sort(), ['approx', 'cents', 'lastsTo', 'trouble']);
  assert.deepEqual(Object.keys(file.payday).sort(), ['awaited', 'later', 'next']);
  assert.equal(file.format, GLANCE_FORMAT);
  assert.equal(file.device, DEVICE);
  assert.equal(file.writtenAt, new Date(NOW).toISOString());

  const ledger = makeLedger(state, NOW);
  const pos = ledger.position();
  const clock = ledger.clock();
  assert.equal(file.day, ledger.today);
  const live = !!(pos.smoothing || pos.provisional > 0 || pos.provisionalIn > 0);
  assert.equal(file.worth.live, live);
  if (live) {
    const share = (NOW - gameDayStartMs(file.day, state.settings.rolloverHour)) / (gameDayStartMs(addDays(file.day, 1), state.settings.rolloverHour) - gameDayStartMs(file.day, state.settings.rolloverHour));
    assert.ok(Math.abs(file.worth.cents + file.worth.perDay * share - pos.live) <= 1, 'the figure the Board shows first, from the start of the day on');
  } else {
    assert.equal(file.worth.cents, Math.round(pos.bank));
    assert.equal(file.worth.perDay, 0);
  }
  assert.equal(file.cash.cents, Math.round(clock.cash));
  assert.equal(file.cash.trouble, clock.trouble);
  assert.equal(file.payday.next, clock.nextPayday);
  assert.equal(file.payday.awaited, clock.payAwaited);
  if (clock.runwayDays === null) assert.equal(file.cash.lastsTo, null);
  else assert.equal(diffDays(file.day, file.cash.lastsTo), clock.runwayDays, 'a date, the runway days on from today');
});

test('amounts are whole cents and days are days', () => {
  const file = exportGlance(sample(), NOW, DEVICE);
  assert.ok(Number.isInteger(file.worth.cents));
  assert.ok(Number.isInteger(file.cash.cents));
  for (const day of [file.day, file.cash.lastsTo, file.payday.next, file.payday.awaited, ...file.payday.later]) {
    assert.ok(day === null || isYmd(day), String(day));
  }
});

test('the later paydays follow the next one, in order, at most 3', () => {
  const file = exportGlance(sample(), NOW, DEVICE);
  assert.ok(file.payday.next, 'the sample has a pay stream');
  assert.ok(file.payday.later.length >= 1 && file.payday.later.length <= 3);
  let prev = file.payday.next;
  for (const day of file.payday.later) {
    assert.ok(day > prev, day + ' after ' + prev);
    prev = day;
  }
});

test('no merchant, account name, account id or institution reaches the file', () => {
  const state = sample();
  const text = JSON.stringify(exportGlance(state, NOW, DEVICE));
  const names = new Set();
  for (const a of state.accounts || []) for (const k of ['id', 'name', 'nickname', 'institution', 'org', 'connId']) if (typeof a[k] === 'string' && a[k].length > 2) names.add(a[k]);
  for (const t of (state.transactions || []).slice(0, 400)) for (const k of ['merchant', 'description', 'payee']) if (typeof t[k] === 'string' && t[k].length > 3) names.add(t[k]);
  for (const s of state.streams || []) if (typeof s.name === 'string' && s.name.length > 2) names.add(s.name);
  assert.ok(names.size > 10, 'the sample has names to look for');
  for (const name of names) assert.ok(!text.includes(name), 'leaked: ' + name);
});

test('the content changes only with the record and the day, not with the time it is written', () => {
  const state = sample();
  const a = exportGlance(state, NOW, DEVICE);
  assert.ok(a.worth.live && a.worth.perDay !== 0, 'the sample accrues: the live figure moves through the day');
  const strip = (f) => ({ ...f, writtenAt: null });
  for (const later of [1000, 60 * 1000, 5 * 60 * 1000, 3600 * 1000, 8 * 3600 * 1000]) {
    const b = exportGlance(state, NOW + later, DEVICE);
    assert.notEqual(a.writtenAt, b.writtenAt);
    assert.deepEqual(strip(a), strip(b), later + ' ms later');
  }
});

test('no payday: next null, later empty', () => {
  const state = sample();
  state.streams = [];
  const file = exportGlance(state, NOW, DEVICE);
  assert.equal(file.payday.next, null);
  assert.deepEqual(file.payday.later, []);
  assert.equal(file.payday.awaited, null);
});

test('the approx flag is passed through as a boolean', () => {
  assert.equal(exportGlance(sample(), NOW, DEVICE, { cashApprox: true }).cash.approx, true);
  assert.equal(exportGlance(sample(), NOW, DEVICE).cash.approx, false);
});

test('glance/on.json turns it on only in its format', () => {
  assert.equal(glanceOn('{"format":"glance-on/1"}'), true);
  assert.equal(glanceOn('{ "format": "glance-on/1", "note": "x" }\n'), true);
  assert.equal(glanceOn(null), false, 'no file');
  assert.equal(glanceOn(''), false);
  assert.equal(glanceOn('{"format":"glance-on/2"}'), false);
  assert.equal(glanceOn('["glance-on/1"]'), false);
  assert.equal(glanceOn('not json'), false);
  assert.equal(glanceOn('{"format":"glance-on/1","pad":"' + 'x'.repeat(2000) + '"}'), false, 'too large');
});

test('the transport reaches glance/ files and no other new place', () => {
  assert.match(repoFileUrl(OWNER, 'glance/' + DEVICE + '.json'), /\/repos\/example-owner\/networth-data\/contents\/glance\/Abcdefgh_ijkl-01\.json$/);
  assert.match(repoFileUrl(OWNER, 'glance/on.json'), /contents\/glance\/on\.json$/);
  for (const bad of ['glance/../x.json', 'glance/a/b.json', 'glance.json', 'glances/a.json', 'networth-shared.json', 'glance/a.txt']) {
    assert.throws(() => repoFileUrl(OWNER, bad), bad);
  }
});

test('the glance commits say so, the wrap keeps its own message', () => {
  const src = readFileSync(new URL('../js/github.js', import.meta.url), 'utf8');
  assert.match(src, /'Networth: glance'/);
  assert.match(src, /'Networth: nightly wrap'/);
});

test('the glance never touches the shared file', () => {
  for (const f of ['../js/glance.js', '../js/model/glance.js']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.ok(!/networth-shared|writeShared|readShared/.test(src), f);
  }
});

test('the lasts-to date is the runway on from the day', () => {
  const state = sample();
  const file = exportGlance(state, NOW, DEVICE);
  const runway = makeLedger(state, NOW).clock().runwayDays;
  if (runway !== null) assert.equal(file.cash.lastsTo, addDays(file.day, runway));
});
