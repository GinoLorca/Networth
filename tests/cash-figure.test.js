import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/* The Board's cash figure keeps to its column: its type is no larger than column width / --cash-ems (css .clock-cash), so
   cashEms may never be less than the figure is wide. The widths are the display face's own advances, measured in a browser. */

const noop = () => {};
globalThis.BroadcastChannel = undefined; // the store's channel between tabs would keep this process open
globalThis.window = { addEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }), location: { hash: '', search: '' } };
globalThis.document = { addEventListener: noop, documentElement: { dataset: {} }, querySelector: () => null, visibilityState: 'visible' };
const { cashEms } = await import('../js/views/board.js');
const { fmt } = await import('../js/model/money.js');

const ROMAN = { digit: 0.52, $: 0.667, ',': 0.278, '.': 0.278, '−': 0.593 };
const ITALIC = { digit: 0.482, $: 0.63, ',': 0.278, '.': 0.278, '−': 0.593 };
const SIGN = 0.669;

test('the cash figure is reckoned at least as wide as it is set, and hardly wider: any length, below zero, and with the ≈ sign', () => {
  for (const cents of [0, 999, 301280, -888888, 8888888, -88888888, 888888888, -8888888888]) {
    for (const est of [false, true]) {
      const face = est ? ITALIC : ROMAN;
      let wide = est ? SIGN : 0;
      for (const ch of fmt(cents)) { const w = face[ch >= '0' && ch <= '9' ? 'digit' : ch]; assert.ok(w, 'a character with no width: ' + ch); wide += w; }
      const ems = cashEms(cents, est);
      assert.ok(ems >= wide && ems <= wide * 1.03, fmt(cents) + (est ? ' with the sign' : '') + ': ' + ems.toFixed(3) + ' for ' + wide.toFixed(3));
    }
  }
});

test('every size of the cash figure goes through the one that is held to the column', () => {
  const css = ['components.css', 'views/board.css'].map((file) => readFileSync(new URL('../css/' + file, import.meta.url), 'utf8')).join('\n');
  const rules = [...css.matchAll(/[^{}\n]*\.clock-cash[^{},]*\{([^}]*)\}/g)].map((m) => m[1]).filter((body) => /font-size:/.test(body));
  assert.equal(rules.length, 1);
  assert.match(rules[0], /font-size: min\(var\(--cash\), 100cqw \/ var\(--cash-ems/);
});
