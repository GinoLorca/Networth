// node tests/helpers/quicksale-save.mjs
// The account sheet's typing and its Save for a slow asset, run under node through the store and the view's own
// actions, in a process of its own (the view imports the store); prints what they left as JSON. Every figure is invented.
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
const { makeDerived } = await import(new URL('derive.js', js));
const { store } = await import(new URL('store.js', js));
const runtime = await import(new URL('runtime.js', js));
const sheet = await import(new URL('views/sheet-account.js', js));

runtime.setServices({ toast: noop });
const setCtx = () => runtime.setContext({
  state: store.state, ui: store.ui, now, words: 'finance', today: dates.gameDay(now, store.state.settings.rolloverHour),
  route: { view: 'material', segs: [], params: {}, sheet: null }, d: makeDerived(store.state, now, { words: 'finance' }), demo: false,
  sync: { state: 'off' }, share: {}, inbox: {}, income: {}, wide: false,
});

/** A form with the sheet's own first values; type() is what an input event does. */
function open(id, params = {}) {
  setCtx();
  const markup = String(sheet.render(runtime.context(), id ? { id, ...params } : params));
  const first = (name) => {
    const tag = (new RegExp('<input[^>]*name="' + name + '"[^>]*>').exec(markup) || [''])[0];
    return tag ? { name, value: (/ value="([^"]*)"/.exec(tag) || ['', ''])[1] } : undefined;
  };
  const elements = { value: first('value'), resale: first('resale'), quick: first('quick'), qty: first('qty') };
  const line = /<output[^>]*name="together"[^>]*>([^<]*)</.exec(markup);
  if (line) elements.together = { name: 'together', value: line[1] };
  const form = { dataset: { id: id || '' }, elements, isConnected: true };
  const seen = () => [elements.resale.value, elements.quick.value];
  return {
    markup, seen, elements,
    type(name, text) { elements[name].value = text; sheet.actions['account.touch']({ el: form, ev: { target: elements[name] } }); return seen(); },
    save(type = 'equipment') {
      const values = { type, basis: 'estimate', note: '', name: '' };
      for (const name in elements) if (elements[name] && name !== 'together') values[name] = elements[name].value;
      const before = store.state.accounts.length;
      sheet.actions['account.save']({ values, data: { id: id || '' } });
      const errors = store.ui.accountErrors ? store.ui.accountErrors.fields : null;
      const account = id ? store.state.accounts.find((a) => a.id === id) : store.state.accounts[store.state.accounts.length - 1];
      return errors ? { errors, added: store.state.accounts.length - before } : { balance: account.balance, quickSale: account.quickSale };
    },
    /** Type into several fields in turn, and what the line under How many says after it. */
    fill(fields) { for (const name in fields) this.type(name, fields[name]); return elements.together.value; },
    /** Save, and the whole of what is on the record: the count, the history, and net worth now and on two earlier days. */
    record(type) {
      const saved = this.save(type);
      if (saved.errors) return saved;
      setCtx();
      const d = runtime.context().d;
      const account = id ? store.state.accounts.find((a) => a.id === id) : store.state.accounts[store.state.accounts.length - 1];
      return { ...saved, qty: account.qty, history: structuredClone(account.history), counted: d.valueOf(account), net: d.position.bank,
        before: ['2026-06-10', '2026-06-15'].map((day) => d.closes(day, day)[0].bank),
        today: (({ reval, result }) => ({ reval, result }))(d.closes('2026-06-16', '2026-06-16')[0]) };
    },
  };
}

function start(fields) {
  const state = defaultState(now - 200 * 86400000);
  if (fields) {
    state.accounts.push(makeAccount({ id: 'acc_thing', source: 'manual', type: 'equipment', name: 'Sample mixer', asOf: now, basis: 'estimate',
      history: [{ day: '2026-06-01', balance: fields.balance, note: '' }], ...fields }));
  }
  store.load(state);
  store.setUi({ accountErrors: null });
}

