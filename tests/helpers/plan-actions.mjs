// node tests/helpers/plan-actions.mjs [cover]
// The plan's own actions (views/flowplan.js) run under node through the store, with its Undo and the restore hook, on the
// sample owner's record; prints what each left as JSON. The page is a stand-in that notes what was scrolled and focused.
const noop = () => {};
const el = () => ({ setAttribute: noop, getAttribute: () => null, addEventListener: noop, removeEventListener: noop, appendChild: noop,
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false }, style: {}, dataset: {} });
const seen = [];
const node = (name) => ({ focus: () => seen.push('focus ' + name), scrollIntoView: () => seen.push('scroll ' + name), value: '' });
const select = node('category');
const form = { ...node('form'), querySelector: (sel) => (sel === 'select' ? select : node('amount')) };
const page = { 'fl-t-transit': node('the target after it'), 'fl-target-form': form, 'fl-target-add': node('add'), 'fl-plan-h': node('plan'), 'fl-t-entertainment': node('entertainment') };
globalThis.BroadcastChannel = undefined;
globalThis.window = { addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }), location: { hash: '#/board', search: '' } };
globalThis.location = globalThis.window.location;
globalThis.history = { state: null, length: 1, pushState: (s, t, hash) => { seen.push('open ' + hash); globalThis.location.hash = hash; }, replaceState: noop, back: noop };
globalThis.document = { addEventListener: noop, removeEventListener: noop, documentElement: el(), body: el(), createElement: el,
  querySelector: () => null, querySelectorAll: () => [], visibilityState: 'visible', getElementById: (id) => page[id] || null };
globalThis.addEventListener = noop;
globalThis.requestAnimationFrame = (fn) => { fn(); return 0; };
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };

const js = new URL('../../js/', import.meta.url);
const dates = await import(new URL('model/dates.js', js));
const { STATES, SAMPLE_AT } = await import(new URL('./plan-states.mjs', import.meta.url));
let now = SAMPLE_AT;
dates.setNow(now);
const { makeDerived } = await import(new URL('derive.js', js));
const { store } = await import(new URL('store.js', js));
const runtime = await import(new URL('runtime.js', js));
const flowsection = await import(new URL('model/flowsection.js', js));
const { actions } = await import(new URL('views/flowplan.js', js));

const [state] = STATES['everything: the sample as this pass leaves it, its cafe target kept to show the row']();
if (process.argv[2] === 'cover') state.settings.cover = true;
store.load(state, { readonly: true });
store.onRestore((before, after) => flowsection.restampFlows(before, after, now));
const toasts = [];
runtime.setServices({ toast: (message, opts) => toasts.push({ message, action: opts && opts.action ? opts.action : null, undo: opts && opts.onAction }) });
const setCtx = () => runtime.setContext({
  state: store.state, ui: store.ui, now, words: 'chess', today: dates.gameDay(now, store.state.settings.rolloverHour),
  route: { view: 'flows', segs: [], params: {}, sheet: null }, d: makeDerived(store.state, now, { words: 'chess' }), demo: false,
  sync: { state: 'off' }, share: {}, inbox: {}, income: {}, wide: false,
});
/** One tap a minute later; what it left: the targets, the toast it showed, what it scrolled and focused, the field. */
const out = [];
function tap(label, name, payload = {}) {
  now += 60000;
  dates.setNow(now);
  setCtx();
  toasts.length = 0;
  seen.length = 0;
  actions[name](payload);
  const toast = toasts.length ? { message: toasts[0].message, action: toasts[0].action } : null;
  out.push({ label, targets: { ...store.state.settings.targets }, toast, toasts: toasts.length, seen: [...seen], field: payload.el ? payload.el.value : null, form: store.ui.flTarget || null });
  return toasts[0];
}
const undo = (label, toast) => { now += 60000; dates.setNow(now); setCtx(); toasts.length = 0; toast.undo(); out.push({ label, targets: { ...store.state.settings.targets }, toast: { message: toasts[0].message }, cell: flowsection.storedFlows(store.state).targets.entertainment }); };
const field = (value, was = '60', next = '') => ({ value, getAttribute: (name) => (name === 'value' ? was : null), closest: (sel) => (sel === '.fl-s-item' ? { nextElementSibling: next ? { id: next } : null } : null) });

