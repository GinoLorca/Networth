// node tests/helpers/render-plan.mjs <chess|finance> [cover] [view=board|analysis|book] [sheet=<a Book line's name>] [p=90|365]
//   [form[=<category>]] [amount=<as typed in the form>] [only=<a state's name>]…
// (Expenses over the days, as "Where it went"; tests/expenses.test.js reads it by month)
// Renders the page (views/flows.js, or the view named) of every state of plan-states.mjs under node and prints
// { name: markup } as JSON: the brief's 12 states, then the ones beside them. `sheet` renders that line's sheet instead. `form` opens the target's form (on Gifts); `only`, the
// states named and no other. The few globals a browser has are stubbed here, in a process of its own.
const [words = 'chess', ...more] = process.argv.slice(2);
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
const { makeDerived } = await import(new URL('derive.js', js));
const { store } = await import(new URL('store.js', js));
const runtime = await import(new URL('runtime.js', js));
const sheet = (more.find((one) => one.startsWith('sheet=')) || '').slice(6);
const named = sheet ? 'sheet-recurring' : (more.find((one) => one.startsWith('view=')) || 'view=flows').slice(5);
const period = (more.find((one) => one.startsWith('p=')) || '').slice(2);
const view = await import(new URL('views/' + named + '.js', js));
const { MORE, STATES } = await import(new URL('./plan-states.mjs', import.meta.url));

const only = more.filter((one) => one.startsWith('only=')).map((one) => one.slice(5));
const out = {};
for (const [name, make] of Object.entries({ ...STATES, ...MORE })) {
  if (only.length && !only.includes(name)) continue;
  try {
    const [state, now] = make();
    dates.setNow(now);
    if (more.includes('cover')) state.settings.cover = true;
    store.load(state, { readonly: true });
    const form = more.find((one) => /^form(=|$)/.test(one));
    const typed = more.find((one) => one.startsWith('amount='));
    if (form) store.setUi({ flTarget: { cat: form.slice(5) || 'gifts', ...(typed ? { amount: typed.slice(7) } : {}) } });
    const ctx = {
      state: store.state, ui: store.ui, now, words, wordsForced: true, today: dates.gameDay(now, store.state.settings.rolloverHour),
      route: { view: named, segs: [], params: { by: 'days', ...(period ? { p: period } : {}) }, sheet: null }, d: makeDerived(store.state, now, { words }), demo: true,
      sync: { state: 'off' }, share: { available: false, on: false, state: 'off' }, inbox: {}, income: {}, wide: true,
    };
    runtime.setContext(ctx);
    const line = sheet ? store.state.recurring.find((rec) => rec.name === sheet) : null;
    if (sheet && !line) throw new Error('no line named ' + sheet);
    out[name] = String(view.render(ctx, ...(line ? [{ id: line.id }] : [])));
  } catch (e) { out[name] = 'ERROR ' + e.stack; }
}
process.stdout.write(JSON.stringify(out), () => process.exit(0));
