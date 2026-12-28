// node tests/helpers/social-sheets.mjs
// A night out through the views' own actions, run under node in a process of its own (the views import the store): the
// transaction sheet when Social & going out is picked, saved for one purchase, and the purchase check's Going out chip;
// prints what they left as JSON. Every merchant and figure is invented.
const noop = () => {};
const el = () => ({ setAttribute: noop, getAttribute: () => null, addEventListener: noop, removeEventListener: noop, appendChild: noop,
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false }, style: {}, dataset: {}, querySelector: () => null });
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
const now = new Date(2026, 5, 16, 20).getTime();
dates.setNow(now);
const { defaultState } = await import(new URL('model/schema.js', js));
const { mergeFeed } = await import(new URL('model/merge.js', js));
const { refresh } = await import(new URL('model/detect.js', js));
const { makeDerived } = await import(new URL('derive.js', js));
const { store } = await import(new URL('store.js', js));
const runtime = await import(new URL('runtime.js', js));
const sheet = await import(new URL('views/sheet-tx.js', js));
const move = await import(new URL('views/sheet-move.js', js));

const day = (d) => Date.UTC(2026, 5, d) / 1000;
const row = (extId, amount, d, description) => ({ extId, amount, posted: day(d), at: null, pending: false, description, payee: '', memo: '', mcc: null });
const state = defaultState(now - 200 * 86400000);
mergeFeed(state, {
  src: 'simplefin', fetchedAt: now, fromMs: now - 200 * 86400000, toMs: now, errors: [],
  accounts: [{ extId: 'ACT-CHK-7', connId: 'CON-1', institution: 'Example Bank', name: 'Main Checking', currency: 'USD', balance: 512300, available: 512300, asOf: now - 3600000,
    txs: [row('R1', -1400, 4, 'FERNLEAF RESTAURANT'), row('R2', -8600, 12, 'FERNLEAF RESTAURANT'), row('G1', -6400, 4, 'QUARRY MARKET 118')] }],
}, now);
refresh(state, now);
store.load(state, { readonly: true });
const toasts = [];
runtime.setServices({ toast: (message, opts) => toasts.push({ message, action: opts && opts.action ? opts.action : null }), rerender: noop });
const setCtx = () => runtime.setContext({
  state: store.state, ui: store.ui, now, words: 'finance', today: dates.gameDay(now, store.state.settings.rolloverHour),
  route: { view: 'scoresheet', segs: [], params: {}, sheet: null }, d: makeDerived(store.state, now, { words: 'finance' }), demo: false,
  sync: { state: 'off' }, share: {}, inbox: {}, income: {}, wide: false,
});
const byExt = (id) => store.state.txs.find((t) => t.ext && t.ext.id === id);
const seen = (id) => { const t = byExt(id); return [t.category, t.klass]; };

/** The form as the sheet draws it, with what its radios say. */
function formOf(id) {
  const markup = String(sheet.render(runtime.context(), { id }));
  const inputs = [...markup.matchAll(/<input type="radio" name="(\w+)" value="([^"]*)"\s*(checked)?/g)].map((m) => ({ name: m[1], value: m[2], checked: !!m[3] }));
  const pick = (one) => ({ ...one, set checked(v) { if (v) for (const other of inputs) if (other.name === one.name) other.checked = other === one; }, get checked() { return one.checked; } });
  const help = { hidden: /tx-social"[^>]*hidden/.test(markup), there: markup.includes('tx-social') };
  return {
    markup, help, dataset: { id }, value: (name) => (inputs.find((one) => one.name === name && one.checked) || {}).value,
    querySelector: (sel) => {
      if (sel === '.tx-social') return help;
      const m = /name="(\w+)"\]\[value="(\w+)"/.exec(sel);
      const one = m && inputs.find((i) => i.name === m[1] && i.value === m[2]);
      return one ? pick(one) : null;
    },
  };
}

setCtx();
const out = { guess: seen('R2') };
const form = formOf(byExt('R2').id);
const radios = () => ({ klass: form.value('klass'), scope: form.value('scope'), help: !form.help.hidden });
out.offered = /<optgroup label="Extra">\s*<option value="social"/.test(form.markup.replace(/\s+/g, ' ').replace(/> </g, '><'));
out.start = radios();
sheet.actions['tx.category']({ el: { value: 'groceries', form } });
out.groceries = radios();
sheet.actions['tx.category']({ el: { value: 'social', form } });
out.social = radios();
sheet.actions['tx.save']({ values: { category: 'social', klass: form.value('klass'), purpose: 'personal', scope: form.value('scope') }, data: { id: byExt('R2').id } });
out.saved = { one: seen('R2'), other: seen('R1'), rules: store.state.settings.rules.length, toast: toasts.at(-1) };
setCtx();
const again = formOf(byExt('R2').id);
out.reopened = { help: !again.help.hidden, scope: again.value('scope') };

// the purchase check: the chip, its read-out, and what is recorded
store.setUi({ move: { amount: '64', merchant: 'Fernleaf Restaurant', mkey: '', category: null, at: now, error: null } });
setCtx();
move.actions['move.category']({ data: { category: 'social' } });
setCtx();
const check = String(move.render(runtime.context(), {})).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
out.chip = { pressed: /data-category="social" aria-pressed="true"/.test(String(move.render(runtime.context(), {}))), text: check.includes('Social &amp; going out') && !/stop of the day/.test(check) };
process.stdout.write(JSON.stringify(out));
process.exit(0);
