// node tests/helpers/spending-views.mjs
// The two halves of Expenses through the views' own markup and actions, under node in a process of its own (the views import
// the store): a ticked payment asked about and answered, a plan set and cleared, a line moved, a tick on the Board; prints
// what they left as JSON. Every name and figure is the sample's or invented here.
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
const now = new Date(2026, 5, 18, 20, 30).getTime();
dates.setNow(now);
const { buildDemoState } = await load('model/demo.js');
const { makeDerived } = await load('derive.js');
const { store } = await load('store.js');
const runtime = await load('runtime.js');
const { monthExpenses } = await load('model/expenses.js');
const { addByHand, tickByHand } = await load('model/byhand.js');
const { refresh } = await load('model/detect.js');
const { kindSaid, paidSaid, planFor } = await load('model/spending.js');
const flows = await load('views/flows.js');
const board = await load('views/board.js');
const sheet = await load('views/sheet-recurring.js');
const toasts = [];
runtime.setServices({ toast: (message) => toasts.push(message), rerender: noop });
const state = buildDemoState(now, { moneyIn: true });
const today = '2026-06-18';
const share = addByHand(state, { name: 'Flat share', amount: 38000, dueDay: 17 }, today, now - 9 * 86400000);
const shop = addByHand(state, { name: 'Workshop rent', amount: 42000, dueDay: 18 }, today, now - 9 * 86400000);
tickByHand(state, share.id, '2026-06-17', true, now - 86400000);
const cash = state.txs.find((tx) => tx.category === 'cash_withdrawal' && tx.day >= '2026-06-01' && tx.day <= '2026-06-17');
cash.amount = 45000;
refresh(state, now);
store.load(state, { readonly: true });

function ctxNow(view, params = {}, words = 'finance', wide = false) {
  const ctx = {
    state: store.state, ui: store.ui, now, words, today, route: { view, segs: [], params, sheet: null }, d: makeDerived(store.state, now, { words }), demo: false,
    sync: { state: 'off' }, share: {}, inbox: {}, income: {}, wrap: {}, wide,
  };
  runtime.setContext(ctx);
  return ctx;
}
const section = (page) => page.slice(page.indexOf('<section class="band fl-went'), page.indexOf('<section class="band fl-when'));
const flowsPage = (words, wide) => section(String(flows.render(ctxNow('flows', {}, words, wide))));
const act = (name, given) => { ctxNow('flows'); flows.actions[name]({ el: el(), ...given }); ctxNow('flows'); };
const total = () => monthExpenses(store.state, now).total;
const out = { pages: [flowsPage('chess', false), flowsPage('finance', true)] };

const asked = () => monthExpenses(store.state, now).asks.length > 0;
const first = total();
out.paid = { before: asked() };
act('flows.paid', { data: { id: share.id, day: '2026-06-17', how: 'cash' } });
out.paid.after = asked();
out.paid.less = first - total();
store.undo();
out.paid.undone = asked();
out.paid.total = total();

// a tick of an earlier month: off the checklist, and taken back from the line it counts in
const { byHandMonth } = await load('model/byhand.js');
store.update((s) => { const one = s.recurring.find((rec) => rec.id === shop.id); one.since = '2026-05-01'; one.anchor = '2026-05-18'; tickByHand(s, one.id, '2026-05-18', true, now - 3600000); });
const listed = () => byHandMonth(store.state, today, now).rows.some((row) => row.entry.id === shop.id && row.day === '2026-05-18');
out.earlier = { button: flowsPage('finance', false).includes('data-action="flows.unpaid" data-id="' + shop.id + '" data-day="2026-05-18"'), listed: listed(), total: total() };
act('flows.unpaid', { data: { id: shop.id, day: '2026-05-18' } });
Object.assign(out.earlier, { less: out.earlier.total - total(), back: listed() });

act('flows.ex-plan', { data: { cat: 'groceries' } });
out.form = flowsPage('finance', false);
act('flows.ex-plan-save', { el: el(), values: { category: 'groceries', amount: '0', every: 'weekly', from: today } });
out.refused = planFor(store.state, 'groceries');
toasts.length = 0;
act('flows.ex-plan-save', { values: { category: 'groceries', amount: '90', every: 'biweekly', from: '2026-06-05' } });
const plan = planFor(store.state, 'groceries');
out.plan = { cents: plan.cents, every: plan.every, toast: toasts.length === 1 && !/\d/.test(toasts[0]), shown: /exp-plan-text/.test(flowsPage('finance', false)) };
act('flows.ex-plan-clear', { data: { cat: 'groceries' } });
out.plan.cleared = planFor(store.state, 'groceries');
act('flows.kind', { data: { row: 'groceries', to: 'fixed' } });
out.moved = kindSaid(store.state, 'groceries');

ctxNow('board');
board.actions['board.pay-tick']({ el: el(), data: { id: shop.id, day: '2026-06-18' } });
out.kept = paidSaid(store.state, shop.id, '2026-06-18');
out.pay = String(sheet.render(ctxNow('book'), { id: shop.id }));
process.stdout.write(JSON.stringify(out), () => process.exit(0));
