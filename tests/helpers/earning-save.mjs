// node tests/helpers/earning-save.mjs
// The mark that says whether an asset earns, put on in the account sheet and on Material, run under node through the store
// and the views' own actions, in a process of its own (the views import the store); prints what they left as JSON. Every
// name and figure is invented. With --pages it prints the markup of the page and the sheet instead.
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
const now = new Date(2026, 5, 16, 12).getTime();
dates.setNow(now);
const { defaultState, makeAccount } = await import(new URL('model/schema.js', js));
const { earnsOf, restampEarning } = await import(new URL('model/earning.js', js));
const { makeDerived } = await import(new URL('derive.js', js));
const { store } = await import(new URL('store.js', js));
const runtime = await import(new URL('runtime.js', js));
const sheet = await import(new URL('views/sheet-account.js', js));
const material = await import(new URL('views/material.js', js));

const toasts = [];
runtime.setServices({ toast: (message) => toasts.push(message), rerender: noop });
const setCtx = () => runtime.setContext({
  state: store.state, ui: store.ui, now, words: 'finance', today: dates.gameDay(now, store.state.settings.rolloverHour),
  route: { view: 'material', segs: [], params: {}, sheet: null }, d: makeDerived(store.state, now, { words: 'finance' }), demo: false,
  sync: { state: 'off' }, share: {}, inbox: {}, income: {}, wide: false,
});
const hand = (id, type, name, balance, extra = {}) => makeAccount({ id, source: 'manual', type, name, balance, asOf: now, basis: 'estimate', history: [{ day: '2026-06-01', balance, note: '' }], ...extra });
const state = defaultState(now - 200 * 86400000);
state.accounts.push(
  makeAccount({ id: 'acc_check', source: 'bank', type: 'checking', name: 'Everyday Checking', balance: 210000, asOf: now, basis: 'bank', ext: { src: 'simplefin', id: 'x1', conn: 'c1' }, institution: 'Northlight Bank' }),
  makeAccount({ id: 'acc_stocks', source: 'bank', type: 'investment', name: 'Brokerage', balance: 150000, asOf: now, basis: 'bank', ext: { src: 'simplefin', id: 'x2', conn: 'c2' }, institution: 'Harbour Invest' }),
  hand('acc_mixer', 'equipment', 'Sample mixer', 240000, { quickSale: 0.5 }),
  hand('acc_van', 'vehicle', 'Sample van', 600000),
  hand('acc_owed', 'receivable', 'Deposit due back', 50000),
  hand('acc_loan', 'loan', 'Workshop loan', -300000),
);
store.onRestore((before, after) => restampEarning(before, after));
store.load(state);

const page = () => { setCtx(); return String(material.render(runtime.context())); };
const form = (id, params = {}) => { setCtx(); return String(sheet.render(runtime.context(), id ? { id, ...params } : params)); };
const text = (markup) => markup.replace(/<[^>]*>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const cut = (markup) => markup.slice(markup.indexOf('<section class="band mat-earning">'), markup.indexOf('<div class="cols mat-reckon">'));
const band = () => { const markup = page(); return markup.includes('mat-earning') ? text(cut(markup)) : ''; };
const checked = (markup) => (/name="earns" value="([^"]*)"\s+checked/.exec(markup) || [])[1];
const mark = (id) => earnsOf(store.state, store.state.accounts.find((a) => a.id === id));
const marks = () => Object.fromEntries(store.state.accounts.map((a) => [a.id, mark(a.id)]));
const net = () => { setCtx(); return runtime.context().d.position.bank; };
const tap = (id, earns) => { setCtx(); sheet.actions['account.earns']({ data: { id, earns } }); };
const save = (id, values) => { setCtx(); sheet.actions['account.save']({ values: { basis: 'estimate', note: '', name: '', ...values }, data: { id: id || '' } }); return store.ui.accountErrors; };

const started = cut(page());
const out = { net: [net()], start: { marks: marks(), band: band(), buttons: (page().match(/earn-mark/g) || []).length, field: checked(form('acc_mixer')) } };
out.fields = { stocks: form('acc_stocks').includes('name="earns"'), check: form('acc_check').includes('name="earns"'), loan: form('acc_loan').includes('name="earns"'),
  owed: form('acc_owed').includes('name="earns"'), fresh: checked(form('', { type: 'equipment' })), freshDebt: form('', { type: 'loan' }).includes('name="earns"') };
save('acc_mixer', { type: 'equipment', value: '', qty: '1', quick: '50', resale: '', name: 'Sample mixer', earns: 'yes' });
out.saved = { mark: mark('acc_mixer'), field: checked(form('acc_mixer')), figure: store.state.accounts.find((a) => a.id === 'acc_mixer').balance };
save('acc_mixer', { type: 'equipment', value: '', qty: '1', quick: '50', resale: '', name: 'Sample mixer' });
out.untouched = mark('acc_mixer');
save('acc_stocks', { type: 'investment', nick: '', earns: 'yes' });
tap('acc_van', 'no');
tap('acc_check', 'yes'); // cash is not marked
out.marked = { marks: marks(), band: band(), tags: [...page().matchAll(/class="earn-tag" data-earns="(\w+)"/g)].map((m) => m[1]), toast: toasts.at(-1), buttons: (page().match(/earn-mark/g) || []).length };
if (process.argv.includes('--pages')) { process.stdout.write(JSON.stringify({ page: page(), form: form('acc_mixer'), start: started })); process.exit(0); }
out.net.push(net());
tap('acc_van', 'no');
out.off = { mark: mark('acc_van'), toast: toasts.at(-1) };
store.undo();
out.undone = mark('acc_van');
save('', { type: 'equipment', value: '100', qty: '1', quick: '50', resale: '', name: 'Sample stand', earns: 'no' });
const stand = store.state.accounts.at(-1);
out.added = mark(stand.id);
store.undo();
out.removed = store.state.accounts.includes(stand);
save('acc_van', { type: 'loan', value: '', name: 'Sample van' });
out.asDebt = { band: band().includes('Sample van'), field: form('acc_van').includes('name="earns"') };
process.stdout.write(JSON.stringify(out));
process.exit(0);
