// node tests/helpers/render-paydays.mjs <chess|finance> <30|90> [monthly]
// Renders the Money in and out page under node for an invented record of step 3b's paydays, and prints as JSON its
// markup and the captions the view's paydayCaptions gives for In and out's own paydays of that record. The record: a
// payroll split between two accounts ($1,600 and $500 every 14 days, the latest 2 days ago) and a second payroll begun
// 40 days ago ($1,500 every 14 days). 'monthly': one payroll instead, $3,000 on the 20th of each month, ten months deep.
// The few globals a browser has are stubbed here, in a process of its own, so no test file shares them. Every name and
// figure is invented.
const [words = 'chess', days = '30', kase = ''] = process.argv.slice(2);
const noop = () => {};
const el = () => ({ setAttribute: noop, getAttribute: () => null, addEventListener: noop, removeEventListener: noop, appendChild: noop,
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false }, style: {}, dataset: {} });
globalThis.BroadcastChannel = undefined;
globalThis.window = { addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }), location: { hash: '', search: '' } };
globalThis.document = { addEventListener: noop, removeEventListener: noop, documentElement: el(), body: el(), createElement: el,
  querySelector: () => null, querySelectorAll: () => [], visibilityState: 'visible', getElementById: () => null };
globalThis.addEventListener = noop;
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };

const js = new URL('../../js/', import.meta.url);
const dates = await import(new URL('model/dates.js', js));
const { NOW, PAYROLL, TODAY, bankRecord, refresh, row } = await import(new URL('./inlets-fixture.mjs', import.meta.url));
dates.setNow(NOW);
const { makeDerived } = await import(new URL('derive.js', js));
const { store } = await import(new URL('store.js', js));
const runtime = await import(new URL('runtime.js', js));
const flows = await import(new URL('model/flows.js', js));
const view = await import(new URL('views/flows.js', js));

const state = bankRecord();
if (kase === 'monthly') {
  for (let m = 1; m <= 10; m++) row(state, '2026-' + String(m).padStart(2, '0') + '-20', 300000, PAYROLL);
} else {
  for (let d = dates.addDays(TODAY, -2); d >= dates.addDays(TODAY, -300); d = dates.addDays(d, -14)) {
    row(state, d, 160000, PAYROLL);
    row(state, d, 50000, PAYROLL, { account: 'acc_sav' });
  }
  for (const ago of [12, 26, 40]) row(state, dates.addDays(TODAY, -ago), 150000, 'HARBOR LIGHT CAFE PAYROLL PPD ID: 7781');
}
refresh(state, NOW);
store.load(state, { readonly: true });
const ctx = {
  state: store.state, ui: store.ui, now: NOW, words, wordsForced: true,
  today: dates.gameDay(NOW, store.state.settings.rolloverHour),
  route: { view: 'flows', segs: [], params: { p: days }, sheet: null },
  d: makeDerived(store.state, NOW, { words }), demo: false,
  sync: { state: 'off' }, share: { available: false, on: false, state: 'off' }, inbox: {}, income: {}, wide: true,
};
if (runtime.setContext) runtime.setContext(ctx);
let out;
try {
  const io = flows.inAndOut(store.state, NOW, Number(days));
  out = { page: String(view.render(ctx)), captions: view.paydayCaptions(io.paydays, Number(days), words, store.state.accounts).map(String) };
} catch (e) { out = { error: String(e && e.stack) }; }
// written at once, so that the whole of it reaches a pipe before the process ends
const { writeSync } = await import('node:fs');
const bytes = Buffer.from(JSON.stringify(out), 'utf8');
for (let at = 0; at < bytes.length;) at += writeSync(1, bytes, at, bytes.length - at);
process.exit(0);
