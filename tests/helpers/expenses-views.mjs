// node tests/helpers/expenses-views.mjs
// Expenses through the views' own markup and actions, under node in a process of its own (the views import the store): the
// section by month and over the days, the Board's block, covered and not, and an expense marked with a category from the
// whole list; prints what they left as JSON. Every figure is the sample's.
const noop = () => {};
const el = () => ({ setAttribute: noop, getAttribute: () => null, addEventListener: noop, removeEventListener: noop, appendChild: noop,
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false }, style: {}, dataset: {}, querySelector: () => null });
globalThis.BroadcastChannel = undefined;
globalThis.window = { addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }), location: { hash: '#/flows', search: '' } };
globalThis.location = globalThis.window.location;
const visited = [];
globalThis.history = { state: null, length: 1, pushState: noop, replaceState: (s, t, hash) => { if (hash) { visited.push(hash); location.hash = hash; } }, back: noop };
globalThis.document = { addEventListener: noop, removeEventListener: noop, documentElement: el(), body: el(), createElement: el,
  querySelector: () => null, querySelectorAll: () => [], visibilityState: 'visible', getElementById: () => null };
globalThis.addEventListener = noop;
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };

const js = new URL('../../js/', import.meta.url);
const dates = await import(new URL('model/dates.js', js));
const now = new Date(2026, 5, 18, 20, 30).getTime();
dates.setNow(now);
const { buildDemoState } = await import(new URL('model/demo.js', js));
const { makeDerived } = await import(new URL('derive.js', js));
const { store } = await import(new URL('store.js', js));
const runtime = await import(new URL('runtime.js', js));
const { monthExpenses } = await import(new URL('model/expenses.js', js));
const flows = await import(new URL('views/flows.js', js));
const board = await import(new URL('views/board.js', js));
const move = await import(new URL('views/sheet-move.js', js));
const toasts = [];
runtime.setServices({ toast: (message) => toasts.push(message), rerender: noop });
store.load(buildDemoState(now, { moneyIn: true }), { readonly: true });

function ctxNow(view, params, words = 'finance', wide = false) {
  const ctx = {
    state: store.state, ui: store.ui, now, words, today: dates.gameDay(now, store.state.settings.rolloverHour),
    route: { view, segs: [], params, sheet: null }, d: makeDerived(store.state, now, { words }), demo: false,
    sync: { state: 'off' }, share: {}, inbox: {}, income: {}, wrap: {}, wide,
  };
  runtime.setContext(ctx);
  return ctx;
}
const section = (page) => page.slice(page.indexOf('<section class="band fl-went'), page.indexOf('<section class="band fl-when'));
const out = {};
for (const words of ['chess', 'finance']) {
  out[words] = {
    month: section(String(flows.render(ctxNow('flows', {}, words)))),
    picked: section(String(flows.render(ctxNow('flows', { day: '2026-06-16', p: '90' }, words)))),
    past: section(String(flows.render(ctxNow('flows', { day: '2026-05-31' }, words)))),
    days: section(String(flows.render(ctxNow('flows', { by: 'days', p: '90' }, words)))),
    boards: [false, true].map((wide) => { const page = String(board.render(ctxNow('board', {}, words, wide))); const i = page.indexOf('<section class="band board-exp'); return page.slice(i, page.indexOf('</section>', i)); }),
  };
}
out.model = monthExpenses(store.state, now);

location.hash = '#/flows';
flows.actions['flows.scope']({ ev: { target: { value: '90' } } });
flows.actions['flows.scope']({ ev: { target: { value: 'month' } } });
out.visited = visited.slice(-2);

// marking: "Something else", then Laundry from the whole list
store.setUi({ move: { amount: '12.50', merchant: 'Quarry Basement', mkey: '', category: null, at: now, error: null } });
ctxNow('flows', {});
move.actions['move.category']({ data: { category: 'else' } });
out.list = [...String(move.render(ctxNow('flows', {}), {})).matchAll(/<option value="(\w+)"/g)].map((m) => m[1]);
move.actions['move.other']({ el: { value: 'laundry' } });
out.sheet = { select: /<option value="laundry" selected/.test(String(move.render(ctxNow('flows', {}), {}))) };
const before = store.state.txs.length;
move.actions['move.play']({ el: el() });
setTimeout(() => {
  const tx = store.state.txs[store.state.txs.length - 1];
  out.marked = { added: store.state.txs.length - before, category: tx.category, locks: tx.locks, amount: tx.amount, day: tx.day };
  ctxNow('flows', {});
  const after = monthExpenses(store.state, now);
  out.after = { laundry: after.groups.flatMap((g) => g.rows).find((row) => row.key === 'laundry'), total: after.total, est: after.est };
  process.stdout.write(JSON.stringify(out), () => process.exit(0));
}, 700);
