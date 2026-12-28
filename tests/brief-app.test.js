/**
 * The brief on the device (ARCHITECTURE 3.13, js/brief.js): nothing is written unless sharing is on and brief/on.json is
 * there. The record is the app's own sample; the device id is invented.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

const noop = () => {};
const el = () => ({ setAttribute: noop, getAttribute: () => null, addEventListener: noop, removeEventListener: noop, appendChild: noop,
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false }, style: {}, dataset: {} });
globalThis.BroadcastChannel = undefined;
globalThis.window = { addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }), location: { hash: '', search: '' } };
globalThis.document = { addEventListener: noop, removeEventListener: noop, documentElement: el(), body: el(), createElement: el,
  querySelector: () => null, querySelectorAll: () => [], visibilityState: 'visible', getElementById: () => null };
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };
const { briefFileContent } = await import('../js/brief.js');
const { buildDemoState } = await import('../js/model/demo.js');

const NOW = new Date(2026, 10, 18, 10, 30).getTime();
const DEVICE = 'Abcdefgh_ijkl-01';

test('written only with sharing on and its own switch there', () => {
  const state = buildDemoState(NOW);
  for (const how of [{ sharing: false, on: true }, { sharing: true, on: false }, { sharing: true, on: undefined }]) assert.equal(briefFileContent(state, NOW, DEVICE, how), null);
  assert.equal(briefFileContent(state, NOW, DEVICE, { sharing: true, on: true }).format, 'brief/2');
});
