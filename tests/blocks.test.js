/**
 * The look that tells one section from the next (css/blocks.css): every screen and sheet has a subject, the subject's
 * colours exist in both themes, and type stays readable on each ground it stands on (WCAG 2.2, 4.5:1).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const tokens = read('css/tokens.css').replace(/\/\*[\s\S]*?\*\//g, '');
const blocks = read('css/blocks.css').replace(/\/\*[\s\S]*?\*\//g, '');
const app = read('js/app.js');

/** The name on a bar is set in the subject's own hue (else in the bar's ink). */
const named = /\.sec-head > \.inv-title \{ color: var\(--area-t\); \}/.test(blocks);
const AREAS = ['worth', 'spend', 'plan', 'read', 'ref'];

function declared(head) {
  const at = tokens.indexOf(head);
  assert.ok(at >= 0, head + ' is in tokens.css');
  const body = tokens.slice(tokens.indexOf('{', at) + 1, tokens.indexOf('}', at));
  return Object.fromEntries([...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}
const light = declared(':root {');
const forced = declared(':root[data-theme="dark"]');
const byDevice = declared(':root:not([data-theme="light"])');
const themes = { paper: light, night: { ...light, ...forced } };

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('the night colours are the same whether the device or the owner chose them', () => {
  assert.deepEqual(byDevice, forced);
});

test('type is readable on every ground of a block, in both themes', () => {
  for (const [name, t] of Object.entries(themes)) {
    const pairs = [];
    for (const area of AREAS) {
      // a bar is a gradient between two ends: type is read against each of them
      for (const ink of ['--bar-ink', '--bar-ink-2', '--area-' + area + '-t']) for (const end of ['', '-2']) if (!ink.endsWith('-t') || named) pairs.push([ink, '--area-' + area + end]);
      // a block's ground runs from its bar's second end through the panel to the subject's low tint: all type is read against each
      const grounds = ['--panel', '--panel-2', '--area-' + area + '-2', '--area-' + area + '-low'];
      for (const ink of ['--area-' + area + '-t', '--ink', '--ink-2', '--ink-3', '--spot', '--gain', '--loss']) for (const ground of grounds) pairs.push([ink, ground]);
    }
    for (const ink of ['--plate-ink', '--plate-ink-2', '--plate-spot', '--plate-gain']) for (const end of ['--plate', '--plate-2']) pairs.push([ink, end]);
    for (const [ink, ground] of pairs) {
      const ratio = contrast(t[ink], t[ground]);
      assert.ok(ratio >= 4.5, name + ': ' + ink + ' on ' + ground + ' is ' + ratio.toFixed(2) + ':1');
    }
    assert.ok(contrast(t['--plate'], t['--panel']) >= 7, name + ': the headline box stands out from its block');
  }
});

test('every screen and every sheet has a subject the stylesheet knows', () => {
  const map = (name) => Object.fromEntries([...app.match(new RegExp('const ' + name + ' = \\{([^}]*)\\}'))[1].matchAll(/(\w+): '(\w+)'/g)].map((m) => [m[1], m[2]]));
  const keys = (name) => [...app.match(new RegExp('const ' + name + ' = \\{([\\s\\S]*?)\\n\\};'))[1].matchAll(/^ {2}(\w+): \{/gm)].map((m) => m[1]);
  for (const [things, areas] of [['VIEWS', 'VIEW_AREAS'], ['SHEETS', 'SHEET_AREAS']]) {
    const known = map(areas);
    assert.deepEqual(Object.keys(known).sort(), keys(things).sort());
    for (const area of Object.values(known)) assert.ok(AREAS.includes(area), area);
  }
  for (const area of AREAS) assert.match(blocks, new RegExp('\\[data-area="' + area + '"\\] \\{ --area: var\\(--area-' + area + '\\); .*--area-t: var\\(--area-' + area + '-t\\);'));
});

test('a section that names its own subject names one the stylesheet knows', () => {
  for (const file of ['board', 'expenses', 'flows', 'inflows', 'flowplan', 'analysis', 'material', 'book', 'scoresheet', 'investments', 'settings']) {
    for (const m of read('js/views/' + file + '.js').matchAll(/data-area="([^"]*)"/g)) assert.ok(AREAS.includes(m[1]), file + ': ' + m[1]);
  }
});

test('blocks.css is the last stylesheet, so it has the last word', () => {
  const sheets = [...read('index.html').matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map((m) => m[1]);
  assert.equal(sheets.at(-1), 'css/blocks.css');
});