const changed = tap('changed', 'flows.target', { el: field('85.50'), data: { cat: 'entertainment' } });
undo('changed, undone', changed);
tap('the same amount', 'flows.target', { el: field('$60.00'), data: { cat: 'entertainment' } });
tap('no amount', 'flows.target', { el: field('about 40'), data: { cat: 'entertainment' } });
tap('more than any amount', 'flows.target', { el: field('200,000,000'), data: { cat: 'entertainment' } });
const cleared = tap('emptied', 'flows.target', { el: field(''), data: { cat: 'entertainment' } });
undo('emptied, undone', cleared);
const again = tap('emptied, a target after it', 'flows.target', { el: field('', '60', 'fl-t-transit'), data: { cat: 'entertainment' } });
undo('emptied again, undone', again);
document.activeElement = node('another field');
const moved = tap('emptied, the focus moved on', 'flows.target', { el: field(''), data: { cat: 'entertainment' } });
document.activeElement = document.body;
undo('emptied a third time, undone', moved);
tap('set to 0', 'flows.target', { el: field('0'), data: { cat: 'entertainment' } });
tap('Clear it', 'flows.target', { el: {}, data: { cat: 'cafe', to: 'none' } });
tap('Clear it again', 'flows.target', { el: {}, data: { cat: 'cafe', to: 'none' } });
tap('no such category', 'flows.target', { el: field('5'), data: { cat: 'nothing' } });
tap('the form', 'flows.target-new', { data: { toggle: '1', first: 'shopping' } });
tap('its category chosen by hand', 'flows.target-cat', { el: { value: 'transit' }, data: {} });
tap('no such category to choose', 'flows.target-cat', { el: { value: 'nothing' }, data: {} });
tap('an amount typed', 'flows.target-amount', { el: { value: '300' }, data: {} });
tap('another category, the amount kept', 'flows.target-cat', { el: { value: 'gifts' }, data: {} });
tap('asked for from Where it went, the amount kept', 'flows.target-new', { data: { cat: 'transit' } });
tap('its button', 'flows.target-new', { data: { toggle: '1', first: 'shopping' } });
tap('an amount with no form open', 'flows.target-amount', { el: { value: '300' }, data: {} });
tap('a choice with no form open', 'flows.target-cat', { el: { value: 'transit' }, data: {} });
tap('the form from Where it went', 'flows.target-new', { data: { cat: 'transit' } });
out[out.length - 1].select = select.value;
tap('saved with no amount', 'flows.target-save', { el: form, values: { category: 'transit', amount: '' } });
tap('saved with 0', 'flows.target-save', { el: form, values: { category: 'transit', amount: '0' } });
tap('saved with words', 'flows.target-save', { el: form, values: { category: 'transit', amount: 'a lot' } });
tap('saved on the daily game', 'flows.target-save', { values: { category: 'cafe', amount: '20' } });
const saved = tap('saved', 'flows.target-save', { values: { category: 'transit', amount: '$1,250.50' } });
undo('saved, undone', saved);
tap('the form again', 'flows.target-new', { data: { cat: 'gifts' } });
tap('cancelled', 'flows.target-cancel');
tap('its own button', 'flows.target-new', { data: { toggle: '1' } });
tap('its own button again', 'flows.target-new', { data: { toggle: '1' } });
tap('to the plan', 'flows.go', { data: { to: 'fl-plan-h' } });
tap('to the plan from the Board', 'flows.go', { data: { to: 'fl-plan-h', go: '#/flows' } });
tap('to a part that is not there', 'flows.go', { data: { to: 'nowhere' } });
process.stdout.write(JSON.stringify(out), () => process.exit(0));
