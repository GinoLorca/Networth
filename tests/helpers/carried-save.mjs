// node tests/helpers/carried-save.mjs
// The page of a bank account that left the bank link, its "Go on counting it" saved and undone through the store and the
// page's own action, run under node in a process of its own (the views import the store); prints what each step left as
// JSON. Every name and figure is invented.
const noop = () => {};
const el = () => ({ setAttribute: noop, getAttribute: () => null, addEventListener: noop, removeEventListener: noop, appendChild: noop,
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false }, style: {}, dataset: {} });
globalThis.BroadcastChannel = undefined;
globalThis.window = { addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }), location: { hash: '', search: '' } };
globalThis.location = globalThis.window.location;
globalThis.history = { state: null, length: 1, pushState: noop, replaceState: noop, back: noop };
globalThis.document = { addEventListener: noop, removeEventListener: noop, documentElement: el(), body: el(), createElement: el,
  querySelector: () => null, querySelectorAll: () => [], visibilityState: 'visible', getElementById: () => null };
globalThis.addEventListener = noop;
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };

const js = new URL('../../js/', import.meta.url);
const dates = await import(new URL('model/dates.js', js));
const DAY = 86400000;
const now = new Date(2026, 5, 16, 12).getTime();
dates.setNow(now);
const { defaultState, makeAccount } = await import(new URL('model/schema.js', js));
const { applyCarried, exportCarried, restampCarried } = await import(new URL('model/carried.js', js));
const { accountKeys } = await import(new URL('model/corrections.js', js));
const { makeDerived } = await import(new URL('derive.js', js));
const { store } = await import(new URL('store.js', js));
const runtime = await import(new URL('runtime.js', js));
const sheet = await import(new URL('views/sheet-account.js', js));
runtime.setServices({ toast: noop, rerender: noop });

const state = defaultState(now - 200 * DAY);
state.meta.origin = 'bank';
// this device last read the bank 20 days ago, and that reading carried the card
Object.assign(state.sync, { completed: true, status: 'ok', lastOk: now - 20 * DAY });
const bank = (id, ext, type, name, balance) => makeAccount({ id, source: 'bank', type, name, balance, asOf: now - 20 * DAY, basis: 'bank',
  ext: { src: 'simplefin', id: ext, conn: 'c-' + ext }, institution: 'Northlight Bank', feed: { readAt: now - 20 * DAY, rows: 0, first: null, last: null, askedFrom: null, askedTo: null, askedFromMs: null, askedToMs: null } });
state.accounts.push(bank('acc_check', 'x1', 'checking', 'Everyday Checking', 210000), bank('acc_card', 'x2', 'credit_card', 'Rewards Card', -50000));
store.onRestore((before, after) => restampCarried(before, after, now));
store.load(state);

const card = () => store.state.accounts.find((a) => a.id === 'acc_card');
const setCtx = () => runtime.setContext({
  state: store.state, ui: store.ui, now, words: 'finance', today: dates.gameDay(now, store.state.settings.rolloverHour),
  route: { view: 'material', segs: [], params: {}, sheet: null }, d: makeDerived(store.state, now, { words: 'finance' }), demo: false,
  sync: { state: 'off' }, share: {}, inbox: {}, income: {}, wide: false,
});
const page = () => { setCtx(); return String(sheet.render(runtime.context(), { id: 'acc_card' })).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '); };
const line = () => (/The bank link no longer carries this account\.[^.]*\.[^.]*\./.exec(page()) || [''])[0].trim();
const net = () => { setCtx(); return runtime.context().d.position.bank; };
const look = () => ({ keep: card().keep, net: net(), line: line(), entry: Object.values(exportCarried(store.state))[0] || null });
const save = (values) => { setCtx(); sheet.actions['account.save']({ values: { type: 'credit_card', nick: '', everyday: 'on', ...values }, data: { id: 'acc_card' } }); };

const out = { before: look() };
// a reading of this device misses it, and another device has settled that it left
store.update((s) => {
  s.accounts.find((a) => a.id === 'acc_card').absent = { first: now, last: now, readings: 1, cut: now };
  applyCarried(s, { [accountKeys(s).get('acc_card').key]: { gone: now - 5 * DAY } }, now);
});
out.gone = look();
out.asks = page().includes('Go on counting it');
// each switch under a key of its own, by which an open page is redrawn
out.switches = [...String(sheet.render(runtime.context(), { id: 'acc_card' })).matchAll(/<div class="acct-opt"(?: data-key="(\w+)")?>[\s\S]*?<input type="checkbox"[^>]* name="(\w+)"/g)].map((m) => [m[1] || '', m[2]]);
save({ keep: 'on' });
out.kept = look();
store.undo();
out.undone = look();
save({ keep: 'on' });
save({ nick: 'Old card', keep: 'on' });
out.renamed = look();
save({ nick: 'Old card' });
out.dropped = look();
console.log(JSON.stringify(out));
