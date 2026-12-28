// node tests/helpers/months-views.mjs
// A month another device holds more of, through the views' own markup, under node in a process of its own (the views import the
// store); prints the pages as JSON. Every name and figure is the sample's or invented here.
const noop = () => {};
const el = (more) => ({ setAttribute: noop, getAttribute: () => null, addEventListener: noop, removeEventListener: noop, appendChild: noop,
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false }, style: {}, dataset: {}, querySelector: () => null, focus: noop, ...more });
globalThis.BroadcastChannel = undefined;
globalThis.window = { addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }), location: { hash: '#/flows', search: '' } };
globalThis.location = globalThis.window.location;
globalThis.history = { state: null, length: 1, pushState: noop, replaceState: noop, back: noop };
globalThis.document = { addEventListener: noop, removeEventListener: noop, documentElement: el(), body: el(), createElement: el,
  querySelector: () => null, querySelectorAll: () => [], visibilityState: 'visible', getElementById: () => null };
globalThis.addEventListener = noop;
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };

const js = new URL('../../js/', import.meta.url);
const load = (path) => import(new URL(path, js));
const dates = await load('model/dates.js');
const now = new Date(2026, 11, 27, 15).getTime();
dates.setNow(now);
const { defaultState } = await load('model/schema.js');
const { mergeFeed } = await load('model/merge.js');
const { refresh } = await load('model/detect.js');
const { seedFlows } = await load('model/flowsection.js');
const { noteMonths } = await load('model/monthnote.js');
const { mergeShared, exportShared, applyShared } = await load('model/share.js');
const { makeDerived } = await load('derive.js');
const { store } = await load('store.js');
const runtime = await load('runtime.js');
const flows = await load('views/flows.js');
runtime.setServices({ toast: noop, rerender: noop });
let n = 0;
const row = (amount, month, day, description) => ({ extId: 'R' + (++n), amount, posted: Date.UTC(2026, month - 1, day) / 1000, at: null, pending: false, description, payee: '', memo: '', mcc: null });
const accounts = [['ACT-1', 'Main Checking', [row(-900, 8, 20, 'QUARRY CAFE 0042'), row(-4100, 10, 20, 'SPRUCE SUPERMARKET'), row(-2600, 11, 12, 'QUARRY CAFE 0042'), row(-3300, 12, 8, 'SPRUCE SUPERMARKET')]],
  ['ACT-2', 'Blue Card', [row(-8400, 11, 5, 'SPRUCE SUPERMARKET'), row(-1900, 11, 9, 'UBER TRIP'), row(-12000, 11, 18, 'UNIQLO USA 5TH AVE')]]];
const device = (name, list) => {
  const state = defaultState(now - 150 * 86400000);
  mergeFeed(state, { src: 'simplefin', fetchedAt: now, fromMs: now - 200 * 86400000, toMs: now, errors: [], accounts: list.map(([extId, title, txs]) => ({ extId, connId: extId, institution: 'Example Bank', name: title, currency: 'USD', balance: 512300, available: null, asOf: now, txs })) }, now);
  refresh(state, now);
  seedFlows(state, now);
  noteMonths(state, name, now);
  return state;
};
const full = device('full', accounts);
const late = device('late', accounts.slice(0, 1));
applyShared(late, mergeShared(exportShared(late, now), exportShared(full, now)), now);
const page = (state, params, words = 'finance') => {
  store.load(state, { readonly: true });
  const ctx = { state: store.state, ui: store.ui, now, words, today: '2026-12-27', route: { view: 'flows', segs: [], params, sheet: null }, d: makeDerived(store.state, now, { words }), demo: false,
    sync: { state: 'off' }, share: { on: true }, inbox: {}, income: {}, wrap: {}, wide: false };
  runtime.setContext(ctx);
  return String(flows.render(ctx));
};
const month = { day: '2026-11-30' };
console.log(JSON.stringify({ late: page(late, month), chess: page(late, month, 'chess'), full: page(full, month), now: page(late, {}), days30: page(late, { by: 'days', p: '30' }), days90: page(late, { by: 'days', p: '90' }) }));
