/**
 * The glance on the device (ARCHITECTURE 3.12, js/glance.js): nothing is written unless sharing is on and
 * glance/on.json is there. The record is the app's own sample; the device id is invented.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

// the few globals a browser has, before js/glance.js (which reads the store) is loaded; this file runs in a process of its own
const noop = () => {};
const el = () => ({ setAttribute: noop, getAttribute: () => null, addEventListener: noop, removeEventListener: noop, appendChild: noop,
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false }, style: {}, dataset: {} });
globalThis.BroadcastChannel = undefined;
globalThis.window = { addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }), location: { hash: '', search: '' } };
globalThis.document = { addEventListener: noop, removeEventListener: noop, documentElement: el(), body: el(), createElement: el,
  querySelector: () => null, querySelectorAll: () => [], visibilityState: 'visible', getElementById: () => null };
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
const { glanceFileContent, cashApproxOf } = await import('../js/glance.js');
const { buildDemoState } = await import('../js/model/demo.js');

const NOW = new Date(2026, 10, 18, 10, 30).getTime();
const DEVICE = 'Abcdefgh_ijkl-01';

test('written only with sharing on and the switch there', () => {
  const state = buildDemoState(NOW);
  assert.equal(glanceFileContent(state, NOW, DEVICE, { sharing: false, on: true }), null, 'sharing off');
  assert.equal(glanceFileContent(state, NOW, DEVICE, { sharing: true, on: false }), null, 'no glance/on.json');
  assert.equal(glanceFileContent(state, NOW, DEVICE, { sharing: true, on: undefined }), null, 'not read yet');
  const file = glanceFileContent(state, NOW, DEVICE, { sharing: true, on: true });
  assert.equal(file.format, 'glance/1');
  assert.equal(file.cash.approx, cashApproxOf(state, NOW));
});

test('no Cash in hand in the figures: no approx', () => {
  const state = buildDemoState(NOW);
  state.accounts = state.accounts.filter((a) => a.role !== 'cash-in-hand');
  assert.equal(cashApproxOf(state, NOW), false);
});