const out = {};
let f;
try {
  start(); f = open(null, { type: 'equipment' });
  out.added = { first: f.seen(), worth: f.type('value', '1000'), back: f.type('resale', '750'), saved: f.save() };
  start(); f = open(null, { type: 'vehicle' });
  out.backFirst = { back: f.type('resale', '6,000'), worth: f.type('value', '8,000'), more: f.type('value', '10,000'), saved: f.save('vehicle') };
  start(); f = open(null, { type: 'equipment' });
  out.share = { worth: f.type('value', '1000'), share: f.type('quick', '80'), more: f.type('value', '2000'), saved: f.save() };
  start(); f = open(null, { type: 'equipment' });
  out.over = { worth: f.type('value', '100'), back: f.type('resale', '150'), saved: f.save(), again: f.type('resale', '100'), then: f.save() };
  start(); f = open(null, { type: 'equipment' });
  out.cleared = { worth: f.type('value', '100'), back: f.type('resale', ''), saved: f.save() };
  start(); f = open(null, { type: 'equipment' });
  out.nothing = { worth: f.type('value', '0'), back: f.type('resale', '5'), saved: f.save(), zero: f.type('resale', '0'), then: f.save() };
  start(); f = open(null, { type: 'equipment' });
  out.wrong = { worth: f.type('value', '100'), back: f.type('resale', 'abc'), saved: f.save() };
  start({ balance: 310000, quickSale: 2 / 3 }); f = open('acc_thing');
  out.untouched = { first: f.seen(), saved: f.save() };
  start({ balance: 310000, quickSale: 2 / 3 }); f = open('acc_thing');
  out.newFigure = { worth: f.type('value', '3,000'), saved: f.save() };
  start({ balance: 310000, quickSale: 0.5 }); f = open('acc_thing');
  out.edited = { first: f.seen(), back: f.type('resale', '2,480'), saved: f.save() };
  start({ balance: 310000, quickSale: null }); f = open('acc_thing');
  out.unset = { first: f.seen(), saved: f.save() };
  start({ balance: -90000, type: 'other_debt', quickSale: null }); f = open('acc_thing', { type: 'other_asset' });
  out.wasDebt = { first: f.seen(), back: f.type('resale', '450'), saved: f.save('other_asset') };
  start(); f = open(null, { type: 'loan' });
  out.loan = { fields: [f.elements.resale === undefined, f.elements.quick === undefined] };

  // how many (model/quantity.js, tests/quantity.test.js)
  const q = out.qty = {};
  start(); f = open(null, { type: 'equipment' });
  q.added = { first: [f.elements.qty.value, f.elements.together.value], line: f.fill({ value: '1,200', qty: '2' }), pair: f.seen(), back: f.fill({ resale: '900' }), saved: f.record() };
  start(); f = open(null, { type: 'equipment' });
  q.single = { line: f.fill({ value: '1,200' }), saved: f.record() };
  start({ balance: 120000, quickSale: 0.75 }); f = open('acc_thing');
  q.second = { first: [f.elements.qty.value, f.elements.together.value], line: f.fill({ qty: '2' }), pair: f.seen(), saved: f.record() };
  f = open('acc_thing');
  q.again = { markup: f.markup, pair: f.seen(), saved: f.record() };
  f = open('acc_thing');
  q.dearer = { line: f.fill({ value: '1,000' }), saved: f.record() };
  f = open('acc_thing');
  q.soldOne = { line: f.fill({ qty: '1' }), saved: f.record(), markup: open('acc_thing').markup };
  q.refused = {};
  for (const typed of ['', '0', '-1', '1.5', 'two', '10000', '1e3']) {
    start({ balance: 120000, quickSale: 0.75 }); f = open('acc_thing');
    q.refused[typed] = { line: f.fill({ qty: typed }), saved: f.record(), left: store.state.accounts[0].balance };
  }
  start({ balance: 100000000000, quickSale: 0.5 }); f = open('acc_thing');
  q.tooMuch = { line: f.fill({ qty: '9999' }), saved: f.record() };
  start(); f = open(null, { type: 'other_asset' });
  q.many = { line: f.fill({ value: '3.33', qty: '1,250', quick: '66.67' }), saved: f.record('other_asset') };
  // a purchase counted into the entry leaves half a cent each; the total never loses it
  start({ balance: 100001, quickSale: 0.5, qty: 2 }); f = open('acc_thing');
  q.uneven = { markup: f.markup, saved: f.record() };
  f = open('acc_thing');
  q.unevenMore = { line: f.fill({ qty: '4' }), saved: f.record() };
  start({ balance: 240000, quickSale: 0.75, qty: 2 }); f = open('acc_thing', { type: 'receivable' });
  q.owed = { field: f.elements.qty === undefined, saved: f.record('receivable') };
  start({ balance: 240000, quickSale: 0.75, qty: 'many' }); f = open('acc_thing');
  q.unreadable = { first: f.elements.qty.value, saved: f.record() };
  start({ balance: 240000, quickSale: 0.75, qty: 2 }); setCtx();
  q.row = String((await import(new URL('views/material.js', js))).render(runtime.context()));
} catch (e) { out.error = e.stack; }
process.stdout.write(JSON.stringify(out), () => process.exit(0));
